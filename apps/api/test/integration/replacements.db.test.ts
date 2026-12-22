/**
 * The replacement finder on Postgres through HTTP (v1.1; FR-REPL-01..03; docs/05 §8.18): the
 * leaving member starts a request and the stay's listing is copied as their draft (even without a
 * "have a room" profile); members who like it are candidates; every member staying must approve;
 * then the candidate, once verified, says yes and joins from the date, and the leaving member keeps
 * the home until that day is over;
 * cancelling removes the draft. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CurrentReplacement, ReplacementOffers, ReplacementRequest } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import type { FieldCipher } from '@flatrimony/field-crypto';
import { pgListingRepository } from '../../src/modules/listings/repository.js';
import { pgMeRepository } from '../../src/modules/me/repository.js';
import { pgStaysRepository } from '../../src/modules/stays/repository.js';
import { pgReviewsRepository } from '../../src/modules/stays/reviews-repository.js';
import { pgReplacementsRepository } from '../../src/modules/stays/replacements-repository.js';

const url = process.env.DATABASE_URL;
const istDay = (days: number) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!url)('replacement finder (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  let cipher: FieldCipher;
  const users: string[] = [];
  const stays: string[] = [];

  async function member(name: string, intent = 'need_room'): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9192${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, ${name}, ${intent}::public.user_intent, true, 'female')`.execute(tx);
    });
    return id;
  }

  /** An active stay of these members, with a listing owned by the first (rules and costs too). */
  async function stayWithListing(
    owner: string,
    others: string[],
  ): Promise<{ stay: string; listing: string }> {
    const listing = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk,
          room_type, furnishing, available_from, total_flatmates, current_flatmates, rent_per_person_inr,
          deposit_per_person_inr, published_at, expires_at)
        values (${listing}, ${owner}, 'active', 'Sunny room in Sector 45', 1,
          extensions.st_point(77.07, 28.45)::extensions.geography, 2, 'private', 'semi_furnished', current_date,
          2, 1, 18000, 36000, now(), now() + interval '30 days')`.execute(tx);
      await sql`insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule,
          pets_allowed, smoking_allowed, gender_rule)
        values (${listing}, true, 'any', 'allowed', false, false, 'any')`.execute(tx);
      await sql`insert into public.listing_costs (listing_id, maintenance_inr, wifi_inr)
        values (${listing}, 1500, 700)`.execute(tx);
    });
    const stay = randomUUID();
    stays.push(stay);
    await sql`insert into public.stays (id, status, started_on, activated_at, listing_id)
      values (${stay}, 'active', current_date - 100, now(), ${listing})`.execute(db);
    for (const u of [owner, ...others])
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
        values (${stay}, ${u}, current_date - 100, now())`.execute(db);
    return { stay, listing };
  }

  /** `who` likes (or passes on) the listing, as the deck would record it. */
  async function swipe(who: string, listing: string, owner: string, action = 'like') {
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.swipes (swiper_id, target_id, listing_id, action)
        values (${who}, ${owner}, ${listing}, ${action}::public.swipe_action)`.execute(tx);
    });
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const call = (user: string, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) =>
    app.inject({ method, url: `/v1${path}`, headers: as(user), ...(payload ? { payload } : {}) });
  /** As DigiLocker would (the triggers want its record, which these members have none of). */
  const setVerified = (user: string, on: boolean) =>
    db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`update public.profiles set is_identity_verified = ${on},
          verified_gender = ${on ? 'female' : null}::public.verified_gender where id = ${user}`.execute(
        tx,
      );
    });
  const offers = async (user: string) =>
    ReplacementOffers.parse((await call(user, 'GET', '/me/replacement-offers')).json()).data;
  const answer = (user: string, requestId: string, accept: boolean) =>
    call(user, 'POST', `/replacements/${requestId}/answer`, { accept });
  const current = async (user: string, stay: string) =>
    CurrentReplacement.parse((await call(user, 'GET', `/stays/${stay}/replacement`)).json()).data;

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      replacementsRepo: (deps) => {
        cipher = deps.cipher;
        return pgReplacementsRepository(db, deps);
      },
      staysRepo: pgStaysRepository(db),
      reviewsRepo: pgReviewsRepository(db),
      meRepo: pgMeRepository(db),
      listingRepo: (deps) => pgListingRepository(db, deps),
    });
  });

  afterAll(async () => {
    if (stays.length)
      await sql`delete from public.stays where id in (${sql.join(stays)})`.execute(db);
    if (users.length) {
      await sql`delete from public.swipes where swiper_id in (${sql.join(users)})`.execute(db);
      await sql`update public.listings set deleted_at = now() where owner_id in (${sql.join(users)})`.execute(
        db,
      );
      await sql`delete from public.listings where owner_id in (${sql.join(users)})`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('start, candidates, every member staying approves, and the candidate joins', async () => {
    const asha = await member('Asha', 'have_room');
    const meera = await member('Meera');
    const cara = await member('Cara');
    const dan = await member('Dan');
    const stranger = await member('Sam');
    const { stay } = await stayWithListing(asha, [meera]);
    expect(await current(asha, stay)).toBeNull();

    const res = await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(10) });
    expect(res.statusCode, res.body).toBe(201);
    const req = ReplacementRequest.parse(res.json());
    expect(req).toMatchObject({
      status: 'open',
      moveOutOn: istDay(10),
      leavingUserId: meera,
      listingStatus: 'draft',
    });
    expect(req.remaining.map((m) => m.userId)).toEqual([asha]);
    const copy = await sql<{
      owner_id: string;
      rent_per_person_inr: number;
      available_from: string;
    }>`
      select owner_id, rent_per_person_inr, available_from::text from public.listings where id = ${req.listingId}`.execute(
      db,
    );
    expect(copy.rows).toEqual([
      { owner_id: meera, rent_per_person_inr: 18000, available_from: istDay(10) },
    ]);
    const parts = await sql<{
      n: number;
    }>`select (select count(*) from public.listing_rules where listing_id = ${req.listingId})
      + (select count(*) from public.listing_costs where listing_id = ${req.listingId}) as n`.execute(
      db,
    );
    expect(Number(parts.rows[0]!.n)).toBe(2);
    expect(
      (await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(5) })).json()
        .code,
    ).toBe('replacement.exists');

    // FR-LST-01: Meera has no room on her profile, yet may own and publish this listing.
    const ownsRoom = async () =>
      (
        await sql<{
          ok: boolean;
        }>`select public.lists_own_room(${meera}::uuid, ${req.listingId}::uuid) as ok`.execute(db)
      ).rows[0]!.ok;
    expect(await ownsRoom()).toBe(true);
    await swipe(cara, req.listingId!, meera);
    await swipe(dan, req.listingId!, meera, 'pass');
    const seen = (await current(asha, stay))!;
    expect(seen.candidates.map((c) => [c.displayName, c.status])).toEqual([['Cara', 'pending']]);
    expect((await call(stranger, 'GET', `/stays/${stay}/replacement`)).statusCode).toBe(404);

    // The leaving member does not decide; Dan (a pass) is no candidate.
    const approve = (user: string, candidateId: string, verdict = 'approved') =>
      call(user, 'POST', `/replacements/${req.id}/approvals`, { candidateId, verdict });
    expect((await approve(meera, cara)).statusCode).toBe(404);
    expect((await approve(asha, dan)).statusCode).toBe(404);
    expect(
      ReplacementRequest.parse((await approve(asha, cara, 'rejected')).json()).candidates[0]!
        .status,
    ).toBe('rejected');
    // Everyone staying said yes: Cara is asked, and nobody has joined yet.
    expect(await offers(cara)).toEqual([]);
    const chosen = ReplacementRequest.parse((await approve(asha, cara)).json());
    expect(chosen).toMatchObject({ status: 'open', acceptedCandidateId: null });
    expect(chosen.candidates[0]).toMatchObject({ status: 'approved', verified: true });
    expect(await offers(cara)).toEqual([
      expect.objectContaining({ requestId: req.id, moveInOn: istDay(10), flatmates: ['Asha'] }),
    ]);
    // Only she can answer, and only once DigiLocker verified her.
    expect((await answer(dan, req.id, true)).statusCode).toBe(404);
    await setVerified(cara, false);
    expect((await answer(cara, req.id, true)).json().code).toBe('verification.required');
    await setVerified(cara, true);
    expect((await answer(cara, req.id, true)).statusCode).toBe(204);
    expect(await offers(cara)).toEqual([]);
    expect((await answer(cara, req.id, false)).statusCode).toBe(404);
    expect(await current(asha, stay)).toMatchObject({
      status: 'filled',
      acceptedCandidateId: cara,
    });

    // Meera keeps the home until that day is over; then the worker moves her out.
    const members = await sql<{
      user_id: string;
      joined_on: string;
      left_on: string | null;
      leaving_on: string | null;
    }>`
      select user_id, joined_on::text, left_on::text, leaving_on::text from public.stay_members where stay_id = ${stay}`.execute(
      db,
    );
    expect(members.rows).toEqual(
      expect.arrayContaining([
        { user_id: meera, joined_on: expect.any(String), left_on: null, leaving_on: istDay(10) },
        { user_id: cara, joined_on: istDay(10), left_on: null, leaving_on: null },
      ]),
    );
    // Someone is coming: the day cannot be taken back or moved later.
    const takeBack = await app.inject({
      method: 'DELETE',
      url: `/v1/stays/${stay}/members/me/leave`,
      headers: as(meera),
    });
    expect(takeBack.json().code).toBe('replacement.closed');
    const later = await call(meera, 'POST', `/stays/${stay}/members/me/leave`, {
      leftOn: istDay(20),
    });
    expect(later.json().code).toBe('stay.invalid_date');
    await sql`select private.leave_stay(${stay}, ${meera}, ${istDay(10)}::date, 14)`.execute(db);
    const round = await sql<{
      user_id: string;
    }>`select rm.user_id from public.review_round_members rm
      join public.review_rounds rr on rr.id = rm.round_id
     where rr.stay_id = ${stay} and rr.trigger = 'move_out'`.execute(db);
    expect(round.rows.map((r) => r.user_id).sort()).toEqual([asha, meera].sort());
    const told = await sql<{ type: string }>`select type from public.notifications
      where user_id = ${cara} and type like 'stay.%'`.execute(db);
    expect(told.rows.map((r) => r.type)).toEqual(['stay.replacement_offer', 'stay.member_left']);
    expect((await approve(asha, cara)).json().code).toBe('replacement.closed');
    expect(await ownsRoom()).toBe(false);
  });

  it('cancel removes the copied draft; nobody alone; a busy candidate waits', async () => {
    const asha = await member('Asha', 'have_room');
    const meera = await member('Meera');
    const { stay } = await stayWithListing(asha, [meera]);
    const req = ReplacementRequest.parse(
      (await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(3) })).json(),
    );
    expect((await call(asha, 'POST', `/replacements/${req.id}/cancel`)).statusCode).toBe(404);
    expect((await call(meera, 'POST', `/replacements/${req.id}/cancel`)).statusCode).toBe(204);
    const draft = await sql<{ deleted: boolean }>`select deleted_at is not null as deleted
      from public.listings where id = ${req.listingId}`.execute(db);
    expect(draft.rows).toEqual([{ deleted: true }]);
    expect(
      (await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(90) })).json()
        .code,
    ).toBe('stay.invalid_date');

    // A candidate already living elsewhere cannot be accepted until they move out.
    const busy = await member('Bina');
    await stayWithListing(busy, [await member('Other')]);
    const again = ReplacementRequest.parse(
      (await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(3) })).json(),
    );
    await swipe(busy, again.listingId!, meera);
    expect(
      (
        await call(asha, 'POST', `/replacements/${again.id}/approvals`, {
          candidateId: busy,
          verdict: 'approved',
        })
      ).json().code,
    ).toBe('replacement.candidate_busy');

    // Alone in a stay: nothing to replace.
    const solo = await member('Solo', 'have_room');
    const left = await member('Gone');
    const { stay: soloStay } = await stayWithListing(solo, []);
    await sql`insert into public.stay_members (stay_id, user_id, joined_on, left_on, confirmed_at)
      values (${soloStay}, ${left}, current_date - 100, current_date - 5, now())`.execute(db);
    expect(
      (await call(solo, 'POST', `/stays/${soloStay}/replacements`, { moveOutOn: istDay(3) })).json()
        .code,
    ).toBe('replacement.alone');
  });

  it('a chosen candidate can say no, and the home chooses someone else', async () => {
    const asha = await member('Asha', 'have_room');
    const meera = await member('Meera');
    const cara = await member('Cara');
    const dia = await member('Dia');
    const { stay } = await stayWithListing(asha, [meera]);
    const req = ReplacementRequest.parse(
      (await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(0) })).json(),
    );
    for (const who of [cara, dia]) {
      await swipe(who, req.listingId!, meera);
      await call(asha, 'POST', `/replacements/${req.id}/approvals`, {
        candidateId: who,
        verdict: 'approved',
      });
    }
    expect((await answer(cara, req.id, false)).statusCode).toBe(204);
    const seen = (await current(asha, stay))!;
    expect(Object.fromEntries(seen.candidates.map((c) => [c.displayName, c.status]))).toEqual({
      Cara: 'declined',
      Dia: 'approved',
    });
    // Changing her mind is too late; Dia, chosen as well, takes it.
    expect((await answer(cara, req.id, true)).statusCode).toBe(404);
    expect((await answer(dia, req.id, true)).statusCode).toBe(204);
    expect((await current(asha, stay))!.acceptedCandidateId).toBe(dia);
    const told = await sql<{ type: string }>`select type from public.notifications
      where user_id = ${meera} and type like 'stay.replacement%' order by created_at, id`.execute(
      db,
    );
    expect(told.rows.map((r) => r.type)).toEqual([
      'stay.replacement_declined',
      'stay.replacement_filled',
    ]);
  });

  it('the copied draft keeps a readable address; chores go on without the member who left', async () => {
    const asha = await member('Asha', 'have_room');
    const meera = await member('Meera');
    const cara = await member('Cara');
    const { stay, listing } = await stayWithListing(asha, [meera]);
    await sql`update public.listings set address_enc = ${cipher.encrypt('12, Sector 45', listing)}
               where id = ${listing}`.execute(db);
    await sql`insert into public.chores (stay_id, title, rotation, current_index, recurrence, next_due_on, created_by)
      values (${stay}, 'Dishes', ${[meera, asha]}::uuid[], 0, 'weekly', current_date + 1, ${asha})`.execute(
      db,
    );
    const req = ReplacementRequest.parse(
      (await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(3) })).json(),
    );
    const copy = await sql<{ address_enc: Buffer }>`select address_enc from public.listings
      where id = ${req.listingId}`.execute(db);
    expect(cipher.decrypt(copy.rows[0]!.address_enc, req.listingId!)).toBe('12, Sector 45');

    await swipe(cara, req.listingId!, meera);
    await call(asha, 'POST', `/replacements/${req.id}/approvals`, {
      candidateId: cara,
      verdict: 'approved',
    });
    expect((await answer(cara, req.id, true)).statusCode).toBe(204);
    const rota = await sql<{ rotation: string[] }>`select rotation::text[] as rotation
      from public.chores where stay_id = ${stay}`.execute(db);
    expect(rota.rows[0]!.rotation).toContain(meera);
    await sql`select private.leave_stay(${stay}, ${meera}, ${istDay(3)}::date, 14)`.execute(db);
    const chore = await sql<{ rotation: string[] }>`select rotation::text[] as rotation
      from public.chores where stay_id = ${stay}`.execute(db);
    expect(chore.rows).toEqual([{ rotation: [asha] }]);
  });

  it('a leaving member whose home has no listing makes one, linked to the request', async () => {
    const asha = await member('Asha', 'have_room');
    const meera = await member('Meera');
    const zoya = await member('Zoya');
    const { stay, listing } = await stayWithListing(asha, [meera, zoya]);
    await sql`update public.stays set listing_id = null where id = ${stay}`.execute(db);
    const area = await sql<{ id: number }>`select area_id as id from public.listings
      where id = ${listing}`.execute(db);
    const body = {
      title: 'Sunny room near Cyber Hub',
      areaId: Number(area.rows[0]!.id),
      location: { lat: 28.4951, lng: 77.0889 },
      bhk: 3,
      roomType: 'private',
      furnishing: 'semi_furnished',
      availableFrom: istDay(3),
      totalFlatmates: 3,
      currentFlatmates: 2,
      rentPerPersonInr: 18000,
      depositPerPersonInr: 36000,
    };
    // Not before she is leaving, and never for someone who stays.
    expect((await call(meera, 'POST', '/listings', body)).statusCode).toBe(403);
    const req = ReplacementRequest.parse(
      (await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(3) })).json(),
    );
    expect(req.listingId).toBeNull();
    expect((await call(zoya, 'POST', '/listings', body)).statusCode).toBe(403);
    const made = await call(meera, 'POST', '/listings', body);
    expect(made.statusCode, made.body).toBe(201);
    const id = (made.json() as { id: string }).id;
    const link = (who: string) =>
      call(who, 'PUT', `/replacements/${req.id}/listing`, { listingId: id });
    expect((await link(zoya)).statusCode).toBe(404);
    const linked = await link(meera);
    expect(linked.statusCode, linked.body).toBe(200);
    expect(await current(asha, stay)).toMatchObject({ id: req.id, listingId: id });
    // The room has its listing now: no second one.
    expect((await call(meera, 'POST', '/listings', body)).statusCode).toBe(403);
  });

  it('leaving without a replacement closes the request and its draft, for the next one', async () => {
    const asha = await member('Asha', 'have_room');
    const meera = await member('Meera');
    const zoya = await member('Zoya');
    const { stay } = await stayWithListing(asha, [meera, zoya]);
    const req = ReplacementRequest.parse(
      (await call(meera, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(3) })).json(),
    );
    const left = await call(meera, 'POST', `/stays/${stay}/members/me/leave`, {
      leftOn: istDay(0),
    });
    expect(left.statusCode, left.body).toBe(200);
    expect(await current(asha, stay)).toMatchObject({ id: req.id, status: 'cancelled' });
    const draft = await sql<{ gone: boolean }>`select deleted_at is not null as gone
      from public.listings where id = ${req.listingId}`.execute(db);
    expect(draft.rows).toEqual([{ gone: true }]);
    // Zoya can start her own now.
    expect(
      (await call(zoya, 'POST', `/stays/${stay}/replacements`, { moveOutOn: istDay(3) }))
        .statusCode,
    ).toBe(201);
  });

  it('a suspended member reads a home and may leave it, but writes nothing', async () => {
    const asha = await member('Asha', 'have_room');
    const meera = await member('Meera');
    const { stay } = await stayWithListing(asha, [meera]);
    await sql`update public.profiles set suspended_until = now() + interval '7 days'
               where id = ${meera}`.execute(db);
    expect(await current(meera, stay)).toBeNull();
    const start = await call(meera, 'POST', `/stays/${stay}/replacements`, {
      moveOutOn: istDay(3),
    });
    expect([start.statusCode, start.json().code]).toEqual([403, 'account.suspended']);
    expect(
      (await call(meera, 'POST', `/stays/${stay}/members/me/leave`, { leftOn: istDay(0) }))
        .statusCode,
    ).toBe(200);
  });
});

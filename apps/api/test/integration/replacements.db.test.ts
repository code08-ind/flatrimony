/**
 * The replacement finder on Postgres through HTTP (v1.1; FR-REPL-01..03; docs/05 §8.18): the
 * leaving member starts a request and the stay's listing is copied as their draft (even without a
 * "have a room" profile); members who like it are candidates; every member staying must approve;
 * then the candidate joins, the leaving member moves out on the date and a move-out round opens;
 * cancelling removes the draft. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CurrentReplacement, ReplacementRequest } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgReplacementsRepository } from '../../src/modules/stays/replacements-repository.js';

const url = process.env.DATABASE_URL;
const istDay = (days: number) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!url)('replacement finder (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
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
  const current = async (user: string, stay: string) =>
    CurrentReplacement.parse((await call(user, 'GET', `/stays/${stay}/replacement`)).json()).data;

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      replacementsRepo: pgReplacementsRepository(db),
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
    const filled = ReplacementRequest.parse((await approve(asha, cara)).json());
    expect(filled).toMatchObject({ status: 'filled', acceptedCandidateId: cara });

    const members = await sql<{ user_id: string; joined_on: string; left_on: string | null }>`
      select user_id, joined_on::text, left_on::text from public.stay_members where stay_id = ${stay}`.execute(
      db,
    );
    expect(members.rows).toEqual(
      expect.arrayContaining([
        { user_id: meera, joined_on: expect.any(String), left_on: istDay(10) },
        { user_id: cara, joined_on: istDay(10), left_on: null },
      ]),
    );
    const round = await sql<{
      user_id: string;
    }>`select rm.user_id from public.review_round_members rm
      join public.review_rounds rr on rr.id = rm.round_id
     where rr.stay_id = ${stay} and rr.trigger = 'move_out'`.execute(db);
    expect(round.rows.map((r) => r.user_id).sort()).toEqual([asha, meera].sort());
    const told = await sql<{ type: string }>`select type from public.notifications
      where user_id = ${cara} and type like 'stay.%'`.execute(db);
    expect(told.rows.map((r) => r.type)).toEqual(['stay.replacement_accepted']);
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
});

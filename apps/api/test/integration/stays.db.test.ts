/**
 * Stays on Postgres through HTTP (v1.1; FR-PASS-02; docs/05 §8.16): starting one from a
 * "Rishta pakka" match (who may, which dates, one per match, one at a time), the other member
 * confirming, leaving (called off while pending; the stay ends when fewer than two remain), the
 * notifications, and account deletion leaving the stay. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CurrentReviewRound, CurrentStay, MyPassport, Stay } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgStaysRepository } from '../../src/modules/stays/repository.js';
import { pgReviewsRepository } from '../../src/modules/stays/reviews-repository.js';
import { pgPrivacyRepository } from '../../src/modules/privacy/repository.js';

const url = process.env.DATABASE_URL;
/** A date `days` from today in IST, as YYYY-MM-DD. */
const istDay = (days: number) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!url)('stays (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];

  async function member(name: string, verified = true): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9195${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, ${name}, 'need_room', ${verified}, ${verified ? 'female' : null}::public.verified_gender)`.execute(
        tx,
      );
    });
    return id;
  }

  async function match(x: string, y: string, status = 'moving_in'): Promise<string> {
    const [a, b] = x < y ? [x, y] : [y, x];
    const id = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
      values (${id}, ${a}, ${b}, 'person', 80, '{}'::jsonb, ${status}::public.match_status)`.execute(
      db,
    );
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const start = (user: string, matchId: string, startedOn = istDay(0)) =>
    app.inject({
      method: 'POST',
      url: '/v1/stays',
      headers: as(user),
      payload: { matchId, startedOn },
    });
  const confirm = (user: string, stayId: string) =>
    app.inject({ method: 'POST', url: `/v1/stays/${stayId}/confirm`, headers: as(user) });
  const leave = (user: string, stayId: string, leftOn = istDay(0)) =>
    app.inject({
      method: 'POST',
      url: `/v1/stays/${stayId}/members/me/leave`,
      headers: as(user),
      payload: { leftOn },
    });
  const current = async (user: string) =>
    CurrentStay.parse(
      (await app.inject({ method: 'GET', url: '/v1/stays/current', headers: as(user) })).json(),
    ).data;
  const notes = async (user: string) =>
    (
      await sql<{ type: string }>`select type from public.notifications
        where user_id = ${user} and type like 'stay.%' order by created_at, id`.execute(db)
    ).rows.map((r) => r.type);

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      staysRepo: pgStaysRepository(db),
      reviewsRepo: pgReviewsRepository(db),
    });
  });

  afterAll(async () => {
    if (users.length) {
      await sql`delete from public.stays where id in (
        select stay_id from public.stay_members where user_id in (${sql.join(users)}))`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('starts from a Rishta pakka match; the other member confirms; it shows as current', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    expect(await current(asha)).toBeNull();

    const res = await start(asha, m, istDay(3));
    expect(res.statusCode, res.body).toBe(201);
    const stay = Stay.parse(res.json());
    expect(stay).toMatchObject({
      status: 'pending_confirmation',
      matchId: m,
      startedOn: istDay(3),
      createdBy: asha,
    });
    expect(stay.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: asha, confirmed: true, joinedOn: istDay(3) }),
        expect.objectContaining({ userId: meera, confirmed: false, leftOn: null }),
      ]),
    );
    expect(await notes(meera)).toEqual(['stay.confirm_requested']);

    // The same match again: the existing stay (200), from either member.
    const again = await start(meera, m);
    expect(again.statusCode).toBe(200);
    expect(Stay.parse(again.json()).id).toBe(stay.id);

    // Confirming twice is fine; the starter confirming changes nothing.
    expect(Stay.parse((await confirm(asha, stay.id)).json()).status).toBe('pending_confirmation');
    const active = Stay.parse((await confirm(meera, stay.id)).json());
    expect(active.status).toBe('active');
    expect(active.members.every((x) => x.confirmed)).toBe(true);
    expect(await notes(asha)).toEqual(['stay.active']);
    expect((await current(meera))?.id).toBe(stay.id);
    expect((await confirm(meera, stay.id)).statusCode).toBe(200);
  });

  it('only verified members of a moving_in match, with a date near today, one stay at a time', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const tara = await member('Tara');
    const unverified = await member('Uma', false);
    const outsider = await member('Olga');
    const chatting = await match(asha, await member('Nina'), 'chatting');
    expect((await start(asha, chatting)).json().code).toBe('stay.not_moving_in');
    const m = await match(asha, meera);
    expect((await start(outsider, m)).statusCode).toBe(404);
    expect((await start(asha, randomUUID())).statusCode).toBe(404);
    expect((await start(asha, m, istDay(61))).json().code).toBe('stay.invalid_date');
    expect((await start(asha, m, istDay(-61))).json().code).toBe('stay.invalid_date');
    const u = await match(unverified, tara);
    expect((await start(unverified, u)).json().code).toBe('verification.required');
    expect((await start(tara, u)).json().code).toBe('verification.other_party_pending');

    // A block hides the match.
    await sql`insert into public.blocks (blocker_id, blocked_id) values (${meera}, ${asha})`.execute(
      db,
    );
    expect((await start(asha, m)).statusCode).toBe(404);
    await sql`delete from public.blocks where blocker_id = ${meera}`.execute(db);

    expect((await start(asha, m, istDay(-10))).statusCode).toBe(201);
    // Asha is in a stay (pending): another one, with Tara, waits until she leaves it.
    const other = await match(asha, tara);
    expect((await start(tara, other)).json().code).toBe('stay.already_in_stay');

    // Strangers see nothing.
    const stay = (await current(asha))!;
    expect((await confirm(outsider, stay.id)).statusCode).toBe(404);
    expect((await leave(outsider, stay.id)).statusCode).toBe(404);
  });

  it('leaving: called off while pending; an active stay ends when fewer than two remain', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    const pending = Stay.parse((await start(asha, m, istDay(-5))).json());
    const off = CurrentStay.parse((await leave(meera, pending.id)).json());
    expect(off.data).toBeNull();
    expect(await current(asha)).toBeNull();
    expect(await notes(asha)).toEqual(['stay.called_off']);
    expect(
      (await sql`select 1 from public.stays where id = ${pending.id}`.execute(db)).rows,
    ).toHaveLength(0);

    // Started again (the match has no stay now), confirmed, then Meera moves out.
    const stay = Stay.parse((await start(meera, m, istDay(-5))).json());
    await confirm(asha, stay.id);
    // Not before joining, not far ahead.
    expect((await leave(meera, stay.id, istDay(-6))).json().code).toBe('stay.invalid_date');
    expect((await leave(meera, stay.id, istDay(61))).json().code).toBe('stay.invalid_date');
    const ended = CurrentStay.parse((await leave(meera, stay.id, istDay(-1))).json()).data!;
    expect(ended).toMatchObject({ status: 'ended', endedOn: istDay(-1) });
    expect(ended.members.every((x) => x.leftOn === istDay(-1))).toBe(true);
    expect(await current(asha)).toBeNull();
    expect(await notes(asha)).toContain('stay.ended');
    // Gone from both: no more leaving or confirming.
    expect((await leave(asha, stay.id)).statusCode).toBe(404);
    // Free for a new stay with someone else.
    const tara = await member('Tara');
    expect((await start(asha, await match(asha, tara))).statusCode).toBe(201);
  });

  const del = (user: string, path: string) =>
    app.inject({ method: 'DELETE', url: `/v1/stays/${path}`, headers: as(user) });
  const vote = (user: string, stayId: string, target: string) =>
    app.inject({
      method: 'PUT',
      url: `/v1/stays/${stayId}/members/${target}/removal-vote`,
      headers: as(user),
    });
  const dueLeaves = (today: string) =>
    sql`select private.apply_due_leaves(${today}::date, 14, 100)`.execute(db);

  it('a later move-out day is a plan: the home stays open until it is over, and it can be taken back', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const stay = Stay.parse((await start(asha, await match(asha, meera), istDay(-20))).json());
    await confirm(meera, stay.id);

    const planned = CurrentStay.parse((await leave(meera, stay.id, istDay(5))).json()).data!;
    expect(planned.status).toBe('active');
    expect(planned.members.find((m) => m.userId === meera)).toMatchObject({
      leftOn: null,
      leavingOn: istDay(5),
    });
    expect((await current(meera))?.id).toBe(stay.id);
    expect(await notes(asha)).toContain('stay.member_leaving');

    // Taken back, then planned again.
    expect(Stay.parse((await del(meera, `${stay.id}/members/me/leave`)).json())).toMatchObject({
      status: 'active',
    });
    expect((await current(meera))!.members.every((m) => m.leavingOn === null)).toBe(true);
    expect(await notes(asha)).toContain('stay.member_staying');
    await leave(meera, stay.id, istDay(5));

    // Still hers on the day itself; over once the day is.
    await dueLeaves(istDay(5));
    expect((await current(meera))?.status).toBe('active');
    await dueLeaves(istDay(6));
    await dueLeaves(istDay(6));
    expect(await current(meera)).toBeNull();
    const row = await sql<{ status: string; ended_on: string; rounds: number }>`
      select status::text, ended_on::text as ended_on,
             (select count(*)::int from public.review_rounds r where r.stay_id = s.id) as rounds
        from public.stays s where id = ${stay.id}`.execute(db);
    expect(row.rows[0]).toEqual({ status: 'ended', ended_on: istDay(5), rounds: 1 });
    expect((await notes(asha)).filter((n) => n === 'stay.ended')).toHaveLength(1);
  });

  it('everyone else living there can remove a housemate, who is told only then', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const riya = await member('Riya');
    const outsider = await member('Olga');
    const stay = Stay.parse((await start(asha, await match(asha, meera), istDay(-20))).json());
    await confirm(meera, stay.id);
    // Two in a home: nobody else to agree, so moving out is the way.
    expect((await vote(asha, stay.id, meera)).json().code).toBe('stay.removal_too_few');
    expect((await current(asha))!.members.every((m) => m.removal === null)).toBe(true);

    await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
      values (${stay.id}, ${riya}, current_date - 5, now())`.execute(db);
    expect((await vote(outsider, stay.id, riya)).statusCode).toBe(404);
    expect((await vote(asha, stay.id, asha)).statusCode).toBe(404);
    const removal = async (viewer: string) =>
      (await current(viewer))!.members.find((m) => m.userId === riya)!.removal;
    expect((await vote(asha, stay.id, riya)).statusCode).toBe(200);
    expect(await removal(asha)).toEqual({ votes: 1, needed: 2, mine: true });
    expect(await removal(meera)).toEqual({ votes: 1, needed: 2, mine: false });
    // Riya sees nothing of it.
    expect(await removal(riya)).toBeNull();
    expect(await notes(riya)).toEqual([]);

    // Taken back, then both agree.
    expect((await del(asha, `${stay.id}/members/${riya}/removal-vote`)).statusCode).toBe(200);
    expect(await removal(asha)).toEqual({ votes: 0, needed: 2, mine: false });
    await vote(meera, stay.id, riya);
    const after = Stay.parse((await vote(asha, stay.id, riya)).json());
    expect(after.status).toBe('active');
    expect(after.members.find((m) => m.userId === riya)!.leftOn).toBe(istDay(0));
    expect(await current(riya)).toBeNull();
    expect(await notes(riya)).toContain('stay.removed');
    const left =
      await sql`select 1 from public.stay_removal_votes where stay_id = ${stay.id}`.execute(db);
    expect(left.rows).toHaveLength(0);
  });

  it('once both confirm, the room is taken: its live listing is paused and its owner told', async () => {
    const owner = await member('Asha');
    const seeker = await member('Meera');
    const listing = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk,
          room_type, furnishing, available_from, total_flatmates, current_flatmates, rent_per_person_inr,
          deposit_per_person_inr, published_at, expires_at)
        values (${listing}, ${owner}, 'active', 'Sunny room', (select min(id) from ref.areas),
          extensions.st_point(77.07, 28.45)::extensions.geography, 2, 'private', 'semi_furnished', current_date,
          2, 1, 18000, 36000, now(), now() + interval '7 days')`.execute(tx);
    });
    const status = async () =>
      (
        await sql<{ status: string }>`select status::text from public.listings
          where id = ${listing}`.execute(db)
      ).rows[0]!.status;
    // A person match whose owner showed this room in the chat.
    const m = await match(owner, seeker);
    await sql`insert into public.match_rooms (match_id, listing_id, shared_by)
      values (${m}, ${listing}, ${owner})`.execute(db);
    const stay = Stay.parse((await start(owner, m)).json());
    expect(stay.listingId).toBe(listing);
    expect(await status()).toBe('active');
    await confirm(seeker, stay.id);
    expect(await status()).toBe('paused');
    const told = await sql<{ user_id: string }>`select user_id from public.notifications
      where type = 'listing.filled' and params ->> 'listingId' = ${listing}`.execute(db);
    expect(told.rows).toEqual([{ user_id: owner }]);
    await sql`delete from public.stays where id = ${stay.id}`.execute(db);
    await sql`update public.listings set deleted_at = now() where id = ${listing}`.execute(db);
    await sql`delete from public.listings where id = ${listing}`.execute(db);
  });

  it('deleting an account leaves its stay, which ends with one member left', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const stay = Stay.parse((await start(asha, await match(asha, meera), istDay(-20))).json());
    await confirm(meera, stay.id);
    const out = await pgPrivacyRepository(db).deleteAccount(meera);
    expect(out.status).toBe('ok');
    const row = await sql<{ status: string; ended_on: string }>`
      select status, ended_on::text as ended_on from public.stays where id = ${stay.id}`.execute(
      db,
    );
    expect(row.rows[0]).toEqual({ status: 'ended', ended_on: istDay(0) });
    expect(await current(asha)).toBeNull();
  });

  describe('review rounds (FR-PASS-03, 04)', () => {
    const round = async (user: string, locale = 'en') =>
      CurrentReviewRound.parse(
        (
          await app.inject({
            method: 'GET',
            url: '/v1/review-rounds/current',
            headers: { ...as(user), 'accept-language': locale },
          })
        ).json(),
      ).data;
    const submit = (user: string, roundId: string, confirmations: object[]) =>
      app.inject({
        method: 'POST',
        url: `/v1/review-rounds/${roundId}/habit-confirmations`,
        headers: as(user),
        payload: { confirmations },
      });
    const reference = (user: string, roundId: string, toUserId: string, body: string) =>
      app.inject({
        method: 'POST',
        url: `/v1/review-rounds/${roundId}/references`,
        headers: as(user),
        payload: { toUserId, body },
      });

    it('moving out opens a round; double-blind until everyone submits; then revealed', async () => {
      const asha = await member('Asha');
      const meera = await member('Meera');
      const outsider = await member('Olga');
      const stay = Stay.parse((await start(asha, await match(asha, meera), istDay(-40))).json());
      await confirm(meera, stay.id);
      expect(await round(asha)).toBeNull();
      await leave(meera, stay.id, istDay(0));

      const r = (await round(asha))!;
      expect(r).toMatchObject({
        stayId: stay.id,
        trigger: 'move_out',
        dueOn: istDay(0),
        submitted: false,
        waitingFor: 2,
        members: [{ userId: meera, displayName: 'Meera' }],
        mine: { confirmations: [], references: [] },
      });
      expect(r.tags.map((t) => t.id)).toContain('tidy');
      expect((await round(asha, 'hi'))!.tags.find((t) => t.id === 'tidy')!.label).not.toBe('Tidy');
      expect(await notes(meera)).toContain('stay.review_open');

      // Only the round's members, only about each other, only offered tags.
      expect((await submit(outsider, r.id, [])).statusCode).toBe(404);
      expect(
        (await submit(asha, r.id, [{ toUserId: asha, tagId: 'tidy', verdict: 'confirmed' }]))
          .statusCode,
      ).toBe(422);
      expect(
        (await submit(asha, r.id, [{ toUserId: meera, tagId: 'nope', verdict: 'confirmed' }]))
          .statusCode,
      ).toBe(422);
      expect((await reference(asha, r.id, meera, 'Too short')).statusCode).toBe(422);

      // Asha writes a reference (a number in it is hidden) and submits.
      expect(
        (
          await reference(
            asha,
            r.id,
            meera,
            'Meera kept the kitchen spotless. Call her on 9876543210 if you like.',
          )
        ).statusCode,
      ).toBe(204);
      expect(
        (
          await submit(asha, r.id, [
            { toUserId: meera, tagId: 'tidy', verdict: 'confirmed' },
            { toUserId: meera, tagId: 'night_owl', verdict: 'disputed' },
          ])
        ).statusCode,
      ).toBe(204);
      const mine = (await round(asha))!;
      expect(mine).toMatchObject({ submitted: true, waitingFor: 1 });
      expect(mine.mine.confirmations).toHaveLength(2);
      expect(mine.mine.references[0]!.body).not.toContain('9876543210');
      // Meera sees only her own (nothing yet), never Asha's.
      expect((await round(meera))!.mine).toEqual({ confirmations: [], references: [] });

      // Meera submits: everyone has, so it is revealed and both are told.
      expect(
        (await submit(meera, r.id, [{ toUserId: asha, tagId: 'tidy', verdict: 'confirmed' }]))
          .statusCode,
      ).toBe(204);
      expect(await round(asha)).toBeNull();
      expect(await notes(asha)).toContain('stay.review_revealed');
      const closed = await submit(asha, r.id, []);
      expect(closed.json().code).toBe('review.closed');
      expect((await reference(asha, r.id, meera, 'Changing my mind about this.')).json().code).toBe(
        'review.closed',
      );
      const refs = await pgReviewsRepository(db).references(meera);
      expect(refs).toHaveLength(1);
      expect(refs[0]!.writtenOn).toBe(istDay(0));
    });

    it('the member sees what past flatmates said and flags an unfair item (FR-PASS-06)', async () => {
      const asha = await member('Asha');
      const meera = await member('Meera');
      const stay = Stay.parse((await start(asha, await match(asha, meera), istDay(-40))).json());
      await confirm(meera, stay.id);
      await leave(asha, stay.id, istDay(0));
      const r = (await round(asha))!;
      await reference(asha, r.id, meera, 'Meera never once cleaned the shared kitchen.');
      await submit(asha, r.id, [{ toUserId: meera, tagId: 'night_owl', verdict: 'confirmed' }]);
      const mine = async (user: string) =>
        MyPassport.parse(
          (await app.inject({ method: 'GET', url: '/v1/me/passport', headers: as(user) })).json(),
        ).items;
      // Hidden until the reveal.
      expect(await mine(meera)).toEqual([]);
      await submit(meera, r.id, []);
      const items = await mine(meera);
      expect(items.map((i) => [i.kind, i.label ?? i.body, i.flagged])).toEqual(
        expect.arrayContaining([
          ['confirmation', 'Night owl', false],
          ['reference', 'Meera never once cleaned the shared kitchen.', false],
        ]),
      );
      const ref = items.find((i) => i.kind === 'reference')!;
      const flag = (user: string, id: string, reason = 'unfair') =>
        app.inject({
          method: 'POST',
          url: `/v1/passport/items/${id}/flag`,
          headers: as(user),
          payload: { reason, details: 'We shared cleaning on a rota.' },
        });
      // Only the person it is about.
      expect((await flag(asha, ref.id)).statusCode).toBe(404);
      expect((await flag(meera, randomUUID())).statusCode).toBe(404);
      const first = await flag(meera, ref.id);
      expect(first.statusCode).toBe(201);
      const again = await flag(meera, ref.id, 'abusive');
      expect(again.statusCode).toBe(200);
      expect(again.json().reportId).toBe(first.json().reportId);
      expect((await mine(meera)).find((i) => i.id === ref.id)!.flagged).toBe(true);
      const report = await sql<{ target_type: string; target_user_id: string; reason: string }>`
        select target_type::text, target_user_id, reason::text from public.reports
         where id = ${first.json().reportId}`.execute(db);
      expect(report.rows).toEqual([
        { target_type: 'reference', target_user_id: asha, reason: 'other' },
      ]);
      await sql`delete from public.reports where id = ${first.json().reportId}`.execute(db);
    });
  });
});

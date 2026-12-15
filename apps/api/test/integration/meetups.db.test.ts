/**
 * Pehli Mulaqat on Postgres through HTTP (T5.5; FR-MEET-01, 03; docs/05 §8.9, §8.11): proposing
 * (time window, one active proposal, flat visits for room matches only, contact details hidden in
 * the place), answering and cancelling (who may, when), notes in the chat, and "Still interested?"
 * (only after a meet-up, private, two yeses make it "Rishta pakka", a no closes the match).
 * Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DecisionState, Meetup, MeetupList } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgMeetupsRepository } from '../../src/modules/chat/meetups-repository.js';

const url = process.env.DATABASE_URL;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

describe.skipIf(!url)('meet-ups and "Still interested?" (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];

  async function member(name: string, verified = true): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9196${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, ${name}, 'need_room', ${verified}, ${verified ? 'female' : null}::public.verified_gender)`.execute(
        tx,
      );
    });
    return id;
  }

  async function match(x: string, y: string): Promise<string> {
    const [a, b] = x < y ? [x, y] : [y, x];
    const id = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
      values (${id}, ${a}, ${b}, 'person', 80, '{}'::jsonb, 'chatting')`.execute(db);
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const propose = (user: string, m: string, body: object) =>
    app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/meetups`,
      headers: as(user),
      payload: body,
    });
  const act = (user: string, meetupId: string, what: 'respond' | 'cancel', body?: object) =>
    app.inject({
      method: 'POST',
      url: `/v1/meetups/${meetupId}/${what}`,
      headers: as(user),
      ...(body ? { payload: body } : {}),
    });
  const decide = (user: string, m: string, stillInterested: boolean) =>
    app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/decision`,
      headers: { ...as(user), 'idempotency-key': randomUUID() },
      payload: { stillInterested },
    });
  const decision = async (user: string, m: string) =>
    DecisionState.parse(
      (
        await app.inject({ method: 'GET', url: `/v1/matches/${m}/decision`, headers: as(user) })
      ).json(),
    );
  /** As if the meet-up's time came and went. */
  const happened = (meetupId: string) =>
    db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`update public.meetups set starts_at = now() - interval '3 hours' where id = ${meetupId}`.execute(
        tx,
      );
    });

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      meetupsRepo: pgMeetupsRepository(db),
    });
  });

  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('propose, one at a time, answered by the other member (FR-MEET-01)', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    const res = await propose(asha, m, {
      startsAt: inHours(26),
      placeName: 'Cafe at Cyber Hub',
      placeLocation: { lat: 28.495, lng: 77.089 },
    });
    expect(res.statusCode, res.body).toBe(201);
    const mu = Meetup.parse(res.json());
    expect(mu).toMatchObject({ status: 'proposed', proposedBy: asha, isFlatVisit: false });
    const second = await propose(meera, m, { startsAt: inHours(30), placeName: 'Metro station' });
    expect(second.json().code).toBe('meetup.active_exists');
    // The proposer cannot answer their own proposal.
    expect((await act(asha, mu.id, 'respond', { response: 'accept' })).statusCode).toBe(409);
    const accepted = Meetup.parse(
      (await act(meera, mu.id, 'respond', { response: 'accept' })).json(),
    );
    expect(accepted).toMatchObject({ status: 'accepted', respondedBy: meera });
    // An accepted meet-up ahead still counts as the active one.
    expect(
      (await propose(meera, m, { startsAt: inHours(40), placeName: 'Park' })).json().code,
    ).toBe('meetup.active_exists');
    // Either member cancels before it starts; then a new one can be planned.
    expect(Meetup.parse((await act(meera, mu.id, 'cancel')).json()).status).toBe('cancelled');
    expect((await propose(meera, m, { startsAt: inHours(40), placeName: 'Park' })).statusCode).toBe(
      201,
    );
    const list = MeetupList.parse(
      (
        await app.inject({ method: 'GET', url: `/v1/matches/${m}/meetups`, headers: as(asha) })
      ).json(),
    );
    expect(list.data.map((x) => x.status)).toEqual(['proposed', 'cancelled']);
    const notes = await sql<{
      event: string;
    }>`select metadata ->> 'event' as event from public.messages
      where match_id = ${m} and kind = 'meetup' order by created_at, id`.execute(db);
    expect(notes.rows.map((n) => n.event)).toEqual([
      'proposed',
      'accepted',
      'cancelled',
      'proposed',
    ]);
  });

  it('time window, flat visits and contact details in the place', async () => {
    const a = await member('Isha');
    const b = await member('Neha');
    const m = await match(a, b);
    expect((await propose(a, m, { startsAt: inHours(0.5), placeName: 'Cafe' })).json().code).toBe(
      'meetup.invalid_time',
    );
    expect(
      (await propose(a, m, { startsAt: inHours(24 * 31), placeName: 'Cafe' })).json().code,
    ).toBe('meetup.invalid_time');
    expect(
      (await propose(a, m, { startsAt: inHours(5), placeName: 'The flat', isFlatVisit: true }))
        .statusCode,
    ).toBe(422);
    expect(
      (
        await propose(a, m, {
          startsAt: inHours(5),
          placeName: 'Cafe',
          placeLocation: { lat: 19.07, lng: 72.87 },
        })
      ).statusCode,
    ).toBe(422);
    const masked = Meetup.parse(
      (
        await propose(a, m, { startsAt: inHours(5), placeName: 'Call 9876543210 at the gate' })
      ).json(),
    );
    expect(masked.placeName).toBe('Call ••• at the gate');
    await act(a, masked.id, 'cancel');
    for (const placeName of [
      'Cafe\nat the gate',
      `Cafe${String.fromCharCode(8203)}`,
      String.fromCharCode(0x3164),
    ])
      expect((await propose(a, m, { startsAt: inHours(6), placeName })).statusCode).toBe(422);
  });

  it('gates: outsiders 404, both verified', async () => {
    const a = await member('Lata');
    const b = await member('Mira', false);
    const outsider = await member('Dev');
    const m = await match(a, b);
    expect(
      (await propose(outsider, m, { startsAt: inHours(5), placeName: 'Cafe' })).statusCode,
    ).toBe(404);
    expect((await propose(a, m, { startsAt: inHours(5), placeName: 'Cafe' })).json().code).toBe(
      'verification.other_party_pending',
    );
  });

  it('"Still interested?": only after a meet-up; two yeses make it Rishta pakka (FR-MEET-03)', async () => {
    const a = await member('Pooja');
    const b = await member('Sana');
    const m = await match(a, b);
    expect((await decide(a, m, true)).json().code).toBe('match.decision_not_open');
    const mu = Meetup.parse(
      (await propose(a, m, { startsAt: inHours(3), placeName: 'Cafe' })).json(),
    );
    await act(b, mu.id, 'respond', { response: 'accept' });
    await happened(mu.id);
    expect(await decision(a, m)).toEqual({ open: true, mine: null });
    expect((await decide(a, m, true)).statusCode).toBe(201);
    // Private: the other member never sees the answer.
    expect(await decision(b, m)).toEqual({ open: true, mine: null });
    expect((await decide(a, m, false)).json().code).toBe('conflict');
    expect((await decide(b, m, true)).statusCode).toBe(201);
    const status = await sql<{
      status: string;
    }>`select status from public.matches where id = ${m}`.execute(db);
    expect(status.rows[0]!.status).toBe('moving_in');
    const pakka = await sql<{ n: string }>`select count(*) as n from public.notifications
      where type = 'match.rishta_pakka' and params ->> 'matchId' = ${m}`.execute(db);
    expect(Number(pakka.rows[0]!.n)).toBe(2);
    expect((await decision(a, m)).open).toBe(false);
    // The same answer again, after the match moved in: answered the same way.
    expect((await decide(a, m, true)).statusCode).toBe(200);
  });

  it('a no closes the match politely; nobody is told who said it', async () => {
    const a = await member('Tara');
    const b = await member('Uma');
    const m = await match(a, b);
    const mu = Meetup.parse(
      (await propose(a, m, { startsAt: inHours(3), placeName: 'Cafe' })).json(),
    );
    await act(b, mu.id, 'respond', { response: 'accept' });
    await happened(mu.id);
    expect((await decide(b, m, false)).statusCode).toBe(201);
    const closed = await sql<{ status: string; reason: string; by: string | null }>`
      select status, closed_reason as reason, closed_by as by from public.matches where id = ${m}`.execute(
      db,
    );
    // Never who said no: the other member can read the match row.
    expect(closed.rows[0]).toEqual({ status: 'closed', reason: 'not_interested', by: null });
    expect((await decide(a, m, true)).json().code).toBe('match.closed');
    const ended = await sql<{ params: unknown }>`select params from public.notifications
      where user_id = ${a} and type = 'match.ended'`.execute(db);
    expect(ended.rows).toEqual([{ params: { matchId: m } }]);
  });

  it('check in at the meeting: in its window only, once each, the other told (FR-SAFE-05)', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const outsider = await member('Olga');
    const m = await match(asha, meera);
    const mu = Meetup.parse(
      (await propose(asha, m, { startsAt: inHours(26), placeName: 'Cafe at Cyber Hub' })).json(),
    );
    await act(meera, mu.id, 'respond', { response: 'accept' });
    const checkIn = (user: string) =>
      app.inject({ method: 'POST', url: `/v1/meetups/${mu.id}/check-in`, headers: as(user) });
    // A day ahead: too early.
    expect((await checkIn(asha)).json().code).toBe('meetup.check_in_closed');
    // Starting in 10 minutes: open.
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`update public.meetups set starts_at = now() + interval '10 minutes' where id = ${mu.id}`.execute(
        tx,
      );
    });
    const first = Meetup.parse((await checkIn(asha)).json());
    expect(first.checkedInBy).toEqual([asha]);
    expect(Meetup.parse((await checkIn(asha)).json()).checkedInBy).toEqual([asha]);
    expect(Meetup.parse((await checkIn(meera)).json()).checkedInBy).toEqual([asha, meera]);
    expect((await checkIn(outsider)).statusCode).toBe(404);
    const notes = await sql<{ event: string; sender: string }>`
      select metadata ->> 'event' as event, sender_id as sender from public.messages
       where match_id = ${m} and metadata ->> 'event' = 'checked_in' order by created_at`.execute(
      db,
    );
    expect(notes.rows).toEqual([
      { event: 'checked_in', sender: asha },
      { event: 'checked_in', sender: meera },
    ]);
    const told = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${meera} and type = 'meetup.checked_in'`.execute(db);
    expect(told.rows[0]!.n).toBe(1);
    // Long after: closed.
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`update public.meetups set starts_at = now() - interval '4 hours',
                  checked_in_by = '{}' where id = ${mu.id}`.execute(tx);
    });
    expect((await checkIn(asha)).json().code).toBe('meetup.check_in_closed');
  });

  it('upcoming across Rishtas: soonest first; past, closed, blocked and others left out', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const riya = await member('Riya');
    const tara = await member('Tara');
    const neha = await member('Neha');
    const outsider = await member('Kavya');
    const withMeera = await match(asha, meera);
    const withRiya = await match(asha, riya);
    const withTara = await match(asha, tara);
    const withNeha = await match(asha, neha);
    const later = Meetup.parse(
      (
        await propose(meera, withMeera, { startsAt: inHours(48), placeName: 'Cafe at Cyber Hub' })
      ).json(),
    );
    const sooner = Meetup.parse(
      (
        await propose(asha, withRiya, { startsAt: inHours(5), placeName: 'Select City Walk' })
      ).json(),
    );
    await act(riya, sooner.id, 'respond', { response: 'accept' });
    // Accepted and started an hour ago: still listed (the check-in window is open).
    const now = Meetup.parse(
      (await propose(asha, withTara, { startsAt: inHours(3), placeName: 'Khan Market' })).json(),
    );
    await act(tara, now.id, 'respond', { response: 'accept' });
    // A proposal nobody answered whose time has passed: gone.
    const stale = Meetup.parse(
      (await propose(asha, withNeha, { startsAt: inHours(4), placeName: 'DLF Mall' })).json(),
    );
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`update public.meetups set starts_at = now() - interval '1 hour' where id in (${now.id}, ${stale.id})`.execute(
        tx,
      );
    });
    const upcoming = async (user: string) => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/meetups/upcoming',
        headers: as(user),
      });
      expect(res.statusCode, res.body).toBe(200);
      return MeetupList.parse(res.json()).data.map((x) => x.id);
    };
    expect(await upcoming(asha)).toEqual([now.id, sooner.id, later.id]);
    expect(await upcoming(meera)).toEqual([later.id]);
    expect(await upcoming(outsider)).toEqual([]);
    // A block hides it from both; a closed match too.
    await sql`insert into public.blocks (blocker_id, blocked_id) values (${meera}, ${asha})`.execute(
      db,
    );
    await sql`update public.matches set status = 'closed', closed_at = now(), closed_reason = 'unmatched' where id = ${withRiya}`.execute(
      db,
    );
    expect(await upcoming(asha)).toEqual([now.id]);
    expect(await upcoming(meera)).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/v1/meetups/upcoming' })).statusCode).toBe(401);
  });
});

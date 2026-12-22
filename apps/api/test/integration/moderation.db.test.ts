/**
 * Reports, blocks and unmatching on Postgres through HTTP (T5.8; FR-CHAT-06, 07, FR-ADM-05;
 * docs/05 §8.13): only what a member could have come across can be reported or blocked (else
 * 404), safety reports first, one open report per target, a broker report is a broker signal,
 * blocking closes the match and hides the chat, unblocking keeps it closed, unmatching ends the
 * chat for both and tells the other member only that it ended. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BlockList, MyReportList } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgModerationRepository } from '../../src/modules/moderation/repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('reports, blocks and unmatching (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  const logs: string[] = [];
  /** The `report` log lines tagged for the safety-report alert (infra/terraform/modules/platform/monitoring.tf). */
  const safetyEvents = (reportId: string) =>
    logs
      .map((l) => JSON.parse(l) as { event?: string; reportId?: string })
      .filter((l) => l.event === 'safety.report' && l.reportId === reportId).length;

  async function member(name: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, ${name}, 'need_room', true, 'female')`.execute(tx);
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

  async function message(matchId: string, sender: string, body: string): Promise<string> {
    const r = await sql<{
      id: string;
    }>`insert into public.messages (match_id, sender_id, body, client_id)
      values (${matchId}, ${sender}, ${body}, gen_random_uuid()) returning id`.execute(db);
    return r.rows[0]!.id;
  }

  const as = (user: string, extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${user}.t.t`,
    ...extra,
  });
  const report = (user: string, body: object) =>
    app.inject({
      method: 'POST',
      url: '/v1/reports',
      headers: as(user, { 'idempotency-key': randomUUID() }),
      payload: body,
    });
  const block = (user: string, userId: string) =>
    app.inject({ method: 'POST', url: '/v1/blocks', headers: as(user), payload: { userId } });
  const matchStatus = async (id: string) =>
    (
      await sql<{ status: string; closed_reason: string | null; closed_by: string | null }>`
        select status, closed_reason, closed_by from public.matches where id = ${id}`.execute(db)
    ).rows[0]!;

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      moderationRepo: pgModerationRepository(db),
      logStream: { write: (line: string) => void logs.push(line) },
    });
  });

  afterAll(async () => {
    if (users.length) {
      await sql`delete from public.reports where reporter_id in (${sql.join(users)})`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('alerts when an open report moves up to safety priority, not for a lower reason', async () => {
    const meera = await member('Meera');
    const vikram = await member('Vikram');
    await match(meera, vikram);
    const first = await report(meera, {
      targetType: 'user',
      targetId: vikram,
      reason: 'fake_profile',
    });
    expect(first.statusCode).toBe(201);
    const id = first.json().reportId as string;
    expect(safetyEvents(id)).toBe(0);
    const raised = await report(meera, {
      targetType: 'user',
      targetId: vikram,
      reason: 'threat_safety',
    });
    expect(raised.statusCode).toBe(200);
    expect(raised.json().reportId).toBe(id);
    expect(safetyEvents(id)).toBe(1);
    // Already at safety priority: reporting again does not alert again.
    await report(meera, { targetType: 'user', targetId: vikram, reason: 'harassment' });
    expect(safetyEvents(id)).toBe(1);
  });

  it('reports what the member came across: safety first, once, a broker report is a signal', async () => {
    const asha = await member('Asha');
    const rohan = await member('Rohan');
    const stranger = await member('Stranger');
    const m = await match(asha, rohan);
    const msg = await message(m, rohan, 'Pay the token first');

    const first = await report(asha, {
      targetType: 'user',
      targetId: rohan,
      reason: 'harassment',
      details: 'Rude',
      matchId: m,
    });
    expect(first.statusCode).toBe(201);
    const id = first.json().reportId as string;
    const row = await sql<{
      priority: number;
      target_user_id: string;
      match_id: string;
      details: string;
    }>`
      select priority, target_user_id, match_id, details from public.reports where id = ${id}`.execute(
      db,
    );
    expect(row.rows[0]).toEqual({
      priority: 1,
      target_user_id: rohan,
      match_id: m,
      details: 'Rude',
    });
    // Again while open: the same report, nothing new in the queue.
    const again = await report(asha, { targetType: 'user', targetId: rohan, reason: 'harassment' });
    expect(again.statusCode).toBe(200);
    expect(again.json().reportId).toBe(id);
    // The safety alert fired once, for the new report, not for the repeat.
    expect(safetyEvents(id)).toBe(1);

    // A message the other member sent; a broker report adds a broker signal.
    const onMessage = await report(asha, {
      targetType: 'message',
      targetId: msg,
      reason: 'broker',
      matchId: m,
    });
    expect(onMessage.statusCode).toBe(201);
    const signals = await sql<{ n: number }>`select count(*)::int as n from private.broker_signals
      where user_id = ${rohan} and signal = 'report'`.execute(db);
    expect(signals.rows[0]!.n).toBe(1);
    // The same member reporting more of their messages is still one voice.
    const another = await message(m, rohan, 'Only for bachelors, brokerage extra');
    expect(
      (
        await report(asha, {
          targetType: 'message',
          targetId: another,
          reason: 'broker',
          matchId: m,
        })
      ).statusCode,
    ).toBe(201);
    const still = await sql<{ n: number }>`select count(*)::int as n from private.broker_signals
      where user_id = ${rohan} and signal = 'report'`.execute(db);
    expect(still.rows[0]!.n).toBe(1);

    // Never anyone or anything the member could not have come across, nor themselves.
    for (const body of [
      { targetType: 'user', targetId: stranger, reason: 'spam' },
      { targetType: 'user', targetId: randomUUID(), reason: 'spam' },
      { targetType: 'user', targetId: asha, reason: 'spam' },
      { targetType: 'message', targetId: msg, reason: 'spam', matchId: randomUUID() },
      { targetType: 'listing', targetId: randomUUID(), reason: 'fake_profile' },
    ])
      expect((await report(asha, body)).statusCode).toBe(404);
    expect(
      (await report(stranger, { targetType: 'message', targetId: msg, reason: 'spam' })).statusCode,
    ).toBe(404);
    // The sender cannot report their own message.
    expect(
      (await report(rohan, { targetType: 'message', targetId: msg, reason: 'spam' })).statusCode,
    ).toBe(404);
    // An Idempotency-Key is required.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/reports',
          headers: as(asha),
          payload: { targetType: 'user', targetId: rohan, reason: 'spam' },
        })
      ).statusCode,
    ).toBe(422);

    const mine = MyReportList.parse(
      (await app.inject({ method: 'GET', url: '/v1/me/reports', headers: as(asha) })).json(),
    );
    expect(mine.data.map((r) => [r.reason, r.status, r.outcome])).toEqual([
      ['broker', 'open', null],
      ['broker', 'open', null],
      ['harassment', 'open', null],
    ]);
    // Closed with an action: "we took action", nothing more.
    await sql`update public.reports set status = 'actioned', action = 'suspend', resolved_at = now() where id = ${id}`.execute(
      db,
    );
    const after = MyReportList.parse(
      (await app.inject({ method: 'GET', url: '/v1/me/reports', headers: as(asha) })).json(),
    );
    expect(after.data.find((r) => r.id === id)).toMatchObject({
      status: 'closed',
      outcome: 'action_taken',
    });
    expect(JSON.stringify(after)).not.toContain('suspend');
  });

  it('blocking hides both and closes the match; unblocking keeps it closed', async () => {
    const meera = await member('Meera');
    const karan = await member('Karan');
    const stranger = await member('Stranger');
    const m = await match(meera, karan);
    expect((await block(meera, stranger)).statusCode).toBe(404);
    expect((await block(meera, meera)).statusCode).toBe(404);
    expect((await block(meera, karan)).statusCode).toBe(201);
    expect((await block(meera, karan)).statusCode).toBe(200);
    expect(await matchStatus(m)).toEqual({
      status: 'closed',
      closed_reason: 'blocked',
      closed_by: meera,
    });
    const list = BlockList.parse(
      (await app.inject({ method: 'GET', url: '/v1/me/blocks', headers: as(meera) })).json(),
    );
    expect(list.data.map((b) => [b.userId, b.displayName])).toEqual([[karan, 'Karan']]);
    // Karan cannot unmatch (or see) the blocked match.
    expect(
      (await app.inject({ method: 'POST', url: `/v1/matches/${m}/unmatch`, headers: as(karan) }))
        .statusCode,
    ).toBe(404);

    expect(
      (await app.inject({ method: 'DELETE', url: `/v1/blocks/${karan}`, headers: as(meera) }))
        .statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: 'DELETE', url: `/v1/blocks/${karan}`, headers: as(meera) }))
        .statusCode,
    ).toBe(404);
    expect((await matchStatus(m)).status).toBe('closed');
  });

  it('unmatching ends the chat for both; the other is told only that it ended', async () => {
    const riya = await member('Riya');
    const dev = await member('Dev');
    const outsider = await member('Outsider');
    const m = await match(riya, dev);
    expect(
      (await app.inject({ method: 'POST', url: `/v1/matches/${m}/unmatch`, headers: as(outsider) }))
        .statusCode,
    ).toBe(404);
    const res = await app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/unmatch`,
      headers: as(riya),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'closed' });
    expect(await matchStatus(m)).toEqual({
      status: 'closed',
      closed_reason: 'unmatched',
      closed_by: riya,
    });
    const told = await sql<{
      type: string;
      params: object;
    }>`select type, params from public.notifications
      where user_id = ${dev}`.execute(db);
    expect(told.rows).toEqual([{ type: 'match.ended', params: { matchId: m } }]);
    // Again: still 200, no second notification.
    expect(
      (await app.inject({ method: 'POST', url: `/v1/matches/${m}/unmatch`, headers: as(dev) }))
        .statusCode,
    ).toBe(200);
    const count = await sql<{
      n: number;
    }>`select count(*)::int as n from public.notifications where user_id = ${dev}`.execute(db);
    expect(count.rows[0]!.n).toBe(1);
  });

  it('no oracle for hidden rooms; the server keeps the chat; two at once; a block after an unmatch', async () => {
    const meera = await member('Meera');
    const raj = await member('Raj');
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`update public.profiles set category = 'women_only' where id = ${meera}`.execute(tx);
      await sql`update public.profiles set verified_gender = 'male' where id = ${raj}`.execute(tx);
    });
    const room = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type, furnishing,
          available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr,
          published_at, last_confirmed_at, expires_at)
        values (${room}, ${meera}, 'active', 'Room for women', (select min(id) from ref.areas),
          extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
          '2026-12-15', 3, 2, 18000, 36000, now(), now(), now() + interval '7 days')`.execute(tx);
    });
    // A man cannot learn that a women-only room exists by reporting it: the same 404 as a random id.
    const hidden = await report(raj, {
      targetType: 'listing',
      targetId: room,
      reason: 'fake_profile',
    });
    expect(hidden.statusCode).toBe(404);
    const priya = await member('Priya');
    expect(
      (await report(priya, { targetType: 'listing', targetId: room, reason: 'fake_profile' }))
        .statusCode,
    ).toBe(201);

    // A message report without its chat: the server keeps the chat anyway (the purge waits).
    const asha = await member('Asha');
    const m = await match(asha, raj);
    const msg = await message(m, raj, 'Hi');
    const r = await report(asha, { targetType: 'message', targetId: msg, reason: 'spam' });
    const kept = await sql<{
      match_id: string;
    }>`select match_id from public.reports where id = ${r.json().reportId}`.execute(db);
    expect(kept.rows[0]!.match_id).toBe(m);

    // Two reports at once (different keys): one report, no error.
    const [a, b] = await Promise.all([
      report(asha, { targetType: 'user', targetId: raj, reason: 'harassment' }),
      report(asha, { targetType: 'user', targetId: raj, reason: 'harassment' }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    expect(a.json().reportId).toBe(b.json().reportId);

    // Unmatched, then blocked: kept as long as any blocked chat.
    await app.inject({ method: 'POST', url: `/v1/matches/${m}/unmatch`, headers: as(asha) });
    await block(asha, raj);
    expect((await matchStatus(m)).closed_reason).toBe('blocked');
  });

  it('a deck card counts as come across; a re-report moves up; a closed chat retires its notifications', async () => {
    const tara = await member('Tara');
    const esha = await member('Esha');
    // Esha only on Tara's deck (no match, no swipe by Tara).
    expect((await block(tara, esha)).statusCode).toBe(404);
    await sql`insert into public.deck_cache (user_id, mode, items, params_hash)
      values (${tara}, 'people', ${JSON.stringify([{ targetId: esha, listingId: null, score: 80 }])}::jsonb, 'test')`.execute(
      db,
    );
    const spam = await report(tara, { targetType: 'user', targetId: esha, reason: 'spam' });
    expect(spam.statusCode).toBe(201);
    // The same target again, more serious: the open report moves up the queue.
    const worse = await report(tara, {
      targetType: 'user',
      targetId: esha,
      reason: 'threat_safety',
    });
    expect(worse.json().reportId).toBe(spam.json().reportId);
    const row = await sql<{
      reason: string;
      priority: number;
    }>`select reason, priority from public.reports
      where id = ${spam.json().reportId}`.execute(db);
    expect(row.rows[0]).toEqual({ reason: 'threat_safety', priority: 1 });

    // A chat's notifications go quiet once it closes (they would open a chat that is gone).
    const m = await match(tara, esha);
    await sql`insert into public.notifications (user_id, type, title_key, params)
      values (${tara}, 'meetup.proposed', 'notifications.meetup.proposed', ${JSON.stringify({ matchId: m })}::jsonb),
             (${esha}, 'message.received', 'notifications.message.received', ${JSON.stringify({ matchId: m })}::jsonb)`.execute(
      db,
    );
    expect((await block(tara, esha)).statusCode).toBe(201);
    const unread = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where params ->> 'matchId' = ${m} and read_at is null`.execute(db);
    expect(unread.rows[0]!.n).toBe(0);
  });
});

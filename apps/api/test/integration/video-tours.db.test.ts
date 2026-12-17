/**
 * Live video tours in chat (FR-SAFE-06; docs/05 §8.10) on Postgres through HTTP with the mock video
 * provider: offered only when one of the two is relocating and the chat is open; a start notifies
 * the other member and both get a join link to the same room; a second start joins the same tour;
 * ending it closes the room; strangers see nothing. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VideoTour, VideoTourState } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgVideoTourRepository } from '../../src/modules/video-tours/routes.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('live video tours (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];

  async function member(name: string, category = 'professional'): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9197${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, category, is_identity_verified, verified_gender)
        values (${id}, ${name}, 'need_room', ${category}::public.user_category, true, 'female')`.execute(
        tx,
      );
    });
    return id;
  }
  async function match(x: string, y: string, status = 'chatting'): Promise<string> {
    const [a, b] = x < y ? [x, y] : [y, x];
    const id = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status, closed_at, closed_reason)
      values (${id}, ${a}, ${b}, 'person', 80, '{}'::jsonb, ${status}::public.match_status,
              ${status === 'closed' ? sql`now()` : null},
              ${status === 'closed' ? 'unmatched' : null}::public.match_close_reason)`.execute(db);
    return id;
  }
  const as = (u: string) => ({ authorization: `Bearer ${u}.t.t` });
  const state = async (u: string, m: string) =>
    VideoTourState.parse(
      (
        await app.inject({ method: 'GET', url: `/v1/matches/${m}/video-tour`, headers: as(u) })
      ).json(),
    );
  const start = (u: string, m: string) =>
    app.inject({ method: 'POST', url: `/v1/matches/${m}/video-tours`, headers: as(u) });

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      videoTourRepo: pgVideoTourRepository(db),
    });
  });
  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('only when one of the two is relocating', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    expect(await state(asha, m)).toEqual({ allowed: false, tour: null });
    const res = await start(asha, m);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('video_tour.not_offered');
  });

  it('a tour: started, the other told, both in the same room, then ended', async () => {
    const asha = await member('Asha');
    const ravi = await member('Ravi', 'relocating');
    const m = await match(asha, ravi);
    expect((await state(ravi, m)).allowed).toBe(true);
    const res = await start(ravi, m);
    expect(res.statusCode, res.body).toBe(201);
    const tour = VideoTour.parse(res.json());
    expect(tour.startedBy).toBe(ravi);
    expect(Date.parse(tour.expiresAt) - Date.parse(tour.startedAt)).toBeLessThanOrEqual(
      30 * 60_000 + 1000,
    );
    // Asha is told, and sees the same tour; a start of hers joins it.
    const told = await sql<{ params: { name: string } }>`select params from public.notifications
      where user_id = ${asha} and type = 'message.video_tour'`.execute(db);
    expect(told.rows[0]?.params.name).toBe('Ravi');
    const seen = await state(asha, m);
    expect(seen.tour?.id).toBe(tour.id);
    expect(seen.tour?.joinUrl).toBe(tour.joinUrl);
    expect(VideoTour.parse((await start(asha, m)).json()).id).toBe(tour.id);
    const page = await app.inject({ method: 'GET', url: new URL(tour.joinUrl).pathname });
    expect(page.statusCode).toBe(200);

    const end = await app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/video-tours/end`,
      headers: as(asha),
    });
    expect(end.statusCode).toBe(204);
    expect((await state(ravi, m)).tour).toBeNull();
    expect(
      (await app.inject({ method: 'GET', url: new URL(tour.joinUrl).pathname })).statusCode,
    ).toBe(404);
  });

  it('not in a closed chat; nothing for strangers', async () => {
    const asha = await member('Asha');
    const ravi = await member('Ravi', 'relocating');
    const closed = await match(asha, ravi, 'closed');
    expect((await state(asha, closed)).allowed).toBe(false);
    expect((await start(asha, closed)).json().code).toBe('match.closed');
    const stranger = await member('Kabir', 'relocating');
    const open = await match(asha, await member('Neha', 'relocating'));
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/matches/${open}/video-tour`,
          headers: as(stranger),
        })
      ).statusCode,
    ).toBe(404);
  });

  it('two starts at once make one tour and one notification; a stranger cannot end it', async () => {
    const asha = await member('Asha');
    const ravi = await member('Ravi', 'relocating');
    const m = await match(asha, ravi);
    const [a, b] = await Promise.all([start(asha, m), start(ravi, m)]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(VideoTour.parse(a.json()).id).toBe(VideoTour.parse(b.json()).id);
    const rows = await sql<{ n: number }>`select count(*)::int as n from public.video_tours
      where match_id = ${m}`.execute(db);
    expect(rows.rows[0]!.n).toBe(1);
    const stranger = await member('Kabir');
    await app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/video-tours/end`,
      headers: as(stranger),
    });
    expect((await state(asha, m)).tour).not.toBeNull();
    // Ended and started again at once: still one heads-up for each member.
    const winner = VideoTour.parse(a.json()).startedBy!;
    await app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/video-tours/end`,
      headers: as(ravi),
    });
    expect((await start(winner, m)).statusCode).toBe(201);
    const told = await sql<{ n: number }>`select max(n)::int as n from (
      select count(*) as n from public.notifications
       where type = 'message.video_tour' and params ->> 'matchId' = ${m} group by user_id) x`.execute(
      db,
    );
    expect(told.rows[0]!.n).toBe(1);
  });

  it('a block ends the tour going on, room and all', async () => {
    const asha = await member('Asha');
    const ravi = await member('Ravi', 'relocating');
    const m = await match(asha, ravi);
    const tour = VideoTour.parse((await start(ravi, m)).json());
    await sql`insert into public.blocks (blocker_id, blocked_id) values (${asha}, ${ravi})`.execute(
      db,
    );
    expect(
      (await app.inject({ method: 'GET', url: `/v1/matches/${m}/video-tour`, headers: as(ravi) }))
        .statusCode,
    ).toBe(404);
    const open = await sql<{ n: number }>`select count(*)::int as n from public.video_tours
      where match_id = ${m} and ended_at is null`.execute(db);
    expect(open.rows[0]!.n).toBe(0);
    expect(
      (await app.inject({ method: 'GET', url: new URL(tour.joinUrl).pathname })).statusCode,
    ).toBe(404);
  });
});

/**
 * Anonymous nudges on Postgres through HTTP (v1.2; FR-HOME-03; docs/05 §8.20): a template nudge
 * reaches everyone else living there and never records the sender; 3 a day per member; past
 * members read, strangers nothing. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Nudges } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgNudgesRepository } from '../../src/modules/stays/nudges-repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('nudges (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  const stays: string[] = [];

  async function member(name: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9193${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent) values (${id}, ${name}, 'need_room')`.execute(
        tx,
      );
    });
    return id;
  }

  async function stay(living: string[], left: string[] = []): Promise<string> {
    const id = randomUUID();
    stays.push(id);
    await sql`insert into public.stays (id, status, started_on, activated_at)
      values (${id}, 'active', current_date - 10, now())`.execute(db);
    for (const u of living)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
        values (${id}, ${u}, current_date - 10, now())`.execute(db);
    for (const u of left)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, left_on, confirmed_at)
        values (${id}, ${u}, current_date - 10, current_date - 1, now())`.execute(db);
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const send = (user: string, s: string, template: string) =>
    app.inject({
      method: 'POST',
      url: `/v1/stays/${s}/nudges`,
      headers: as(user),
      payload: { template },
    });
  const list = (user: string, s: string) =>
    app.inject({ method: 'GET', url: `/v1/stays/${s}/nudges`, headers: as(user) });
  const told = async (user: string) =>
    (
      await sql<{ title_key: string }>`select title_key from public.notifications
        where user_id = ${user} and type = 'stay.nudge' order by created_at`.execute(db)
    ).rows.map((r) => r.title_key);

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      nudgesRepo: pgNudgesRepository(db),
    });
  });

  afterAll(async () => {
    if (stays.length)
      await sql`delete from public.stays where id in (${sql.join(stays)})`.execute(db);
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('reaches everyone else, anonymously, 3 a day', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const pooja = await member('Pooja');
    const past = await member('Riya');
    const stranger = await member('Sam');
    const s = await stay([asha, meera, pooja], [past]);

    const res = await send(asha, s, 'dishes_pending');
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toEqual({ leftToday: 2 });
    expect(await told(meera)).toEqual(['notifications.nudge.dishesPending']);
    expect(await told(pooja)).toEqual(['notifications.nudge.dishesPending']);
    expect(await told(asha)).toEqual([]);
    expect(await told(past)).toEqual([]);

    expect((await send(asha, s, 'trash_out')).json()).toEqual({ leftToday: 1 });
    expect((await send(asha, s, 'quiet_hours')).json()).toEqual({ leftToday: 0 });
    const fourth = await send(asha, s, 'bill_due');
    expect(fourth.statusCode).toBe(429);
    expect(fourth.json().code).toBe('nudge.daily_limit');
    // Meera has her own 3.
    expect((await send(meera, s, 'cleaning_turn')).json()).toEqual({ leftToday: 2 });

    const seen = Nudges.parse((await list(pooja, s)).json());
    expect(seen.leftToday).toBe(3);
    expect(seen.data.map((n) => n.template)).toEqual([
      'cleaning_turn',
      'quiet_hours',
      'trash_out',
      'dishes_pending',
    ]);
    expect(JSON.stringify(seen)).not.toContain(asha);
    expect(Nudges.parse((await list(asha, s)).json()).leftToday).toBe(0);

    expect((await list(past, s)).statusCode).toBe(200);
    expect((await list(stranger, s)).statusCode).toBe(404);
    expect((await send(past, s, 'trash_out')).statusCode).toBe(404);
    expect((await send(stranger, s, 'trash_out')).statusCode).toBe(404);
    expect((await send(meera, s, 'you_are_late')).statusCode).toBe(422);
  });

  it('a stay that is not active takes no nudges', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const s = await stay([asha, meera]);
    await sql`update public.stays set status = 'ended', ended_on = current_date where id = ${s}`.execute(
      db,
    );
    const res = await send(asha, s, 'trash_out');
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('move_in.not_active');
  });
});

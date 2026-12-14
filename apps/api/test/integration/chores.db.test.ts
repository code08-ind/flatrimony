/**
 * The chore rota on Postgres through HTTP (v1.2; FR-HOME-01; docs/05 §8.20): add a chore, the
 * assignee marks it done (the turn and the day move on), a skip moves that member to the end, a
 * member moving out leaves every rotation, edits and removal; past members read, strangers nothing.
 * Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chore, Chores } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { dropFromChoresIn, pgChoresRepository } from '../../src/modules/stays/chores-repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('chore rota (Postgres)', () => {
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
  const call = (
    user: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    payload?: object,
  ) =>
    app.inject({ method, url: `/v1${path}`, headers: as(user), ...(payload ? { payload } : {}) });
  const istDay = async (expr: string) =>
    (await sql<{ d: string }>`select (${sql.raw(expr)})::date::text as d`.execute(db)).rows[0]!.d;
  const today = () => istDay("(now() at time zone 'Asia/Kolkata')::date");
  const names = (c: Chore) => c.rotation.map((p) => p.displayName);

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      choresRepo: pgChoresRepository(db),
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

  it('done moves the turn and the day on; a skip moves the member to the end', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const pooja = await member('Pooja');
    const s = await stay([asha, meera, pooja]);
    const day0 = await today();
    const res = await call(asha, 'POST', `/stays/${s}/chores`, {
      title: 'Dishes',
      recurrence: 'daily',
      rotation: [asha, meera, pooja],
      nextDueOn: day0,
    });
    expect(res.statusCode, res.body).toBe(201);
    const c = Chore.parse(res.json());
    expect(c).toMatchObject({ title: 'Dishes', nextDueOn: day0, last: null });
    expect(names(c)).toEqual(['Asha', 'Meera', 'Pooja']);

    const notMine = await call(meera, 'POST', `/chores/${c.id}/complete`, { dueOn: day0 });
    expect(notMine.statusCode).toBe(409);
    expect(notMine.json().code).toBe('chore.not_your_turn');
    const stale = await call(asha, 'POST', `/chores/${c.id}/complete`, {
      dueOn: await istDay(`'${day0}'::date - 1`),
    });
    expect(stale.json().code).toBe('chore.not_due');

    const done = Chore.parse(
      (await call(asha, 'POST', `/chores/${c.id}/complete`, { dueOn: day0 })).json(),
    );
    expect(done.nextDueOn).toBe(await istDay(`'${day0}'::date + 1`));
    expect(names(done)).toEqual(['Meera', 'Pooja', 'Asha']);
    expect(done.last).toMatchObject({ userId: asha, dueOn: day0, skipped: false });
    const told = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${meera} and type = 'stay.chore_turn'`.execute(db);
    expect(told.rows[0]!.n).toBe(1);

    // Meera skips: she goes to the end; Pooja takes the same day.
    const skipped = Chore.parse(
      (await call(meera, 'POST', `/chores/${c.id}/skip`, { dueOn: done.nextDueOn })).json(),
    );
    expect(skipped.nextDueOn).toBe(done.nextDueOn);
    expect(names(skipped)).toEqual(['Pooja', 'Asha', 'Meera']);
    expect(skipped.last).toMatchObject({ userId: meera, skipped: true });

    // Pooja moves out: the turn passes to whoever was after her.
    await db.transaction().execute((tx) => dropFromChoresIn(tx, s, pooja));
    const after = Chores.parse((await call(asha, 'GET', `/stays/${s}/chores`)).json()).data[0]!;
    expect(names(after)).toEqual(['Asha', 'Meera']);
  });

  it('a skip needs someone else; a monthly chore moves a month on', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const s = await stay([asha, meera]);
    const day0 = await today();
    const c = Chore.parse(
      (
        await call(asha, 'POST', `/stays/${s}/chores`, {
          title: 'Pay the maid',
          recurrence: 'monthly',
          rotation: [asha],
          nextDueOn: day0,
        })
      ).json(),
    );
    const alone = await call(asha, 'POST', `/chores/${c.id}/skip`, { dueOn: day0 });
    expect(alone.json().code).toBe('chore.no_one_else');
    const done = Chore.parse(
      (await call(asha, 'POST', `/chores/${c.id}/complete`, { dueOn: day0 })).json(),
    );
    expect(done.nextDueOn).toBe(await istDay(`'${day0}'::date + interval '1 month'`));
  });

  it('edits, stops, and keeps it to the people living there', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const past = await member('Pooja');
    const stranger = await member('Sam');
    const s = await stay([asha, meera], [past]);
    const day0 = await today();
    const chore = {
      title: 'Trash',
      recurrence: 'weekly',
      rotation: [asha, meera],
      nextDueOn: day0,
    };
    const outsider = await call(asha, 'POST', `/stays/${s}/chores`, {
      ...chore,
      rotation: [asha, past],
    });
    expect(outsider.statusCode).toBe(422);
    const far = await call(asha, 'POST', `/stays/${s}/chores`, {
      ...chore,
      nextDueOn: await istDay(`'${day0}'::date + 100`),
    });
    expect(far.json().code).toBe('stay.invalid_date');
    const c = Chore.parse((await call(asha, 'POST', `/stays/${s}/chores`, chore)).json());

    const edited = Chore.parse(
      (
        await call(meera, 'PATCH', `/chores/${c.id}`, { rotation: [meera, asha], title: 'Bins' })
      ).json(),
    );
    expect(edited).toMatchObject({ title: 'Bins', recurrence: 'weekly' });
    expect(names(edited)).toEqual(['Meera', 'Asha']);

    expect((await call(past, 'GET', `/stays/${s}/chores`)).statusCode).toBe(200);
    expect((await call(stranger, 'GET', `/stays/${s}/chores`)).statusCode).toBe(404);
    expect((await call(past, 'POST', `/stays/${s}/chores`, chore)).statusCode).toBe(404);
    expect((await call(stranger, 'DELETE', `/chores/${c.id}`)).statusCode).toBe(404);

    expect((await call(asha, 'DELETE', `/chores/${c.id}`)).statusCode).toBe(204);
    expect(Chores.parse((await call(asha, 'GET', `/stays/${s}/chores`)).json()).data).toEqual([]);
    expect((await call(asha, 'PATCH', `/chores/${c.id}`, { title: 'X' })).statusCode).toBe(404);
  });
});

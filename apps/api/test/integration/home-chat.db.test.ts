/**
 * The home chat on Postgres through HTTP (FR-CHAT-10; docs/05 §8.20): members living in a stay
 * write and read; each sees messages since they joined; past members and strangers get 404;
 * everyone else living there is told once; a retry is one message. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HomeChatPage, HomeMessage } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgHomeChatRepository } from '../../src/modules/stays/home-chat-repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('home chat (Postgres)', () => {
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
  const send = (user: string, s: string, text: string, clientId = randomUUID()) =>
    app.inject({
      method: 'POST',
      url: `/v1/stays/${s}/chat`,
      headers: { ...as(user), 'idempotency-key': randomUUID() },
      payload: { clientId, body: text },
    });
  const read = (user: string, s: string) =>
    app.inject({ method: 'GET', url: `/v1/stays/${s}/chat`, headers: as(user) });
  const unread = async (user: string) =>
    (
      await sql<{ n: number }>`select count(*)::int as n from public.notifications
        where user_id = ${user} and type = 'stay.message' and read_at is null`.execute(db)
    ).rows[0]!.n;

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      homeChatRepo: pgHomeChatRepository(db),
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

  it('flatmates talk; each is told once; a retry is one message', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const pooja = await member('Pooja');
    const past = await member('Riya');
    const stranger = await member('Sam');
    const s = await stay([asha, meera, pooja], [past]);

    const clientId = randomUUID();
    const first = await send(asha, s, 'Dinner at 9?', clientId);
    expect(first.statusCode, first.body).toBe(201);
    const msg = HomeMessage.parse(first.json());
    expect(msg).toMatchObject({
      senderId: asha,
      senderName: 'Asha',
      body: 'Dinner at 9?',
      clientId,
    });
    expect(await unread(meera)).toBe(1);
    expect(await unread(pooja)).toBe(1);
    expect(await unread(asha)).toBe(0);
    expect(await unread(past)).toBe(0);

    // A retry is the same message; the same id with other text is refused.
    const again = await send(asha, s, 'Dinner at 9?', clientId);
    expect(again.statusCode).toBe(200);
    expect(HomeMessage.parse(again.json()).id).toBe(msg.id);
    expect((await send(asha, s, 'Lunch?', clientId)).statusCode).toBe(409);

    // A second message adds no second unread notice.
    await send(asha, s, 'I will cook');
    expect(await unread(meera)).toBe(1);

    // Meera reads: newest first, the sender named, her copy without Asha's client id; read.
    const page = HomeChatPage.parse((await read(meera, s)).json());
    expect(page.data.map((m) => m.body)).toEqual(['I will cook', 'Dinner at 9?']);
    expect(page.data.every((m) => m.clientId === null)).toBe(true);
    expect(await unread(meera)).toBe(0);

    // Past members and strangers: nothing, as if there were no stay.
    for (const who of [past, stranger]) {
      expect((await read(who, s)).statusCode).toBe(404);
      expect((await send(who, s, 'hi')).statusCode).toBe(404);
    }
    // Text with nothing visible is refused.
    expect((await send(meera, s, '\u200b\u200b')).statusCode).toBe(422);
  });

  it('a flatmate who joins later sees messages from then on; an ended stay is read-only', async () => {
    const a = await member('Ira');
    const b = await member('Jaya');
    const s = await stay([a, b]);
    await send(a, s, 'Before Kiran moved in');
    const kiran = await member('Kiran');
    await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
      values (${s}, ${kiran}, current_date, now() + interval '1 second')`.execute(db);
    await new Promise((r) => setTimeout(r, 1100));
    await send(a, s, 'Welcome Kiran');
    const seen = HomeChatPage.parse((await read(kiran, s)).json()).data.map((m) => m.body);
    expect(seen).toEqual(['Welcome Kiran']);

    await sql`update public.stays set status = 'ended', ended_on = current_date where id = ${s}`.execute(
      db,
    );
    const closed = await send(a, s, 'Bye');
    expect(closed.statusCode).toBe(409);
  });
});

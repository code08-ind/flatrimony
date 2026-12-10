/**
 * Matches and messages on Postgres through HTTP (T5.2; FR-CHAT-01..05; docs/05 §8.9–8.10):
 * sending (idempotent by client id), both members verified, outsiders and blocks, closed chats,
 * masking contact details in the first 5 messages, scam warnings for the recipient with a broker
 * signal, delivered and read receipts, the Rishtas list and its order, the new-conversation cap for
 * new accounts, one unread notification per chat, the Rishta report from each side, and paging.
 * Members and matches are inserted with triggers off for that transaction. Skipped without
 * DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HouseRules, MatchDetail, MatchPage, Message, MessagePage } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgChatRepository } from '../../src/modules/chat/repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('matches and messages (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];

  async function member(
    name: string,
    o: { verified?: boolean; newAccount?: boolean; suspended?: boolean } = {},
  ): Promise<string> {
    const id = randomUUID();
    users.push(id);
    const phone = `9193${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
    const verified = o.verified ?? true;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated', ${phone})`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender, created_at, suspended_until)
        values (${id}, ${name}, 'need_room', ${verified}, ${verified ? 'female' : null}::public.verified_gender,
                ${o.newAccount ? sql`now()` : sql`now() - interval '30 days'`},
                ${o.suspended ? sql`now() + interval '1 day'` : null})`.execute(tx);
    });
    return id;
  }

  /** A match between two members (canonical order), with a Rishta report seen from `youId`. */
  async function match(x: string, y: string, youId = x, status = 'matched'): Promise<string> {
    const [a, b] = x < y ? [x, y] : [y, x];
    const id = randomUUID();
    const breakdown = {
      score: 82,
      agreements: [{ attribute: 'bedtime', similarity: 1 }],
      biggestGap: { attribute: 'cleaning', similarity: 0.3, you: 'daily', them: 'weekly' },
      perAttribute: { bedtime: 1, cleaning: 0.3 },
      youId,
    };
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status, closed_at, closed_reason, closed_by)
      values (${id}, ${a}, ${b}, 'person', 82, ${JSON.stringify(breakdown)}::jsonb, ${status}::public.match_status,
              ${status === 'closed' ? sql`now()` : null}, ${status === 'closed' ? 'unmatched' : null}::public.match_close_reason,
              ${status === 'closed' ? a : null})`.execute(db);
    return id;
  }

  const headers = (user: string, extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${user}.t.t`,
    ...extra,
  });
  const send = (user: string, matchId: string, body: string, clientId = randomUUID()) =>
    app.inject({
      method: 'POST',
      url: `/v1/matches/${matchId}/messages`,
      headers: headers(user, { 'idempotency-key': randomUUID() }),
      payload: { clientId, kind: 'text', body },
    });
  const list = async (user: string, matchId: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/matches/${matchId}/messages`,
      headers: headers(user),
    });
    expect(res.statusCode, res.body).toBe(200);
    return MessagePage.parse(res.json());
  };

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      chatRepo: pgChatRepository(db),
    });
  });

  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('two verified members chat; a retried send is one message; the match is "chatting"', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    const clientId = randomUUID();
    const first = await send(asha, m, 'Hi Meera! Is the room still free?', clientId);
    expect(first.statusCode, first.body).toBe(201);
    const msg = Message.parse(first.json());
    expect(msg).toMatchObject({
      senderId: asha,
      body: 'Hi Meera! Is the room still free?',
      warning: false,
      masked: false,
    });
    const again = await send(asha, m, 'Hi Meera! Is the room still free?', clientId);
    expect(again.statusCode).toBe(200);
    expect(Message.parse(again.json()).id).toBe(msg.id);
    expect(msg.clientId).toBe(clientId);
    const seen = await list(meera, m);
    expect(seen.data).toHaveLength(1);
    // Only the sender learns the client id (it settles their app's pending copy).
    expect(seen.data[0]!.clientId).toBeNull();
    const status = await sql<{
      status: string;
    }>`select status from public.matches where id = ${m}`.execute(db);
    expect(status.rows[0]!.status).toBe('chatting');
  });

  it('chat opens only when both are verified (FR-CHAT-01)', async () => {
    const verified = await member('Riya');
    const pending = await member('Kavya', { verified: false });
    const m = await match(verified, pending);
    const mine = await send(verified, m, 'Hello');
    expect(mine.statusCode).toBe(403);
    expect(mine.json().code).toBe('verification.other_party_pending');
    const theirs = await send(pending, m, 'Hello');
    expect(theirs.statusCode).toBe(403);
    expect(theirs.json().code).toBe('verification.required');
    const detail = await app.inject({
      method: 'GET',
      url: `/v1/matches/${m}`,
      headers: headers(verified),
    });
    expect(MatchDetail.parse(detail.json()).chatBlocker).toBe('verification.other_party_pending');
  });

  it('outsiders, blocks and unknown matches are 404; a suspended member cannot send', async () => {
    const a = await member('Isha');
    const b = await member('Neha');
    const outsider = await member('Dev');
    const m = await match(a, b);
    for (const res of [
      await send(outsider, m, 'hi'),
      await app.inject({
        method: 'GET',
        url: `/v1/matches/${m}/messages`,
        headers: headers(outsider),
      }),
      await app.inject({ method: 'GET', url: `/v1/matches/${m}`, headers: headers(outsider) }),
      await send(a, randomUUID(), 'hi'),
    ])
      expect(res.statusCode).toBe(404);
    await sql`insert into public.blocks (blocker_id, blocked_id) values (${b}, ${a})`.execute(db);
    expect((await send(a, m, 'hi')).statusCode).toBe(404);
    const suspended = await member('Tara', { suspended: true });
    const other = await member('Uma');
    const m2 = await match(suspended, other);
    expect((await send(suspended, m2, 'hi')).json().code).toBe('account.suspended');
  });

  it('a closed match: no new messages, and its chat is gone for both (FR-CHAT-07)', async () => {
    const a = await member('Pooja');
    const b = await member('Sana');
    const m = await match(a, b, a, 'closed');
    const res = await send(a, m, 'hi');
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('match.closed');
    expect(
      (await app.inject({ method: 'GET', url: `/v1/matches/${m}/messages`, headers: headers(b) }))
        .statusCode,
    ).toBe(404);
  });

  it('contact details are masked until both have written 5 messages (FR-CHAT-03, 05)', async () => {
    const a = await member('Anu');
    const b = await member('Bina');
    const m = await match(a, b);
    const masked = Message.parse(
      (await send(a, m, 'Call me on 98765 43210 or mail anu@example.com')).json(),
    );
    expect(masked.body).toBe('Call me on ••• or mail •••');
    expect(masked.masked).toBe(true);
    const seen = (await list(b, m)).data[0]!;
    expect(seen).toMatchObject({ body: 'Call me on ••• or mail •••', masked: false });
    // One member writing alone does not end it: still masked after Anu's own 5.
    for (let i = 0; i < 4; i += 1) await send(a, m, `message ${i}`);
    expect(Message.parse((await send(a, m, 'call 98765 43210')).json()).masked).toBe(true);
    // Both have written 5 (Anu 6 by now, Bina 5): later messages are left as written.
    for (let i = 0; i < 5; i += 1) await send(b, m, `reply ${i}`);
    const later = Message.parse((await send(a, m, 'Call me on 98765 43210')).json());
    expect(later).toMatchObject({ body: 'Call me on 98765 43210', masked: false });
  });

  it('a number split over two messages never shows whole', async () => {
    const a = await member('Kusum');
    const b = await member('Lalit');
    const m = await match(a, b);
    await send(a, m, 'my number is 98765');
    const second = Message.parse((await send(a, m, '43210')).json());
    expect(second).toMatchObject({ body: '•••', masked: true });
  });

  it('scam words warn the recipient only and record a broker signal without the text', async () => {
    const a = await member('Ravi');
    const b = await member('Sonal');
    const m = await match(a, b);
    for (let i = 0; i < 5; i += 1) await send(i % 2 ? a : b, m, `hello ${i}`);
    const sent = Message.parse(
      (await send(a, m, 'Please pay the advance token to block the room')).json(),
    );
    expect(sent.warning).toBe(false);
    const received = (await list(b, m)).data.find((x) => x.id === sent.id)!;
    expect(received.warning).toBe(true);
    const signals = await sql<{
      signal: string;
      details: { messageId: string; reasons: string[] };
    }>`
      select signal, details from private.broker_signals where user_id = ${a}`.execute(db);
    expect(signals.rows).toHaveLength(1);
    expect(signals.rows[0]).toMatchObject({
      signal: 'keyword',
      details: { messageId: sent.id, reasons: ['scam_phrase'] },
    });
    expect(JSON.stringify(signals.rows[0]!.details)).not.toContain('advance');
  });

  it('receipts: fetched means delivered, then read up to a message; unread counts follow', async () => {
    const a = await member('Lata');
    const b = await member('Mira');
    const m = await match(a, b);
    const one = Message.parse((await send(a, m, 'one')).json());
    const two = Message.parse((await send(a, m, 'two')).json());
    const before = MatchPage.parse(
      (await app.inject({ method: 'GET', url: '/v1/matches', headers: headers(b) })).json(),
    );
    expect(before.data.find((x) => x.id === m)?.unreadCount).toBe(2);
    const fetched = await list(b, m);
    expect(fetched.data.every((x) => x.deliveredAt !== null && x.readAt === null)).toBe(true);
    const read = await app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/read`,
      headers: headers(b),
      payload: { upToMessageId: one.id },
    });
    expect(read.json()).toEqual({ read: 1 });
    const after = (await list(a, m)).data;
    expect(after.find((x) => x.id === one.id)?.readAt).not.toBeNull();
    expect(after.find((x) => x.id === two.id)?.readAt).toBeNull();
    // Reading one's own messages, or a message of another chat, changes nothing.
    const own = await app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/read`,
      headers: headers(a),
      payload: { upToMessageId: two.id },
    });
    expect(own.json()).toEqual({ read: 0 });
    const elsewhere = await app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/read`,
      headers: headers(b),
      payload: { upToMessageId: randomUUID() },
    });
    expect(elsewhere.statusCode).toBe(404);
  });

  it('the Rishtas list: newest chat first, with the preview; closed matches apart', async () => {
    const me = await member('Gita');
    const x = await member('Hema');
    const y = await member('Ira');
    const z = await member('Jaya');
    const quiet = await match(me, x);
    const older = await match(me, y);
    const newer = await match(me, z);
    const closed = await match(me, await member('Kiran'), me, 'closed');
    await send(y, older, 'first');
    await send(z, newer, 'second');
    const page = MatchPage.parse(
      (await app.inject({ method: 'GET', url: '/v1/matches', headers: headers(me) })).json(),
    );
    expect(page.data.map((m) => m.id)).toEqual([newer, older, quiet]);
    expect(page.data[0]!.lastMessage!.warning).toBe(false);
    expect(page.data[0]).toMatchObject({
      other: { id: z, displayName: 'Jaya' },
      lastMessage: { body: 'second' },
      unreadCount: 1,
      chatBlocker: null,
    });
    const closedPage = MatchPage.parse(
      (
        await app.inject({ method: 'GET', url: '/v1/matches?status=closed', headers: headers(me) })
      ).json(),
    );
    expect(closedPage.data.map((m) => m.id)).toEqual([closed]);
    expect(closedPage.data[0]).toMatchObject({ lastMessage: null, chatBlocker: 'match.closed' });
    // Paging: one at a time, the same order.
    const first = MatchPage.parse(
      (
        await app.inject({ method: 'GET', url: '/v1/matches?limit=1', headers: headers(me) })
      ).json(),
    );
    const second = MatchPage.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/matches?limit=1&cursor=${first.page.nextCursor}`,
          headers: headers(me),
        })
      ).json(),
    );
    expect([first.data[0]!.id, second.data[0]!.id]).toEqual([newer, older]);
  });

  it('new accounts start at most N new chats a day; replies are never capped (FR-CHAT-04)', async () => {
    await sql`update ref.app_config set value = '2' where key = 'new_account_daily_conversations'`.execute(
      db,
    );
    try {
      const fresh = await member('Nisha', { newAccount: true });
      const others = await Promise.all(['O1', 'Ptwo', 'Qthree', 'Rfour'].map((n) => member(n)));
      const ms = await Promise.all(others.map((o) => match(fresh, o)));
      expect((await send(fresh, ms[0]!, 'hi')).statusCode).toBe(201);
      expect((await send(fresh, ms[1]!, 'hi')).statusCode).toBe(201);
      const third = await send(fresh, ms[2]!, 'hi');
      expect(third.statusCode).toBe(429);
      expect(third.json().code).toBe('message.new_conversation_limit');
      // Writing again in a chat already started, or answering one the other started, is fine.
      expect((await send(fresh, ms[0]!, 'again')).statusCode).toBe(201);
      await send(others[3]!, ms[3]!, 'hello Nisha');
      expect((await send(fresh, ms[3]!, 'hello!')).statusCode).toBe(201);
    } finally {
      await sql`update ref.app_config set value = '10' where key = 'new_account_daily_conversations'`.execute(
        db,
      );
    }
  });

  it('messages others start do not count as replies: a new account stays capped', async () => {
    await sql`update ref.app_config set value = '1' where key = 'new_account_daily_conversations'`.execute(
      db,
    );
    try {
      const fresh = await member('Pari', { newAccount: true });
      const strangers = await Promise.all(['Sa', 'Ta', 'Va', 'Wa'].map((n) => member(n)));
      const ms = await Promise.all(strangers.map((o) => match(fresh, o)));
      // Two others write first: answering them is fine, but they are not replies to her.
      await send(strangers[0]!, ms[0]!, 'hi Pari');
      await send(strangers[1]!, ms[1]!, 'hi Pari');
      expect((await send(fresh, ms[2]!, 'hello')).statusCode).toBe(201);
      expect((await send(fresh, ms[3]!, 'hello')).json().code).toBe(
        'message.new_conversation_limit',
      );
    } finally {
      await sql`update ref.app_config set value = '10' where key = 'new_account_daily_conversations'`.execute(
        db,
      );
    }
  });

  it('a client id is one message: other text, or the other member, under it is refused', async () => {
    const a = await member('Rekha');
    const b = await member('Sudha');
    const m = await match(a, b);
    const clientId = randomUUID();
    expect((await send(a, m, 'hello', clientId)).statusCode).toBe(201);
    const other = await send(a, m, 'something else', clientId);
    expect(other.statusCode).toBe(409);
    expect(other.json().code).toBe('idempotency.key_reused');
    expect((await send(b, m, 'hello', clientId)).json().code).toBe('idempotency.key_reused');
    // The same text again (masked or not) is the same message.
    const masked = randomUUID();
    const first = Message.parse((await send(a, m, 'call 98765 43210', masked)).json());
    const again = await send(a, m, 'call 98765 43210', masked);
    expect(again.statusCode).toBe(200);
    expect(Message.parse(again.json()).id).toBe(first.id);
  });

  it('one unread "new message" notification per chat', async () => {
    const a = await member('Sita');
    const b = await member('Tina');
    const m = await match(a, b);
    await send(a, m, 'one');
    await send(a, m, 'two');
    const rows = await sql<{ n: string }>`select count(*) as n from public.notifications
      where user_id = ${b} and type = 'message.received' and params ->> 'matchId' = ${m}`.execute(
      db,
    );
    expect(Number(rows.rows[0]!.n)).toBe(1);
  });

  it('refuses a message with nothing visible in it', async () => {
    const a = await member('Uma');
    const b = await member('Vani');
    const m = await match(a, b);
    for (const body of [
      '   ',
      `${String.fromCharCode(8203)}${String.fromCharCode(160)}`,
      String.fromCharCode(0x3164),
      String.fromCharCode(0x2800),
      String.fromCharCode(0x00ad),
      String.fromCharCode(0x0301),
      `hi ${String.fromCharCode(0x202e)}olleh`,
    ])
      expect((await send(a, m, body)).statusCode).toBe(422);
  });

  it("the Rishta report reads 'you' from each member's side", async () => {
    const a = await member('Wamiqa');
    const b = await member('Xena');
    const m = await match(a, b, a);
    const fromA = MatchDetail.parse(
      (await app.inject({ method: 'GET', url: `/v1/matches/${m}`, headers: headers(a) })).json(),
    );
    const fromB = MatchDetail.parse(
      (await app.inject({ method: 'GET', url: `/v1/matches/${m}`, headers: headers(b) })).json(),
    );
    expect(fromA.rishta.biggestGap).toMatchObject({
      you: fromB.rishta.biggestGap!.them,
      them: fromB.rishta.biggestGap!.you,
    });
    expect(fromA.rishta.biggestGap!.you).not.toBe(fromA.rishta.biggestGap!.them);
  });

  it("the Rishta report speaks the caller's language", async () => {
    const a = await member('Hiral');
    const b = await member('Indu');
    const m = await match(a, b, a);
    const hi = MatchDetail.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/matches/${m}`,
          headers: headers(a, { 'accept-language': 'en;q=0.5, hi;q=0.9' }),
        })
      ).json(),
    );
    expect(hi.rishta.agreements[0]!.label).toBe('सोने का समय मिलता-जुलता');
    expect(hi.rishta.biggestGap).toMatchObject({ label: 'सफ़ाई', you: 'रोज़' });
  });

  it('the house-rules quiz: theirs shows only once I have answered; chat rules apply (FR-CHAT-09)', async () => {
    const a = await member('Meher');
    const b = await member('Tara');
    const outsider = await member('Ira');
    const m = await match(a, b);
    const rules = (user: string, method: 'GET' | 'PUT' = 'GET', payload?: object) =>
      app.inject({
        method,
        url: `/v1/matches/${m}/house-rules`,
        headers: headers(user),
        ...(payload ? { payload } : {}),
      });
    const aAnswers = {
      guests: 'with_notice',
      cleaning: 'rota',
      bills: 'equal',
      quiet: 'after_10pm',
      groceries: 'separate',
    };
    const bAnswers = { ...aAnswers, guests: 'any_time', groceries: 'shared' };

    expect(HouseRules.parse((await rules(a)).json())).toEqual({
      mine: null,
      theirsAnswered: false,
      theirs: null,
    });
    expect(HouseRules.parse((await rules(b, 'PUT', bAnswers)).json())).toEqual({
      mine: bAnswers,
      theirsAnswered: false,
      theirs: null,
    });
    // Tara answered: Meher is told so, but sees nothing of it until she answers herself.
    expect((await rules(a)).json()).toEqual({ mine: null, theirsAnswered: true, theirs: null });
    expect((await rules(a, 'PUT', aAnswers)).json()).toEqual({
      mine: aAnswers,
      theirsAnswered: true,
      theirs: bAnswers,
    });
    // Answers can change; only known options, all five questions.
    expect((await rules(a, 'PUT', { ...aAnswers, bills: 'by_use' })).json().mine.bills).toBe(
      'by_use',
    );
    expect((await rules(a, 'PUT', { ...aAnswers, bills: 'whatever' })).statusCode).toBe(422);
    expect((await rules(a, 'PUT', { guests: 'any_time' })).statusCode).toBe(422);
    expect((await rules(a, 'PUT', { ...aAnswers, extra: 'x' })).statusCode).toBe(422);
    // Not a member: 404, for reading and for answering.
    expect((await rules(outsider)).statusCode).toBe(404);
    expect((await rules(outsider, 'PUT', aAnswers)).statusCode).toBe(404);

    // Both must be verified to answer (it is part of the chat).
    const pending = await member('Noor', { verified: false });
    const unverifiedMatch = await match(a, pending);
    const res = await app.inject({
      method: 'PUT',
      url: `/v1/matches/${unverifiedMatch}/house-rules`,
      headers: headers(a),
      payload: aAnswers,
    });
    expect(res.json().code).toBe('verification.other_party_pending');
    // A closed match's quiz is gone, like its chat.
    const closed = await match(b, outsider, b, 'closed');
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/matches/${closed}/house-rules`,
          headers: headers(b),
        })
      ).statusCode,
    ).toBe(404);
  });

  it('messages page newest first with a cursor', async () => {
    const a = await member('Yami');
    const b = await member('Zoya');
    const m = await match(a, b);
    for (let i = 1; i <= 5; i += 1) await send(i % 2 ? a : b, m, `m${i}`);
    const p1 = MessagePage.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/matches/${m}/messages?limit=2`,
          headers: headers(a),
        })
      ).json(),
    );
    const p2 = MessagePage.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/matches/${m}/messages?limit=2&cursor=${p1.page.nextCursor}`,
          headers: headers(a),
        })
      ).json(),
    );
    const p3 = MessagePage.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/matches/${m}/messages?limit=2&cursor=${p2.page.nextCursor}`,
          headers: headers(a),
        })
      ).json(),
    );
    expect([...p1.data, ...p2.data, ...p3.data].map((x) => x.body)).toEqual([
      'm5',
      'm4',
      'm3',
      'm2',
      'm1',
    ]);
    expect(p3.page.hasMore).toBe(false);
  });
});

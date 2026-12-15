/**
 * Bills and UPI IDs on Postgres through HTTP (v1.2; FR-HOME-02; docs/05 §8.20): equal and custom
 * splits, the payer's share settled at once, a UPI link to the payer's (encrypted) UPI ID for the
 * debtor only, settling by the debtor or the payer, balances; past members read, strangers nothing.
 * Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Bill, Bills } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgBillsRepository } from '../../src/modules/stays/bills-repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('bills and UPI IDs (Postgres)', () => {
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
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    payload?: object,
  ) =>
    app.inject({ method, url: `/v1${path}`, headers: as(user), ...(payload ? { payload } : {}) });
  const shareOf = (b: Bill, user: string) => b.shares.find((s) => s.userId === user)!;

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      billsRepo: (deps) => pgBillsRepository(db, deps),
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

  it("splits equally, links to the payer's UPI ID, and settles", async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const pooja = await member('Pooja');
    const s = await stay([asha, meera, pooja]);

    const res = await call(asha, 'POST', `/stays/${s}/bills`, {
      title: 'Wi-Fi December',
      amountPaise: 100_000,
      paidBy: asha,
      split: 'equal',
    });
    expect(res.statusCode, res.body).toBe(201);
    const bill = Bill.parse(res.json());
    // ₹1,000 among three: the payer takes the odd paisa, and her share is settled.
    expect(shareOf(bill, asha)).toMatchObject({ amountPaise: 33_334, status: 'settled' });
    expect(shareOf(bill, meera)).toMatchObject({ amountPaise: 33_333, status: 'pending' });
    expect(bill).toMatchObject({ payerHasUpi: false, settled: false, dueOn: null });

    // No UPI ID yet: the debtor is told to ask.
    const meeraShare = shareOf(bill, meera).id;
    const none = await call(meera, 'GET', `/bill-shares/${meeraShare}/upi-link`);
    expect(none.json().code).toBe('bill.no_upi');

    expect((await call(asha, 'PUT', '/me/payment-handle', { upiVpa: 'bad id' })).statusCode).toBe(
      422,
    );
    const saved = await call(asha, 'PUT', '/me/payment-handle', { upiVpa: ' asha.k@okaxis ' });
    expect(saved.json()).toEqual({ upiVpa: 'asha.k@okaxis' });
    const stored = await sql<{ enc: Buffer }>`select upi_vpa_enc as enc from public.payment_handles
      where user_id = ${asha}`.execute(db);
    expect(stored.rows[0]!.enc.toString('utf8')).not.toContain('okaxis');
    expect((await call(asha, 'GET', '/me/payment-handle')).json()).toEqual({
      upiVpa: 'asha.k@okaxis',
    });

    const link = await call(meera, 'GET', `/bill-shares/${meeraShare}/upi-link`);
    expect(link.statusCode, link.body).toBe(200);
    expect(link.json().upiUri).toBe(
      'upi://pay?pa=asha.k%40okaxis&pn=Asha&am=333.33&cu=INR&tn=Wi-Fi%20December',
    );
    // Only the debtor gets a link for their share.
    expect((await call(pooja, 'GET', `/bill-shares/${meeraShare}/upi-link`)).statusCode).toBe(404);
    expect((await call(asha, 'GET', `/bill-shares/${meeraShare}/upi-link`)).statusCode).toBe(404);

    let list = Bills.parse((await call(meera, 'GET', `/stays/${s}/bills`)).json());
    expect(list).toMatchObject({ youOwePaise: 33_333, owedToYouPaise: 0 });
    expect(Bills.parse((await call(asha, 'GET', `/stays/${s}/bills`)).json()).owedToYouPaise).toBe(
      66_666,
    );

    // Meera says she paid; the payer marks Pooja's as received; a third member cannot settle.
    expect((await call(pooja, 'POST', `/bill-shares/${meeraShare}/settle`)).statusCode).toBe(404);
    const paid = Bill.parse(
      (await call(meera, 'POST', `/bill-shares/${meeraShare}/settle`)).json(),
    );
    expect(shareOf(paid, meera).status).toBe('settled');
    const done = Bill.parse(
      (await call(asha, 'POST', `/bill-shares/${shareOf(bill, pooja).id}/settle`)).json(),
    );
    expect(done.settled).toBe(true);
    list = Bills.parse((await call(meera, 'GET', `/stays/${s}/bills`)).json());
    expect(list.youOwePaise).toBe(0);
    const settledLink = await call(meera, 'GET', `/bill-shares/${meeraShare}/upi-link`);
    expect(settledLink.json().code).toBe('bill.settled');

    const told = await sql<{ type: string; n: number }>`select type, count(*)::int as n
      from public.notifications where user_id in (${asha}, ${meera}, ${pooja})
        and type like 'stay.bill_%' group by type order by type`.execute(db);
    expect(told.rows).toEqual([
      { type: 'stay.bill_added', n: 2 },
      { type: 'stay.bill_settled', n: 2 },
    ]);

    expect((await call(asha, 'DELETE', '/me/payment-handle')).statusCode).toBe(204);
    expect((await call(asha, 'GET', '/me/payment-handle')).json()).toEqual({ upiVpa: null });
  });

  it('a custom split adds up, for members living there; access', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const past = await member('Pooja');
    const stranger = await member('Sam');
    const s = await stay([asha, meera], [past]);
    const base = { title: 'Gas', amountPaise: 90_000, paidBy: meera, dueOn: '2026-12-20' };
    const wrongSum = await call(asha, 'POST', `/stays/${s}/bills`, {
      ...base,
      split: [{ userId: asha, amountPaise: 1 }],
    });
    expect(wrongSum.statusCode).toBe(422);
    const outsider = await call(asha, 'POST', `/stays/${s}/bills`, {
      ...base,
      split: [
        { userId: asha, amountPaise: 45_000 },
        { userId: past, amountPaise: 45_000 },
      ],
    });
    expect(outsider.statusCode).toBe(422);
    expect(outsider.json().errors[0].path).toBe('body.split.1.userId');
    const payerGone = await call(asha, 'POST', `/stays/${s}/bills`, {
      ...base,
      paidBy: past,
      split: 'equal',
    });
    expect(payerGone.json().errors[0].path).toBe('body.paidBy');

    const res = await call(asha, 'POST', `/stays/${s}/bills`, {
      ...base,
      split: [
        { userId: asha, amountPaise: 60_000 },
        { userId: meera, amountPaise: 30_000 },
      ],
    });
    const bill = Bill.parse(res.json());
    expect(bill).toMatchObject({ dueOn: '2026-12-20', paidBy: { userId: meera } });
    expect(shareOf(bill, asha)).toMatchObject({ amountPaise: 60_000, status: 'pending' });

    expect((await call(past, 'GET', `/stays/${s}/bills`)).statusCode).toBe(200);
    expect((await call(stranger, 'GET', `/stays/${s}/bills`)).statusCode).toBe(404);
    expect(
      (await call(past, 'POST', `/stays/${s}/bills`, { ...base, split: 'equal' })).statusCode,
    ).toBe(404);
    expect(
      (await call(stranger, 'POST', `/bill-shares/${shareOf(bill, asha).id}/settle`)).statusCode,
    ).toBe(404);
  });
});

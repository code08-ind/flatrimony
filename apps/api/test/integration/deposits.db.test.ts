/**
 * Deposit shares on Postgres through HTTP (v1.1; FR-MOVE-03; docs/05 §8.17): a member living in an
 * active stay records every share; each member acknowledges their own; recording again clears
 * acknowledgements; contact details in "paid to" are hidden; past members read; strangers nothing.
 * Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DepositShares } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgDepositsRepository } from '../../src/modules/stays/deposits-repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('deposit shares (Postgres)', () => {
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
  const get = (user: string, s: string) =>
    app.inject({ method: 'GET', url: `/v1/stays/${s}/deposit-shares`, headers: as(user) });
  const put = (user: string, s: string, shares: object[]) =>
    app.inject({
      method: 'PUT',
      url: `/v1/stays/${s}/deposit-shares`,
      headers: as(user),
      payload: { shares },
    });
  const ack = (user: string, s: string) =>
    app.inject({
      method: 'POST',
      url: `/v1/stays/${s}/deposit-shares/acknowledge`,
      headers: as(user),
    });

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      depositsRepo: pgDepositsRepository(db),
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

  it('records every share, each member acknowledges their own, recording again clears them', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const past = await member('Pooja');
    const stranger = await member('Sam');
    const s = await stay([asha, meera], [past]);
    expect(DepositShares.parse((await get(asha, s)).json())).toEqual({
      data: [],
      allAcknowledged: false,
    });

    const res = await put(asha, s, [
      { userId: asha, amountInr: 25000, paidTo: 'The owner, Mr Sharma' },
      { userId: meera, amountInr: 25000, paidTo: 'Call 9876543210 for the owner' },
    ]);
    expect(res.statusCode, res.body).toBe(200);
    const recorded = DepositShares.parse(res.json());
    expect(recorded.data.map((d) => [d.displayName, d.amountInr, d.acknowledged])).toEqual([
      ['Asha', 25000, true],
      ['Meera', 25000, false],
    ]);
    expect(recorded.data[1]!.paidTo).not.toContain('9876543210');
    expect(recorded.allAcknowledged).toBe(false);
    const told = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${meera} and type = 'stay.deposit_recorded'`.execute(db);
    expect(told.rows[0]!.n).toBe(1);

    const both = DepositShares.parse((await ack(meera, s)).json());
    expect(both.allAcknowledged).toBe(true);

    // Meera corrects it: Asha must acknowledge again.
    const again = DepositShares.parse(
      (
        await put(meera, s, [
          { userId: asha, amountInr: 20000, paidTo: 'The owner' },
          { userId: meera, amountInr: 30000, paidTo: 'The owner' },
        ])
      ).json(),
    );
    expect(again.data.map((d) => d.acknowledged)).toEqual([false, true]);

    // Recording the same shares again wipes nobody's acknowledgement and tells nobody.
    await ack(asha, s);
    const same = [
      { userId: asha, amountInr: 20000, paidTo: 'The owner' },
      { userId: meera, amountInr: 30000, paidTo: 'The owner' },
    ];
    const before = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${asha} and type = 'stay.deposit_recorded'`.execute(db);
    expect(DepositShares.parse((await put(meera, s, same)).json()).allAcknowledged).toBe(true);
    const after = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${asha} and type = 'stay.deposit_recorded'`.execute(db);
    expect(after.rows).toEqual(before.rows);

    // Past members read; strangers and past members cannot write.
    expect(DepositShares.parse((await get(past, s)).json()).data).toHaveLength(2);
    expect((await get(stranger, s)).statusCode).toBe(404);
    expect((await put(past, s, [{ userId: past, amountInr: 1, paidTo: 'x' }])).statusCode).toBe(
      404,
    );
    expect((await ack(stranger, s)).statusCode).toBe(404);
  });

  it('each share is for a different member living there, within limits', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const past = await member('Pooja');
    const s = await stay([asha, meera], [past]);
    expect(
      (await put(asha, s, [{ userId: past, amountInr: 100, paidTo: 'Owner' }])).statusCode,
    ).toBe(422);
    expect(
      (
        await put(asha, s, [
          { userId: asha, amountInr: 100, paidTo: 'Owner' },
          { userId: asha, amountInr: 200, paidTo: 'Owner' },
        ])
      ).statusCode,
    ).toBe(422);
    expect(
      (await put(asha, s, [{ userId: asha, amountInr: -1, paidTo: 'Owner' }])).statusCode,
    ).toBe(422);
    expect((await put(asha, s, [{ userId: asha, amountInr: 100, paidTo: '   ' }])).statusCode).toBe(
      422,
    );
    expect((await ack(meera, s)).statusCode).toBe(404);
  });
});

/**
 * Refunds made in Google Play on Postgres (FR-PAY-04): the purchase Google voided ends, once, and
 * the pass bought after it starts now; other purchases and unknown orders are left alone. A planned
 * move-out whose day is over is applied by its own tick task. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { plannedMoveOuts } from '../../src/tasks/leaves.js';
import { playRefundSync } from '../../src/tasks/play-refunds.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('Play refunds and planned move-outs (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  const stays: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  async function member(): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent) values (${id}, 'Member', 'need_room')`.execute(
        tx,
      );
    });
    return id;
  }

  beforeAll(() => {
    db = createDatabase(URL!);
  });

  afterAll(async () => {
    if (users.length) {
      await sql`delete from public.stays where id = any(${stays}::uuid[])`.execute(db);
      await sql`delete from public.purchases where user_id = any(${users}::uuid[])`.execute(db);
      await sql`delete from auth.users where id = any(${users}::uuid[])`.execute(db);
    }
    await db?.destroy();
  });

  it('ends the pass Google refunded, once, and leaves the rest', async () => {
    const user = await member();
    const buy = async (order: string, fromDay: number, provider = 'play_billing') =>
      (
        await sql<{ id: string }>`
          insert into public.purchases (user_id, product, amount_paise, provider, provider_order_id,
            provider_payment_id, idempotency_key, status, valid_from, valid_until)
          values (${user}, 'move_pass_30d', 9900, ${provider}, ${`ours-${order}`}, ${order},
                  gen_random_uuid(), 'paid', now() + make_interval(days => ${fromDay}::int),
                  now() + make_interval(days => ${fromDay + 30}::int))
          returning id`.execute(db)
      ).rows[0]!.id;
    const [a, b] = [`GPA.${randomUUID()}`, `GPA.${randomUUID()}`];
    const first = await buy(a, 0);
    const second = await buy(b, 30);
    const task = playRefundSync({ voidedOrders: async () => [a, 'GPA.unknown'] });
    expect(await task.run(ctx())).toEqual({ refunded: 1 });
    expect(await task.run(ctx())).toEqual({ refunded: 0 });
    const { rows } = await sql<{ id: string; status: string; current: boolean }>`
      select id, status::text, valid_from <= now() + interval '1 minute' as current
        from public.purchases where user_id = ${user}`.execute(db);
    expect(Object.fromEntries(rows.map((r) => [r.id, [r.status, r.current]]))).toEqual({
      [first]: ['refunded', true],
      [second]: ['paid', true],
    });
    const audit = await sql`select 1 from private.audit_log
      where action = 'payment.play_refund' and target_id = ${first}`.execute(db);
    expect(audit.rows).toHaveLength(1);
  });

  it('moves out a member whose planned day is over, not one whose day is today', async () => {
    const [a, b, c] = [await member(), await member(), await member()];
    const stay = randomUUID();
    stays.push(stay);
    const today = sql`(now() at time zone 'Asia/Kolkata')::date`;
    await sql`insert into public.stays (id, status, started_on, activated_at)
      values (${stay}, 'active', ${today} - 30, now())`.execute(db);
    for (const [who, leaving] of [
      [a, sql`${today} - 1`],
      [b, today],
      [c, sql`null::date`],
    ] as const)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at, leaving_on)
        values (${stay}, ${who}, ${today} - 30, now(), ${leaving})`.execute(db);
    await plannedMoveOuts().run(ctx());
    const { rows } = await sql<{ user_id: string }>`select user_id from public.stay_members
      where stay_id = ${stay} and left_on is null`.execute(db);
    expect(rows.map((r) => r.user_id).sort()).toEqual([b, c].sort());
  });
});

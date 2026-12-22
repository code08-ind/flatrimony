/**
 * Payment records go 8 years after their financial year (Privacy Policy, section 6), at midnight in
 * India on 1 April. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { paymentRecordPurge } from '../../src/tasks/payment-records.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('payment record purge (Postgres)', () => {
  let db: Database;
  const run = randomUUID();
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });
  // Dates far in the past, so that no other test's records are due.
  const LAST = '2011-03-31T23:59:59+05:30'; // financial year 2010-11
  const NEXT = '2011-04-01T00:00:00+05:30'; // financial year 2011-12

  const purchase = (name: string, at: string, refundedAt: string | null = null) =>
    sql`insert into public.purchases (product, amount_paise, provider, provider_order_id,
          provider_payment_id, idempotency_key, status, valid_from, valid_until, created_at, paid_at,
          refunded_at, refund_reason)
        values ('move_pass_30d', 29900, 'mock', ${`${run}:${name}`}, ${`${run}:${name}`}, ${randomUUID()},
          ${refundedAt ? 'refunded' : 'paid'}::public.purchase_status, ${at}::timestamptz,
          ${at}::timestamptz + interval '30 days', ${at}, ${at}, ${refundedAt},
          ${refundedAt ? 'Test' : null})`.execute(db);
  const event = (name: string, at: string) =>
    sql`insert into private.payment_events (provider, event_id, event_type, payload, received_at)
        values ('mock', ${`${run}:${name}`}, 'payment.captured', '{}', ${at})`.execute(db);
  const left = async () =>
    (
      await sql<{ name: string }>`
        select 'purchase ' || split_part(provider_order_id, ':', 2) as name from public.purchases
         where provider_order_id like ${`${run}:%`}
        union all
        select 'event ' || split_part(event_id, ':', 2) from private.payment_events
         where event_id like ${`${run}:%`} order by 1`.execute(db)
    ).rows.map((r) => r.name);

  beforeAll(() => {
    db = createDatabase(URL!);
  });
  afterAll(async () => {
    await sql`delete from public.purchases where provider_order_id like ${`${run}:%`}`.execute(db);
    await sql`delete from private.payment_events where event_id like ${`${run}:%`}`.execute(db);
    await db.destroy();
  });

  it('keeps a financial year until 8 more have ended, then deletes it', async () => {
    await purchase('last', LAST);
    await purchase('last2', LAST);
    await purchase('next', NEXT);
    await purchase('refunded', LAST, NEXT);
    await event('last', LAST);
    await event('next', NEXT);
    const all = await left();
    expect(all).toHaveLength(6);

    const at = (iso: string) => paymentRecordPurge({ batch: 1, now: () => new Date(iso) });
    await at('2019-03-31T23:59:59+05:30').run(ctx());
    expect(await left()).toEqual(all);
    await at('2019-04-01T00:00:00+05:30').run(ctx());
    expect(await left()).toEqual(['event next', 'purchase next', 'purchase refunded']);
  });
});

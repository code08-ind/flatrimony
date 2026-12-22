/**
 * Payment records past their time, daily (Privacy Policy, section 6; docs/04 §12): purchases and
 * payment events go 8 years after the financial year (April to March, India) they belong to. A
 * purchase refunded later counts from its refund. The first are due in April 2035.
 */
import { sql } from 'kysely';
import { PAYMENT_RECORD_YEARS } from '@flatrimony/shared';
import type { Task } from '../runner.js';

export const BATCH = 1_000;

export function paymentRecordPurge(opts: { batch?: number; now?: () => Date } = {}): Task {
  const batch = opts.batch ?? BATCH;
  return {
    name: 'payments.purge-records',
    async run({ db, signal }) {
      const now = (opts.now ?? (() => new Date()))();
      // The start (1 April, India time) of the current financial year, less the years kept.
      const before = sql`(date_trunc('year', (${now}::timestamptz at time zone 'Asia/Kolkata') - interval '3 months')
        + interval '3 months' - make_interval(years => ${PAYMENT_RECORD_YEARS}::int)) at time zone 'Asia/Kolkata'`;
      const purge = async (remove: () => Promise<bigint | undefined>) => {
        let total = 0;
        while (!signal.aborted) {
          const n = Number((await remove()) ?? 0);
          total += n;
          if (n < batch) break;
        }
        return total;
      };
      const purchases = await purge(
        async () =>
          (
            await sql`delete from public.purchases where id in (
              select id from public.purchases
               where greatest(created_at, paid_at, refunded_at) < ${before}
               limit ${batch} for update skip locked)`.execute(db)
          ).numAffectedRows,
      );
      const events = await purge(
        async () =>
          (
            await sql`delete from private.payment_events where id in (
              select id from private.payment_events
               where received_at < ${before}
               limit ${batch} for update skip locked)`.execute(db)
          ).numAffectedRows,
      );
      return { purchases, events };
    },
  };
}

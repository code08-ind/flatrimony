/**
 * Old payment webhook events, daily (docs/04 §12). The raw payloads can hold a payer's email, phone
 * and masked card, and are only needed to look into a payment; what was bought, paid and refunded
 * stays in public.purchases. How long to keep them is the setting `payments.event_retention_days`,
 * which waits for the founder's accountant: until it is set, nothing is deleted. An event that was
 * never handled is kept whatever its age: somebody may have paid without getting anything.
 */
import { sql } from 'kysely';
import { PAYMENT_EVENT_MIN_DAYS } from '@flatrimony/shared';
import type { Database } from '../db.js';
import type { Task } from '../runner.js';

export const BATCH = 1_000;

/** The configured days, or null (not set, or too short to be meant): nothing is deleted. */
export async function paymentEventDays(db: Database): Promise<number | null> {
  const row = await db
    .selectFrom('ref.app_config')
    .select('value')
    .where('key', '=', 'payments.event_retention_days')
    .executeTakeFirst();
  const n = row?.value;
  return typeof n === 'number' && Number.isInteger(n) && n >= PAYMENT_EVENT_MIN_DAYS ? n : null;
}

export function paymentEventPurge(
  opts: { batch?: number; days?: (db: Database) => Promise<number | null> } = {},
): Task {
  const batch = opts.batch ?? BATCH;
  return {
    name: 'payments.purge-events',
    async run({ db, signal }) {
      const days = await (opts.days ?? paymentEventDays)(db);
      if (days === null) return { events: 0, retentionSet: 0 };
      let events = 0;
      while (!signal.aborted) {
        const gone = await sql`
          delete from private.payment_events where id in (
            select id from private.payment_events
             where processed_at is not null and received_at < now() - make_interval(days => ${days}::int)
             order by received_at limit ${batch}
             for update skip locked)`.execute(db);
        const n = Number(gone.numAffectedRows ?? 0);
        events += n;
        if (n < batch) break;
      }
      return { events, retentionSet: 1 };
    },
  };
}

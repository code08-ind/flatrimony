/**
 * Old payment events (docs/04 §12): nothing goes until the setting is set; then only handled events
 * past their days. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { paymentEventDays, paymentEventPurge } from '../../src/tasks/payment-events.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('payment event purge (Postgres)', () => {
  let db: Database;
  const run = randomUUID();
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });
  const add = (name: string, daysAgo: number, handled: boolean) =>
    sql`insert into private.payment_events (provider, event_id, event_type, payload, received_at, processed_at)
      values ('mock', ${`${run}:${name}`}, 'payment.captured', '{}', now() - make_interval(days => ${daysAgo}::int),
              ${handled ? sql`now()` : sql`null`})`.execute(db);
  const left = async () =>
    (
      await sql<{
        name: string;
      }>`select split_part(event_id, ':', 2) as name from private.payment_events
        where event_id like ${`${run}:%`} order by 1`.execute(db)
    ).rows.map((r) => r.name);

  beforeAll(() => {
    db = createDatabase(URL!);
  });
  afterAll(async () => {
    await sql`delete from private.payment_events where event_id like ${`${run}:%`}`.execute(db);
    await db.destroy();
  });

  it('keeps everything until the days are set, then deletes handled events past them', async () => {
    await add('old', 401, true);
    await add('old2', 402, true);
    await add('old3', 403, true);
    await add('stuck', 401, false);
    await add('new', 399, true);

    expect(await paymentEventDays(db)).toBeNull(); // as migrated: waiting for the accountant
    expect(await paymentEventPurge().run(ctx())).toEqual({ events: 0, retentionSet: 0 });
    expect(await left()).toEqual(['new', 'old', 'old2', 'old3', 'stuck']);

    const purge = paymentEventPurge({ days: async () => 400, batch: 2 });
    expect(((await purge.run(ctx())) as { events: number }).events).toBeGreaterThanOrEqual(3);
    expect(await left()).toEqual(['new', 'stuck']);
  });

  it('reads the setting, and takes a number too small for a mistake', async () => {
    const read = (value: string) =>
      db
        .transaction()
        .execute(async (tx) => {
          await sql`update ref.app_config set value = ${value}::jsonb where key = 'payments.event_retention_days'`.execute(
            tx,
          );
          throw Object.assign(new Error('undo'), { days: await paymentEventDays(tx) });
        })
        .catch((err: { days?: number | null }) => err.days);
    expect(await read('400')).toBe(400);
    expect(await read('5')).toBeNull();
    expect(await read('"400"')).toBeNull();
  });
});

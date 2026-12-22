/**
 * Purge of the API's shared stores (migration 0050): spent rate-limit counters and day-old
 * idempotent responses go; live ones stay. Skipped without DATABASE_URL.
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { apiStorePurge } from '../../src/tasks/api-stores.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('API store purge (Postgres)', () => {
  let db: Database;
  const member = randomUUID();
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  /** A counter whose window ended `hoursAgo` hours ago (negative: still open). */
  async function counter(hoursAgo: number): Promise<Buffer> {
    const bucket = randomBytes(32);
    await sql`insert into private.rate_limits (bucket, window_start, window_end, count)
      values (${bucket}, now() - make_interval(hours => ${hoursAgo + 1}),
              now() - make_interval(hours => ${hoursAgo}), 3)`.execute(db);
    return bucket;
  }
  async function response(hoursAgo: number): Promise<string> {
    const key = randomUUID();
    await sql`insert into private.idempotency_keys
        (user_id, key, request_hash, status_code, content_type, body_enc, created_at)
      values (${member}, ${key}, ${'a'.repeat(64)}, 201, 'application/json', ${randomBytes(40)},
              now() - make_interval(hours => ${hoursAgo}))`.execute(db);
    return key;
  }
  const hasCounter = async (b: Buffer) =>
    (await sql`select 1 from private.rate_limits where bucket = ${b}`.execute(db)).rows.length > 0;
  const hasResponse = async (k: string) =>
    (await sql`select 1 from private.idempotency_keys where key = ${k}::uuid`.execute(db)).rows
      .length > 0;

  beforeAll(async () => {
    db = createDatabase(URL!);
    const phone = `9197${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
    await sql`insert into auth.users (id, aud, role, phone) values (${member}, 'authenticated', 'authenticated', ${phone})`.execute(
      db,
    );
  });
  afterAll(async () => {
    // The member's keys go with the account (on delete cascade).
    await sql`delete from auth.users where id = ${member}`.execute(db);
    expect(
      (await sql`select 1 from private.idempotency_keys where user_id = ${member}`.execute(db))
        .rows,
    ).toHaveLength(0);
    await db.destroy();
  });

  it('deletes counters a day after their window and responses after 24 hours', async () => {
    const spent = await counter(25);
    const recent = await counter(2);
    const open = await counter(-1);
    const old = await response(25);
    const fresh = await response(1);
    const [gone, kept] = [randomBytes(32), randomBytes(32)];
    await sql`insert into private.otp_channel_prefs (phone_hash, channel, expires_at)
      values (${gone}, 'sms', now() - interval '1 second'),
             (${kept}, 'sms', now() + interval '1 hour')`.execute(db);
    const result = await apiStorePurge().run(ctx());
    expect(result).toMatchObject({ counters: expect.any(Number), responses: expect.any(Number) });
    expect(await hasCounter(spent)).toBe(false);
    expect(await hasCounter(recent)).toBe(true);
    expect(await hasCounter(open)).toBe(true);
    expect(await hasResponse(old)).toBe(false);
    expect(await hasResponse(fresh)).toBe(true);
    const left = await sql<{ phone_hash: Buffer }>`
      delete from private.otp_channel_prefs where phone_hash in (${gone}, ${kept})
      returning phone_hash`.execute(db);
    expect(left.rows.map((r) => r.phone_hash)).toEqual([kept]);
  });
});

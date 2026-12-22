/**
 * The WhatsApp-or-SMS choice (T16.1) is shared by every API instance: what one stores another reads,
 * the latest wins, it expires, and only the phone's hash is kept. Skipped without DATABASE_URL.
 */
import { randomInt } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { createIdentifierHasher } from '../../src/lib/hashing.js';
import { pgOtpChannelPrefs } from '../../src/modules/auth/otp-channel.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('code channel choice (Postgres)', () => {
  let db: Database;
  const hasher = createIdentifierHasher('p'.repeat(44));
  const phone = `+9198${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  beforeAll(() => {
    db = createDatabase(url!);
  });
  afterAll(async () => {
    await sql`delete from private.otp_channel_prefs
      where phone_hash = ${hasher('phone', phone)}`.execute(db);
    await db.destroy();
  });

  it('one instance stores it, another reads it, until it expires', async () => {
    let clock = Date.now();
    const now = () => clock;
    const one = pgOtpChannelPrefs(db, { hasher, now });
    const two = pgOtpChannelPrefs(db, { hasher, now });
    expect(await two.get(phone)).toBeUndefined();
    await one.set(phone, { channel: 'sms', language: 'hi' });
    expect(await two.get(phone)).toEqual({ channel: 'sms', language: 'hi' });
    await two.set(phone, { channel: 'whatsapp' });
    expect(await one.get(phone)).toEqual({ channel: 'whatsapp' });
    clock += 3 * 60_000 + 1;
    expect(await one.get(phone)).toBeUndefined();
  });
});

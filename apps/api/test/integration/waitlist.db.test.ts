/**
 * The waitlist on Postgres (T0.4; migration 0033): one row per contact, the contact stored only
 * encrypted and bound to its hash, and joining again updating the row. Skipped without DATABASE_URL.
 */
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFieldCipher, ephemeralFieldKey } from '@flatrimony/field-crypto';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { createIdentifierHasher } from '../../src/lib/hashing.js';
import { pgWaitlistRepository } from '../../src/modules/waitlist/repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('waitlist (Postgres)', () => {
  let db: Database;
  const cipher = createFieldCipher(ephemeralFieldKey());
  const hash = createIdentifierHasher(randomBytes(32).toString('base64'));
  const hashes: Buffer[] = [];

  beforeAll(() => {
    db = createDatabase(url!);
  });
  afterAll(async () => {
    if (hashes.length)
      await sql`delete from private.waitlist where contact_hash in (${sql.join(hashes)})`.execute(
        db,
      );
    await db?.destroy();
  });

  it('keeps one encrypted row per contact and updates it on a second join', async () => {
    const repo = pgWaitlistRepository(db, cipher);
    const phone = `+9198${String(Date.now()).slice(-8)}`;
    const contactHash = hash('waitlist_phone', phone);
    hashes.push(contactHash);
    const entry = {
      contact: { kind: 'phone' as const, value: phone },
      contactHash,
      persona: 'student' as const,
      areaSlug: 'noida-sector-62',
      budget: '12k_18k' as const,
      locale: 'hi' as const,
      noticeVersion: 'waitlist-test',
    };
    expect(await repo.join(entry)).toBe(true);
    expect(await repo.join({ ...entry, persona: 'relocating', budget: null })).toBe(false);

    const { rows } = await sql<{
      n: number;
      persona: string;
      budget: string | null;
      contact_enc: Buffer;
      raw: boolean;
    }>`select count(*) over ()::int as n, persona, budget, contact_enc,
              position(convert_to(${phone}, 'utf8') in contact_enc) > 0 as raw
         from private.waitlist where contact_hash = ${contactHash}`.execute(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ n: 1, persona: 'relocating', budget: null, raw: false });
    // Decrypts only with its own hash as context.
    expect(cipher.decrypt(rows[0]!.contact_enc, contactHash.toString('hex'))).toBe(phone);
    expect(() => cipher.decrypt(rows[0]!.contact_enc, 'another-row')).toThrow();
  });
});

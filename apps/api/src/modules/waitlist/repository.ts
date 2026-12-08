/**
 * The waitlist (T0.4; migration 0033). One row per contact: joining again updates what the person
 * told us and keeps when they first joined.
 */
import { sql } from 'kysely';
import type { FieldCipher } from '@flatrimony/field-crypto';
import type { WaitlistBudget, WaitlistContact, WaitlistPersona } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

export interface WaitlistEntry {
  contact: WaitlistContact;
  /** HMAC of the contact (IdentifierHasher 'phone' or 'email'). */
  contactHash: Buffer;
  persona: WaitlistPersona;
  areaSlug: string | null;
  budget: WaitlistBudget | null;
  locale: 'en' | 'hi';
  noticeVersion: string;
}

export interface WaitlistRepository {
  /** Adds or updates the entry; true when the contact is new. */
  join(entry: WaitlistEntry): Promise<boolean>;
}

export function pgWaitlistRepository(db: Database, cipher: FieldCipher): WaitlistRepository {
  return {
    async join(e) {
      // Bound to the hash: a ciphertext copied onto another row does not decrypt.
      const enc = cipher.encrypt(e.contact.value, e.contactHash.toString('hex'));
      const { rows } = await sql<{ created: boolean }>`
        insert into private.waitlist (contact_kind, contact_hash, contact_enc, persona, area_slug,
                                      budget, locale, notice_version)
        values (${e.contact.kind}, ${e.contactHash}, ${enc}, ${e.persona}, ${e.areaSlug},
                ${e.budget}, ${e.locale}, ${e.noticeVersion})
        on conflict (contact_hash) do update
          set contact_enc = excluded.contact_enc, persona = excluded.persona,
              area_slug = excluded.area_slug, budget = excluded.budget, locale = excluded.locale,
              notice_version = excluded.notice_version, updated_at = now()
        returning (xmax = 0) as created`.execute(db);
      return rows[0]?.created ?? false;
    },
  };
}

/** For tests and local runs without Postgres. */
export function memoryWaitlistRepository(): WaitlistRepository & {
  entries: Map<string, WaitlistEntry>;
} {
  const entries = new Map<string, WaitlistEntry>();
  return {
    entries,
    async join(e) {
      const key = e.contactHash.toString('hex');
      const created = !entries.has(key);
      entries.set(key, e);
      return created;
    },
  };
}

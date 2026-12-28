/**
 * Lookup hashes for identifiers we must match but never store raw (docs/04 §13):
 * HMAC-SHA-256(HASH_PEPPER, value). Used for phone numbers, device installation ids,
 * DigiLocker ids and work/college email addresses (bans, uniqueness). The pepper lives in Secret Manager, outside the database.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { accountMailbox } from '@flatrimony/shared';
import { normaliseIndianMobile } from './phone.js';

export type IdentifierHasher = (
  // waitlist_*: the same canonical forms as phone and email, but their own hashes, so waitlist
  // entries cannot be matched to accounts, bans or work emails (T0.4 review).
  // rate_bucket: rate-limit bucket names (they hold IP addresses and user ids; migration 0050).
  kind:
    | 'phone'
    | 'device'
    | 'digilocker'
    | 'email'
    // The account's own mailbox (one account each, bans; migration 0069): not comparable with
    // the work and college addresses hashed as 'email'.
    | 'account_email'
    | 'waitlist_phone'
    | 'waitlist_email'
    | 'rate_bucket'
    // ban_appeal_code: `${userId}:${code}` for a banned member's appeal code (migration 0052).
    | 'ban_appeal_code',
  value: string,
) => Buffer;

export function createIdentifierHasher(pepper: string): IdentifierHasher {
  if (pepper.length < 32) throw new Error('HASH_PEPPER must be at least 32 characters');
  // The kind is part of the input so the same string never hashes alike across kinds. Phones are
  // canonicalised first ('91…' and '+91…' are the same number), or bans would silently miss.
  return (kind, value) => {
    let input = value;
    if (kind === 'phone' || kind === 'waitlist_phone') {
      const canonical = normaliseIndianMobile(value);
      if (!canonical) throw new Error('Not an Indian mobile number');
      input = canonical;
    } else if (kind === 'digilocker') {
      // One identity, one hash, however a provider formats the id (case, width, spaces): the
      // one-account rule and DigiLocker bans depend on it (T3.1 review).
      input = value.normalize('NFKC').trim().toLowerCase();
    } else if (kind === 'account_email') {
      const mailbox = accountMailbox(value);
      if (!mailbox) throw new Error('Not an email address');
      input = mailbox;
    } else if (kind === 'email' || kind === 'waitlist_email') {
      // Callers pass the canonical address (normaliseEmail: lower case, no +tag); trimmed and
      // lower-cased again so a slip cannot split one mailbox into two hashes.
      input = value.trim().toLowerCase();
    }
    return createHmac('sha256', pepper).update(`${kind}:`).update(input).digest();
  };
}

/** Local development only: a throwaway pepper (bans by hash do not survive a restart). */
export function ephemeralPepper(): string {
  return randomBytes(32).toString('base64');
}

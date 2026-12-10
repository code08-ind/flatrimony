/**
 * Changing the phone number (FR-AUTH-03; docs/05 §2): a code on BOTH numbers.
 *
 *   POST /v1/me/phone-change { newPhone } → 204
 *     The old number: the session's sign-in code is at most 5 minutes old (as for deleting the
 *     account; `403 auth.recent_login_required` otherwise). The API then records a 10-minute grant
 *     naming the new number (its HMAC only).
 *   The app then asks Supabase Auth to change the number; Auth texts a code to the new number
 *   through the Send SMS hook, which sends it only while a grant names that number (see
 *   `PhoneChangeGate`), and checks the code itself.
 *
 * Losing the old number: support reviews the change (PRD FR-AUTH-03), not this route.
 * Never logs either number.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { sql } from 'kysely';
import {
  DELETION_RECENT_LOGIN_MINUTES,
  PHONE_CHANGE_GRANT_MINUTES,
  PhoneChangeRequest,
} from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';
import type { IdentifierHasher } from '../../lib/hashing.js';
import { normaliseIndianMobile } from '../../lib/phone.js';
import { ApiError } from '../../plugins/errors.js';

export interface PhoneChangeRepository {
  /** The account's current number (E.164 without "+", as Auth keeps it), or null. */
  currentPhone(userId: string): Promise<string | null>;
  /** Records (or replaces) the grant for this account. */
  grant(userId: string, newPhoneHash: Buffer, expiresAt: Date): Promise<void>;
  /** Whether a live grant names this number for this account. */
  allows(userId: string, newPhoneHash: Buffer, now: Date): Promise<boolean>;
}

export function pgPhoneChangeRepository(db: Database): PhoneChangeRepository {
  return {
    async currentPhone(userId) {
      const row = await sql<{ phone: string | null }>`
        select phone from auth.users where id = ${userId}`.execute(db);
      return row.rows[0]?.phone ?? null;
    },
    async grant(userId, newPhoneHash, expiresAt) {
      await db
        .insertInto('private.phone_change_grants')
        .values({ user_id: userId, new_phone_hash: newPhoneHash, expires_at: expiresAt })
        .onConflict((oc) =>
          oc.column('user_id').doUpdateSet({
            new_phone_hash: newPhoneHash,
            expires_at: expiresAt,
            created_at: sql`now()`,
          }),
        )
        .execute();
    },
    async allows(userId, newPhoneHash, now) {
      const row = await db
        .selectFrom('private.phone_change_grants')
        .select('user_id')
        .where('user_id', '=', userId)
        .where('new_phone_hash', '=', newPhoneHash)
        .where('expires_at', '>', now)
        .executeTakeFirst();
      return row !== undefined;
    },
  };
}

/** For tests and local runs without a database. */
export function memoryPhoneChangeRepository(
  phones: Record<string, string> = {},
): PhoneChangeRepository {
  const grants = new Map<string, { hash: Buffer; expiresAt: Date }>();
  return {
    async currentPhone(userId) {
      return phones[userId] ?? null;
    },
    async grant(userId, hash, expiresAt) {
      grants.set(userId, { hash, expiresAt });
    },
    async allows(userId, hash, now) {
      const g = grants.get(userId);
      return !!g && g.hash.equals(hash) && g.expiresAt > now;
    },
  };
}

/** The Send SMS hook's check: may a phone-change code go to this (new) number for this account? */
export interface PhoneChangeGate {
  allows(userId: string, phone: string): Promise<boolean>;
}

export function createPhoneChangeGate(opts: {
  repo: PhoneChangeRepository;
  hasher: IdentifierHasher;
  now?: () => number;
}): PhoneChangeGate {
  const now = opts.now ?? Date.now;
  return {
    allows: (userId, phone) =>
      opts.repo.allows(userId, opts.hasher('phone', phone), new Date(now())),
  };
}

export interface PhoneChangeRoutesOptions {
  repo: PhoneChangeRepository;
  hasher: IdentifierHasher;
  now?: () => number;
}

export const phoneChangeRoutes: FastifyPluginAsyncZod<PhoneChangeRoutesOptions> = async (
  app,
  opts,
) => {
  const now = opts.now ?? Date.now;
  app.post(
    '/me/phone-change',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'phone-change', limit: 5, windowMs: 60 * 60_000 } },
      schema: { body: PhoneChangeRequest },
    },
    async (req, reply) => {
      const otpAt = req.user!.otpAt ?? 0;
      if (now() / 1000 - otpAt > DELETION_RECENT_LOGIN_MINUTES * 60)
        throw new ApiError('auth.recent_login_required', {
          title: 'Confirm it is you',
          detail: 'Enter a new code sent to your current number, then change it.',
        });
      const newPhone = normaliseIndianMobile(req.body.newPhone)!;
      const current = await opts.repo.currentPhone(req.user!.id);
      if (current && normaliseIndianMobile(current) === newPhone)
        throw new ApiError('auth.phone_same', { title: 'This is already your number' });
      await opts.repo.grant(
        req.user!.id,
        opts.hasher('phone', newPhone),
        new Date(now() + PHONE_CHANGE_GRANT_MINUTES * 60_000),
      );
      req.log.info({ event: 'phone_change.granted' }, 'phone change: old number confirmed');
      return reply.code(204).send();
    },
  );
};

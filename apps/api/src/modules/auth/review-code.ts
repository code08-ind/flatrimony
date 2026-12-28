/**
 * POST /v1/auth/review-code: a fixed code for Google Play's reviewers (T7.1; docs/launch/play-store.md §6),
 * who cannot open the mailbox a sign-in code goes to.
 *
 * Only for accounts an admin marked as review accounts (`private.review_accounts`, walled off from
 * real members by migration 0035), and only while REVIEW_CODE is set: without it the route does not
 * exist. The right code gets a one-time sign-in code made by Supabase Auth, which the client then
 * checks with Auth as usual; it never gets a session from us.
 *
 * The clients ask here when Auth says a code is wrong, so ordinary mistyped codes arrive too. Every
 * refusal is the same 404 (wrong code, not a review account, too many tries), and the account is
 * looked up only after the code matched: nobody learns which addresses are review accounts.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { sql } from 'kysely';
import { OTP_LIMITS, ReviewCodeRequest, ReviewCodeResponse } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';
import type { IdentifierHasher } from '../../lib/hashing.js';
import { ipKey, type SlidingWindowStore } from '../../lib/sliding-window.js';
import type { RateLimitStore } from '../../lib/stores.js';
import { timedFetch } from '../../lib/timed-fetch.js';
import { ApiError } from '../../plugins/errors.js';

export interface ReviewSignIn {
  /** The sign-in address of the live review account with this address, or null. */
  account(email: string): Promise<string | null>;
  /** A one-time sign-in code for that account, made by Supabase Auth (nothing is emailed). */
  issue(email: string): Promise<string>;
}

export function supabaseReviewSignIn(
  db: Database,
  supabaseUrl: string,
  serviceRoleKey: string,
  fetcher: typeof fetch = timedFetch(5_000),
): ReviewSignIn {
  return {
    async account(email) {
      const { rows } = await sql<{ email: string }>`
        select u.email from private.review_accounts r
          join auth.users u on u.id = r.user_id
          join public.profiles p on p.id = r.user_id
         where u.email = ${email.toLowerCase()} and p.deleted_at is null`.execute(db);
      return rows[0]?.email ?? null;
    },
    async issue(email) {
      const res = await fetcher(`${supabaseUrl}/auth/v1/admin/generate_link`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          authorization: `Bearer ${serviceRoleKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ type: 'magiclink', email }),
      });
      const body = (await res.json().catch(() => null)) as { email_otp?: unknown } | null;
      if (!res.ok || typeof body?.email_otp !== 'string')
        throw new Error(`Auth refused a review sign-in code (${res.status})`);
      return body.email_otp;
    },
  };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest();

export interface ReviewCodeOptions {
  code: string;
  signIn: ReviewSignIn;
  hasher: IdentifierHasher;
  store: SlidingWindowStore;
  /** Counts across all API instances. */
  shared?: RateLimitStore;
  now?: () => number;
}

export const reviewCodeRoutes: FastifyPluginAsyncZod<ReviewCodeOptions> = async (app, opts) => {
  const now = opts.now ?? Date.now;
  const expected = sha256(opts.code);

  app.post(
    '/auth/review-code',
    { schema: { body: ReviewCodeRequest, response: { 200: ReviewCodeResponse } } },
    async (req) => {
      const refused = () => new ApiError('not_found', { title: 'Not found' });
      const t = now();
      const buckets = [
        [`reviewcode:ip:${ipKey(req.ip)}`, OTP_LIMITS.perIp],
        [
          `reviewcode:email:${opts.hasher('account_email', req.body.email).toString('hex')}`,
          OTP_LIMITS.perAddress,
        ],
      ] as const;
      if (buckets.some(([key, limit]) => opts.store.peek(key, limit, t) > 0)) throw refused();
      if (opts.shared)
        for (const [key, limit] of buckets) {
          // Every try counts here; twice the limit leaves room for the ones that were right.
          const { count } = await opts.shared.hit(key, limit.windowMs, t);
          if (count > limit.max * 2) throw refused();
        }
      if (!timingSafeEqual(sha256(req.body.code), expected)) {
        for (const [key, limit] of buckets) opts.store.record(key, limit, t);
        throw refused();
      }
      const email = await opts.signIn.account(req.body.email);
      if (!email) {
        for (const [key, limit] of buckets) opts.store.record(key, limit, t);
        throw refused();
      }
      const token = await opts.signIn.issue(email);
      req.log.info({ event: 'review.sign_in' }, 'review account signs in');
      return { token };
    },
  );
};

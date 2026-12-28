/**
 * POST /v1/auth/otp-guard (docs/05 §2, §6.3; FR-AUTH-02, FR-AUTH-08; T2.3).
 *
 * Called by the app BEFORE asking Supabase Auth for an OTP. The address and device id are HMAC'd at
 * once (never logged or stored raw).
 *
 * Order matters (code review + QA, T2.3):
 *  1. Limits are checked IP → device → address with sliding windows, and NOTHING is recorded unless
 *     all three pass. A caller already over its own IP/device budget therefore cannot burn a
 *     victim's per-address quota (targeted lockout), and rejected calls cost nobody anything.
 *  2. Only then are bans checked. A request over any limit gets 429 before any ban lookup, so the
 *     limits also bound how fast anyone can probe whether an address is banned.
 *
 * This endpoint is advisory: anyone with the public anon key can call Auth's /otp directly. The
 * enforceable part (banned address, 5 codes SENT per address per 15 min) is repeated in the Send
 * Email hook via `createSendCodeGate`.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { OtpGuardRequest, OtpGuardResponse, OTP_LIMITS } from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { IdentifierHasher } from '../../lib/hashing.js';
import {
  ipKey,
  type SlidingWindowLimit,
  type SlidingWindowStore,
} from '../../lib/sliding-window.js';
import type { RateLimitStore } from '../../lib/stores.js';
import type { BansRepository } from './bans.js';

export interface OtpGuardOptions {
  hasher: IdentifierHasher;
  bans: BansRepository;
  store: SlidingWindowStore;
  /**
   * Counts across all API instances and restarts (fixed windows). `store` is exact but in one
   * instance's memory: with several, each would allow the full number of codes.
   */
  shared?: RateLimitStore;
  now?: () => number;
}

// Key namespace reserved for OTP counters (other buckets use different prefixes).
const NS = 'otpguard';

export const BANNED_MESSAGE =
  'Flatrimony can’t send a code here. If you think this is a mistake, contact support.';

export function waitMessage(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1
    ? 'Too many attempts. Try again in a minute.'
    : `Too many attempts. Try again in ${minutes} minutes.`;
}

export const otpGuardRoutes: FastifyPluginAsyncZod<OtpGuardOptions> = async (app, opts) => {
  const now = opts.now ?? Date.now;

  app.post(
    '/auth/otp-guard',
    { schema: { body: OtpGuardRequest, response: { 200: OtpGuardResponse } } },
    async (req, reply) => {
      const t = now();
      const emailHash = opts.hasher('account_email', req.body.email);
      const deviceHash = opts.hasher('device', req.body.deviceId);

      const buckets: [string, SlidingWindowLimit][] = [
        [`${NS}:ip:${ipKey(req.ip)}`, OTP_LIMITS.perIp],
        [`${NS}:device:${deviceHash.toString('hex')}`, OTP_LIMITS.perDevice],
        [`${NS}:email:${emailHash.toString('hex')}`, OTP_LIMITS.perAddress],
      ];
      const tooMany = (wait: number): never => {
        reply.header('retry-after', wait);
        throw new ApiError('auth.otp_rate_limited', {
          title: 'Too many OTP requests',
          detail: waitMessage(wait),
          retryAfterSeconds: wait,
        });
      };
      for (const [key, limit] of buckets) {
        const wait = opts.store.peek(key, limit, t);
        if (wait > 0) tooMany(wait);
      }
      // One by one, stopping at the first that is full: a caller over their own IP or device budget
      // still cannot use up someone else's address's.
      if (opts.shared)
        for (const [key, limit] of buckets) {
          const { count, resetAt } = await opts.shared.hit(key, limit.windowMs, t);
          if (count > limit.max) tooMany(Math.max(1, Math.ceil((resetAt - t) / 1000)));
        }
      for (const [key, limit] of buckets) opts.store.record(key, limit, t);

      if (await opts.bans.isBanned({ emailHash, deviceHash })) {
        req.log.info({ ban: true }, 'otp-guard: banned identity');
        throw new ApiError('auth.banned', { title: 'Not allowed', detail: BANNED_MESSAGE });
      }
      return { allowed: true as const };
    },
  );
};

export type OtpGateDecision = { ok: true } | { ok: false };

export interface SendCodeGate {
  /** May a code be sent to this address now? Same answer for "banned" and "over the limit". */
  check(address: string): Promise<OtpGateDecision>;
  /** Counts a successful send (only then: a failed provider call must not use up the quota). */
  recordSent(address: string): void;
}

/**
 * Server-side enforcement used by Supabase Auth's hooks (cannot be bypassed by skipping
 * otp-guard): banned addresses get no code, and at most 5 codes are SENT per address per 15
 * minutes. The limit is checked before the ban so the hook is not a free ban oracle either.
 * `kind` is `phone` for the Send SMS hook, kept for when phone sign-in returns.
 */
export function createSendCodeGate(opts: {
  kind: 'account_email' | 'phone';
  hasher: IdentifierHasher;
  bans: BansRepository;
  store: SlidingWindowStore;
  now?: () => number;
}): SendCodeGate {
  const now = opts.now ?? Date.now;
  const hash = (address: string) => opts.hasher(opts.kind, address);
  const key = (address: string) => `${NS}:sent:${opts.kind}:${hash(address).toString('hex')}`;
  return {
    async check(address) {
      if (opts.store.peek(key(address), OTP_LIMITS.perAddress, now()) > 0) return { ok: false };
      const h = hash(address);
      const banned = await opts.bans.isBanned(
        opts.kind === 'phone' ? { phoneHash: h } : { emailHash: h },
      );
      return { ok: !banned };
    },
    recordSent(address) {
      opts.store.record(key(address), OTP_LIMITS.perAddress, now());
    },
  };
}

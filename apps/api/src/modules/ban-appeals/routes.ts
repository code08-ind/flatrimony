/**
 * Ban appeals from the sign-in screen (docs/07 S5, decided 2026-12-14; docs/05 §8.13). A banned
 * member cannot sign in, so, as other apps do (Tinder's Appeal Center, Instagram's "Disagree with
 * decision" after sign-in), they prove the mailbox is theirs with a one-time code to it:
 *
 *   POST /v1/ban-appeals/code   { email }          → 202 (a code is sent if a ban stands on it)
 *   POST /v1/ban-appeals/verify { email, code }    → 200 { ticket, appeal } | 422
 *   POST /v1/ban-appeals        { ticket, message } → 201 { appealId } | 409 | 401
 *
 * The ticket allows this one appeal for 30 minutes; never a session. Admins decide ban appeals
 * (the admin app's appeals queue); a ban lifted on appeal lets the member sign in again. Never logs
 * the address or the code.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  AppealCreated,
  BanAppealCodeRequest,
  BanAppealVerified,
  BanAppealVerifyRequest,
  CreateBanAppealRequest,
  normaliseEmail,
} from '@flatrimony/shared';
import type { IdentifierHasher } from '../../lib/hashing.js';
import type { EmailProvider } from '@flatrimony/texting';
import { localeOf } from '../../lib/locale.js';
import { codeEmail } from '../auth-hooks/code-email.js';
import { ApiError } from '../../plugins/errors.js';
import type { BanAppealsRepository } from './repository.js';

export const BAN_APPEAL_LIMITS = {
  codeTtlMinutes: 10,
  minGapSeconds: 60,
  maxPerDay: 5,
  ticketTtlMinutes: 30,
} as const;

const HOUR = 60 * 60_000;

export async function banAppealRoutes(
  app: FastifyInstance,
  opts: { repo: BanAppealsRepository; hasher: IdentifierHasher; email: EmailProvider },
) {
  const { repo, hasher, email } = opts;
  const r = app.withTypeProvider<ZodTypeProvider>();
  const sha256 = (s: string) => createHash('sha256').update(s).digest();
  // The code is bound to the account, so a code for one address is no use for another.
  const codeHash = (userId: string, code: string) => hasher('ban_appeal_code', `${userId}:${code}`);
  const invalid = () =>
    new ApiError('ban_appeal.code_invalid', {
      title: 'That code is not right',
      detail: 'Check the code, or ask for a new one.',
    });

  /** The banned account behind a mailbox, or null (also for what is not an address). */
  async function banned(address: string) {
    const mailbox = normaliseEmail(address);
    if (!mailbox) return null;
    return repo.bannedAccount(
      mailbox.address.toLowerCase(),
      hasher('account_email', mailbox.address),
    );
  }

  r.post(
    '/ban-appeals/code',
    {
      config: { rateLimit: { bucket: 'ban-appeal-code', limit: 10, windowMs: HOUR, by: 'ip' } },
      schema: { body: BanAppealCodeRequest, response: { 202: z.object({}).strict() } },
    },
    async (req, reply) => {
      const found = await banned(req.body.email);
      // The same answer whether or not a ban stands on the address.
      if (found) {
        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        const out = await repo.issueCode(found.userId, codeHash(found.userId, code), {
          codeTtlMinutes: BAN_APPEAL_LIMITS.codeTtlMinutes,
          minGapSeconds: BAN_APPEAL_LIMITS.minGapSeconds,
          maxPerDay: BAN_APPEAL_LIMITS.maxPerDay,
        });
        if (out !== 'ok') {
          const retryAfterSeconds = out === 'too_soon' ? BAN_APPEAL_LIMITS.minGapSeconds : 3600;
          reply.header('retry-after', retryAfterSeconds);
          throw new ApiError('rate_limited', { title: 'Too many codes', retryAfterSeconds });
        }
        // To the account's own address, whichever spelling of it was typed.
        await email.send(
          {
            to: found.email,
            ...codeEmail(localeOf(req.headers['accept-language']), 'appeal', code),
          },
          AbortSignal.timeout(8_000),
        );
        req.log.info({ banAppeal: 'code_sent' }, 'ban appeal code sent');
      }
      return reply.code(202).send({});
    },
  );

  r.post(
    '/ban-appeals/verify',
    {
      config: { rateLimit: { bucket: 'ban-appeal-verify', limit: 30, windowMs: HOUR, by: 'ip' } },
      schema: { body: BanAppealVerifyRequest, response: { 200: BanAppealVerified } },
    },
    async (req) => {
      const found = await banned(req.body.email);
      if (!found) throw invalid();
      const { userId, actionId } = found;
      const ticket = randomBytes(32).toString('base64url');
      const ok = await repo.verifyCode(userId, codeHash(userId, req.body.code), {
        hash: sha256(ticket),
        ttlMinutes: BAN_APPEAL_LIMITS.ticketTtlMinutes,
      });
      if (!ok) throw invalid();
      const appeal = await repo.appealState(userId, actionId);
      return {
        ticket,
        appeal: appeal && {
          status: appeal.status,
          createdAt: appeal.createdAt.toISOString(),
          resolvedAt: appeal.resolvedAt?.toISOString() ?? null,
        },
      };
    },
  );

  r.post(
    '/ban-appeals',
    {
      config: { rateLimit: { bucket: 'ban-appeal-send', limit: 10, windowMs: HOUR, by: 'ip' } },
      schema: { body: CreateBanAppealRequest, response: { 201: AppealCreated } },
    },
    async (req, reply) => {
      const userId = await repo.ticketUser(sha256(req.body.ticket));
      if (!userId)
        throw new ApiError('ban_appeal.ticket_expired', {
          title: 'Start again',
          detail: 'Ask for a new code to appeal.',
        });
      // The ban standing now (one lifted meanwhile has nothing left to appeal).
      const standing = await repo.standingBan(userId);
      if (!standing) throw new ApiError('not_found', { title: 'Nothing to appeal' });
      const out = await repo.createAppeal(userId, standing, req.body.message);
      if (out.status === 'exists')
        throw new ApiError('appeal.already_made', {
          title: 'Already appealed',
          detail: 'You can appeal a ban once.',
        });
      req.log.info({ appealId: out.appealId }, 'ban appeal made');
      return reply.code(201).send({ appealId: out.appealId });
    },
  );
}

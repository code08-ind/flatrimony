/**
 * POST /v1/waitlist (T0.4; docs/05 §8.23): join the Phase 0 waitlist from the landing page. No
 * account. The contact is HMAC'd for the one-row-per-contact rule and stored encrypted; it is never
 * logged. The answer is the same whether the contact was new, already there, or dropped as a bot,
 * so the endpoint does not tell anyone who else has joined.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  JoinWaitlistRequest,
  JoinWaitlistResponse,
  normaliseEmail,
  parseWaitlistContact,
  RATE_LIMITS,
  WAITLIST_NOTICE_VERSION,
} from '@flatrimony/shared';
import type { IdentifierHasher } from '../../lib/hashing.js';
import { ApiError } from '../../plugins/errors.js';
import type { WaitlistRepository } from './repository.js';

export interface WaitlistRoutesOptions {
  repo: WaitlistRepository;
  hasher: IdentifierHasher;
  /** Is this a ref.areas slug? Unknown slugs would skew the per-area counts. */
  isArea: (slug: string) => Promise<boolean>;
}

export const waitlistRoutes: FastifyPluginAsyncZod<WaitlistRoutesOptions> = async (
  app,
  { repo, hasher, isArea },
) => {
  app.post(
    '/waitlist',
    {
      config: {
        rateLimit: {
          bucket: 'waitlist',
          by: 'ip',
          limit: RATE_LIMITS.waitlist.limit,
          windowMs: RATE_LIMITS.waitlist.windowMs,
        },
      },
      schema: { body: JoinWaitlistRequest, response: { 202: JoinWaitlistResponse } },
    },
    async (req, reply) => {
      reply.code(202);
      const body = req.body;
      // The hidden field: people leave it empty, bots fill it in.
      if (body.website) {
        req.log.info({ event: 'waitlist.dropped', reason: 'honeypot' }, 'waitlist join dropped');
        return { status: 'joined' as const };
      }
      if (body.areaSlug !== null && !(await isArea(body.areaSlug)))
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          detail: 'Unknown area',
          errors: [
            { path: 'areaSlug', code: 'unknown_area', message: 'Choose an area from the list' },
          ],
        });
      const contact = parseWaitlistContact(body.contact)!; // validated by the schema
      const created = await repo.join({
        contact,
        // One mailbox, one entry: name+x@ and name@ are the same person.
        contactHash:
          contact.kind === 'email'
            ? hasher('waitlist_email', normaliseEmail(contact.value)!.canonical)
            : hasher('waitlist_phone', contact.value),
        persona: body.persona,
        areaSlug: body.areaSlug,
        budget: body.budget,
        locale: body.locale,
        noticeVersion: WAITLIST_NOTICE_VERSION,
      });
      req.log.info(
        {
          event: 'waitlist.joined',
          kind: contact.kind,
          persona: body.persona,
          area: body.areaSlug,
          created,
        },
        'waitlist join',
      );
      return { status: 'joined' as const };
    },
  );
};

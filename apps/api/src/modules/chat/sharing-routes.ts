/**
 * Sharing in a chat (T5.4; FR-CHAT-03, FR-LST-06; docs/05 §8.6, §8.9):
 *   GET  /v1/matches/{matchId}/sharing         what each member shared, and what that reveals
 *   POST /v1/matches/{matchId}/contact-share   "Share my number" (both numbers once both shared)
 *   POST /v1/matches/{matchId}/address-share   the room's owner shares its exact address and pin
 *   POST /v1/matches/{matchId}/address-request the room match's seeker asks for it (both needed)
 *
 * Members only (404 otherwise, and with a block either way); sharing needs an open chat and both
 * members DigiLocker-verified, like sending a message. Logs carry ids and outcomes only, never a
 * number or an address.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { SharingState } from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { ShareOutcome, SharingRepository } from './sharing-repository.js';

export interface SharingRoutesOptions {
  repo: SharingRepository;
}

const MatchParams = z.object({ matchId: z.uuid() }).strict();
const notFound = () => new ApiError('not_found', { title: 'This chat is not available' });

function refuse(outcome: Exclude<ShareOutcome, { status: 'ok' }>): never {
  switch (outcome.status) {
    case 'not_found':
      throw notFound();
    case 'closed':
      throw new ApiError('match.closed', { title: 'This chat has ended' });
    case 'suspended':
      throw new ApiError('account.suspended', { title: 'Account suspended' });
    case 'verification_required':
      throw new ApiError('verification.required', {
        title: 'Verify to share',
        detail: 'Sharing opens once both of you are verified with DigiLocker.',
      });
    case 'verification_other':
      throw new ApiError('verification.other_party_pending', {
        title: 'Waiting for them to verify',
        detail: 'Sharing opens once both of you are verified with DigiLocker.',
      });
    case 'not_owner':
      throw new ApiError('conflict', {
        title: 'Only the room’s owner shares its address',
        detail: 'The address is shared by the owner of this match’s room.',
      });
    case 'not_seeker':
      throw new ApiError('conflict', {
        title: 'Only the room match’s seeker asks for the address',
        detail: 'The owner shares the address; the seeker asks for it.',
      });
    case 'no_address':
      throw new ApiError('listing.incomplete', {
        title: 'Add the flat’s address first',
        detail: 'Add the address in My Flat, then share it.',
      });
  }
}

export const sharingRoutes: FastifyPluginAsyncZod<SharingRoutesOptions> = async (app, opts) => {
  const { repo } = opts;

  async function state(matchId: string, callerId: string) {
    const s = await repo.state(matchId, callerId);
    if (!s) throw notFound();
    return s;
  }

  app.get(
    '/matches/:matchId/sharing',
    {
      onRequest: app.requireUser,
      schema: { params: MatchParams, response: { 200: SharingState } },
    },
    async (req) => state(req.params.matchId, req.user!.id),
  );

  for (const [path, share, event] of [
    ['/matches/:matchId/contact-share', repo.shareNumber, 'number'],
    ['/matches/:matchId/address-share', repo.shareAddress, 'address'],
    ['/matches/:matchId/address-request', repo.requestAddress, 'address_request'],
  ] as const) {
    app.post(
      path,
      {
        onRequest: app.requireUser,
        // Each share takes the match's lock: a client hammering it is stopped early.
        config: { rateLimit: { bucket: 'sharing', limit: 20, windowMs: 60_000 } },
        schema: { params: MatchParams, response: { 200: SharingState, 201: SharingState } },
      },
      async (req, reply) => {
        const outcome = await share(req.params.matchId, req.user!.id);
        if (outcome.status !== 'ok') refuse(outcome);
        req.log.info({ matchId: req.params.matchId, event, created: outcome.created }, 'shared');
        reply.code(outcome.created ? 201 : 200);
        return state(req.params.matchId, req.user!.id);
      },
    );
  }
};

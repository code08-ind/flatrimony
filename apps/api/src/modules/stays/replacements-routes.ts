/**
 * Replacement finder (v1.1; FR-REPL-01..03; docs/05 §8.18):
 *   GET  /v1/stays/{stayId}/replacement            the stay's open request (or latest), or null
 *   POST /v1/stays/{stayId}/replacements           { moveOutOn } — start; the stay's listing is
 *                                                  copied as a draft for the leaving member
 *   PUT  /v1/replacements/{requestId}/listing      { listingId } — link one's own listing instead
 *   POST /v1/replacements/{requestId}/approvals    { candidateId, verdict } — a member staying
 *   GET  /v1/me/replacement-offers                homes that chose the caller, waiting for them
 *   POST /v1/replacements/{requestId}/answer       { accept } — the chosen candidate (verified)
 *   POST /v1/replacements/{requestId}/cancel       the leaving member
 *
 * Members only; anyone else: 404. Logs carry ids and outcomes only.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CurrentReplacement,
  LinkReplacementListingRequest,
  ReplacementAnswerRequest,
  ReplacementApprovalRequest,
  ReplacementOffers,
  ReplacementRequest,
  StartReplacementRequest,
} from '@flatrimony/shared';
import { localeOf } from '../../lib/locale.js';
import { ApiError } from '../../plugins/errors.js';
import type {
  ReplacementRow,
  ReplacementsRepository,
  ReplacementStop,
} from './replacements-repository.js';

export interface ReplacementsRoutesOptions {
  repo: ReplacementsRepository;
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const RequestParams = z.object({ requestId: z.uuid() }).strict();
const writeLimit = { rateLimit: { bucket: 'replacements', limit: 30, windowMs: 60 * 60_000 } };

function stop(o: ReplacementStop): never {
  if (o.status === 'not_found')
    throw new ApiError('not_found', { title: 'This replacement request is not available' });
  if (o.status === 'not_active')
    throw new ApiError('move_in.not_active', { title: 'The stay is not active' });
  throw new ApiError('replacement.closed', { title: 'This replacement request is closed' });
}

const shown = (r: ReplacementRow): ReplacementRequest => ({
  ...r,
  candidates: r.candidates.map((c) => ({ ...c, likedAt: c.likedAt.toISOString() })),
});

export const replacementsRoutes: FastifyPluginAsyncZod<ReplacementsRoutesOptions> = async (
  app,
  opts,
) => {
  const { repo } = opts;

  app.get(
    '/stays/:stayId/replacement',
    {
      onRequest: app.requireUser,
      schema: { params: StayParams, response: { 200: CurrentReplacement } },
    },
    async (req) => {
      const r = await repo.current(req.params.stayId, req.user!.id);
      if (r === 'not_found') stop({ status: 'not_found' });
      return { data: r ? shown(r) : null };
    },
  );

  app.post(
    '/stays/:stayId/replacements',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: {
        params: StayParams,
        body: StartReplacementRequest,
        response: { 201: ReplacementRequest },
      },
    },
    async (req, reply) => {
      const out = await repo.start(req.params.stayId, req.user!.id, req.body.moveOutOn);
      if (out.status === 'exists')
        throw new ApiError('replacement.exists', {
          title: 'A replacement is already being looked for',
        });
      if (out.status === 'alone')
        throw new ApiError('replacement.alone', {
          title: 'Nobody else lives here',
          detail: 'A replacement is for when someone stays on. Move out of the stay instead.',
        });
      if (out.status === 'invalid_date')
        throw new ApiError('stay.invalid_date', {
          title: 'Pick a move-out date from today to 60 days ahead',
        });
      if (out.status !== 'ok') stop(out);
      req.log.info({ stayId: req.params.stayId, requestId: out.request.id }, 'replacement started');
      reply.code(201);
      return shown(out.request);
    },
  );

  app.put(
    '/replacements/:requestId/listing',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: {
        params: RequestParams,
        body: LinkReplacementListingRequest,
        response: { 200: ReplacementRequest },
      },
    },
    async (req) => {
      const out = await repo.linkListing(req.params.requestId, req.user!.id, req.body.listingId);
      if (out.status === 'listing')
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            { path: 'body.listingId', code: 'not_yours', message: 'Use one of your own listings' },
          ],
        });
      if (out.status !== 'ok') stop(out);
      return shown(out.request);
    },
  );

  app.post(
    '/replacements/:requestId/approvals',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: {
        params: RequestParams,
        body: ReplacementApprovalRequest,
        response: { 200: ReplacementRequest },
      },
    },
    async (req) => {
      const { candidateId, verdict } = req.body;
      const out = await repo.decide(req.params.requestId, req.user!.id, candidateId, verdict);
      if (out.status === 'not_candidate')
        throw new ApiError('not_found', { title: 'This candidate is not available' });
      if (out.status === 'candidate_busy')
        throw new ApiError('replacement.candidate_busy', {
          title: 'They are already in another stay',
          detail: 'They need to move out of it before they can join yours.',
        });
      if (out.status !== 'ok') stop(out);
      req.log.info({ requestId: req.params.requestId, verdict }, 'replacement decision');
      return shown(out.request);
    },
  );

  app.get(
    '/me/replacement-offers',
    { onRequest: app.requireUser, schema: { response: { 200: ReplacementOffers } } },
    async (req) => ({
      data: await repo.offers(req.user!.id, localeOf(req.headers['accept-language'])),
    }),
  );

  app.post(
    '/replacements/:requestId/answer',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: RequestParams, body: ReplacementAnswerRequest },
    },
    async (req, reply) => {
      const { accept } = req.body;
      const out = await repo.answer(req.params.requestId, req.user!.id, accept);
      if (out.status === 'verification_required')
        throw new ApiError('verification.required', {
          title: 'Verify to move in',
          detail: 'Everyone in a stay is verified with DigiLocker.',
        });
      if (out.status === 'busy')
        throw new ApiError('stay.already_in_stay', {
          title: 'Already in a stay',
          detail: 'You can be in one stay at a time. Leave the other stay first.',
        });
      if (out.status !== 'ok') stop(out);
      req.log.info({ requestId: req.params.requestId, accept }, 'replacement answered');
      reply.code(204);
    },
  );

  app.post(
    '/replacements/:requestId/cancel',
    { onRequest: app.requireUser, config: writeLimit, schema: { params: RequestParams } },
    async (req, reply) => {
      const out = await repo.cancel(req.params.requestId, req.user!.id);
      if (out.status !== 'ok') stop(out);
      req.log.info({ requestId: req.params.requestId }, 'replacement cancelled');
      reply.code(204);
    },
  );
};

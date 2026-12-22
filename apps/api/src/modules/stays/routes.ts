/**
 * Stays (v1.1; FR-PASS-02; docs/05 §8.16):
 *   POST /v1/stays                              { matchId, startedOn } — a verified member of a
 *                                               moving_in match starts the stay (201; 200 with the
 *                                               existing one if the match already has a stay)
 *   POST /v1/stays/{stayId}/confirm             the other member confirms → active
 *   GET  /v1/stays/current                      the caller's stay they have not left, or null
 *   POST /v1/stays/{stayId}/members/me/leave    { leftOn } — leave (a stay not yet confirmed is
 *                                               called off; a later day is a plan)
 *   DELETE /v1/stays/{stayId}/members/me/leave  stay on after all
 *   PUT, DELETE /v1/stays/{stayId}/members/{userId}/removal-vote
 *                                               agree that a housemate should be removed, or take
 *                                               it back; done once everyone else living there agrees
 *
 * Members only: anyone else gets 404. Logs carry ids and outcomes only.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CurrentReviewRound,
  ReportCreated,
  CurrentStay,
  FlagPassportItemRequest,
  LeaveStayRequest,
  MyPassport,
  ReferenceRequest,
  StartStayRequest,
  Stay,
  SubmitConfirmationsRequest,
} from '@flatrimony/shared';
import { localeOf } from '../../lib/locale.js';
import { ApiError } from '../../plugins/errors.js';
import type { StayRow, StaysRepository } from './repository.js';
import type { ReviewsRepository, ReviewWriteOutcome } from './reviews-repository.js';

export interface StaysRoutesOptions {
  repo: StaysRepository;
  reviews: ReviewsRepository;
}

const RoundParams = z.object({ roundId: z.uuid() }).strict();

function reviewStop(out: Exclude<ReviewWriteOutcome, { status: 'ok' }>): never {
  if (out.status === 'not_found')
    throw new ApiError('not_found', { title: 'This review is not available' });
  if (out.status === 'closed')
    throw new ApiError('review.closed', {
      title: 'This review has been revealed',
      detail: 'Answers can be changed only until everyone has submitted or 14 days pass.',
    });
  throw new ApiError('validation.failed', {
    title: 'Validation failed',
    errors: [{ path: out.path, code: 'invalid', message: 'Not part of this review' }],
  });
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const MemberParams = z.object({ stayId: z.uuid(), userId: z.uuid() }).strict();
const writeLimit = { rateLimit: { bucket: 'stays', limit: 20, windowMs: 60_000 } };

const notFound = () => new ApiError('not_found', { title: 'This stay is not available' });
const invalidDate = () =>
  new ApiError('stay.invalid_date', {
    title: 'Pick another date',
    detail:
      'A stay starts within 60 days either side of today; you leave on or after the day you joined.',
  });

export const shownStay = (s: StayRow): Stay => ({
  id: s.id,
  status: s.status,
  matchId: s.matchId,
  listingId: s.listingId,
  startedOn: s.startedOn,
  endedOn: s.endedOn,
  createdBy: s.createdBy,
  createdAt: s.createdAt.toISOString(),
  members: s.members,
});

export const staysRoutes: FastifyPluginAsyncZod<StaysRoutesOptions> = async (app, opts) => {
  const { repo, reviews } = opts;

  app.get(
    '/stays/current',
    { onRequest: app.requireUser, schema: { response: { 200: CurrentStay } } },
    async (req) => {
      const stay = await repo.current(req.user!.id);
      return { data: stay ? shownStay(stay) : null };
    },
  );

  app.post(
    '/stays',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { body: StartStayRequest, response: { 200: Stay, 201: Stay } },
    },
    async (req, reply) => {
      const { matchId, startedOn } = req.body;
      const out = await repo.start(req.user!.id, matchId, startedOn);
      switch (out.status) {
        case 'ok':
          req.log.info({ matchId, stayId: out.stay.id }, 'stay started');
          reply.code(201);
          return shownStay(out.stay);
        case 'exists':
          // Only a member reaches this; they see the stay that already exists.
          if (!out.stay) throw notFound();
          return shownStay(out.stay);
        case 'not_found':
          throw new ApiError('not_found', { title: 'This chat is not available' });
        case 'suspended':
          throw new ApiError('account.suspended', { title: 'Account suspended' });
        case 'verification_required':
          throw new ApiError('verification.required', {
            title: 'Verify to start a stay',
            detail: 'Stays open once both of you are verified with DigiLocker.',
          });
        case 'verification_other':
          throw new ApiError('verification.other_party_pending', {
            title: 'Waiting for them to verify',
            detail: 'Stays open once both of you are verified with DigiLocker.',
          });
        case 'not_moving_in':
          throw new ApiError('stay.not_moving_in', {
            title: 'Not Rishta pakka yet',
            detail: 'A stay starts once you both said yes after your Pehli Mulaqat.',
          });
        case 'already_in_stay':
          throw new ApiError('stay.already_in_stay', {
            title: 'Already in a stay',
            detail: 'Each of you can be in one stay at a time. Leave the other stay first.',
          });
        case 'invalid_date':
          throw invalidDate();
      }
    },
  );

  app.post(
    '/stays/:stayId/confirm',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: StayParams, response: { 200: Stay } },
    },
    async (req) => {
      const out = await repo.confirm(req.params.stayId, req.user!.id);
      if (out.status === 'not_found') throw notFound();
      if (out.status === 'not_pending')
        throw new ApiError('stay.not_pending', { title: 'This stay is no longer waiting' });
      req.log.info({ stayId: req.params.stayId, status: out.stay.status }, 'stay confirmed');
      return shownStay(out.stay);
    },
  );

  app.post(
    '/stays/:stayId/members/me/leave',
    {
      onRequest: app.requireUser,
      config: { ...writeLimit, whileSuspended: true },
      schema: { params: StayParams, body: LeaveStayRequest, response: { 200: CurrentStay } },
    },
    async (req) => {
      const out = await repo.leave(req.params.stayId, req.user!.id, req.body.leftOn);
      if (out.status === 'not_found') throw notFound();
      if (out.status === 'invalid_date') throw invalidDate();
      req.log.info(
        { stayId: req.params.stayId, status: out.stay?.status ?? 'called_off' },
        'stay left',
      );
      return { data: out.stay ? shownStay(out.stay) : null };
    },
  );

  app.delete(
    '/stays/:stayId/members/me/leave',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: StayParams, response: { 200: Stay } },
    },
    async (req) => {
      const out = await repo.stayOn(req.params.stayId, req.user!.id);
      if (out.status === 'not_found') throw notFound();
      if (out.status === 'replaced')
        throw new ApiError('replacement.closed', {
          title: 'Someone is taking the room',
          detail: 'Your replacement has agreed to move in, so the move-out day stays.',
        });
      req.log.info({ stayId: req.params.stayId }, 'move-out taken back');
      return shownStay(out.stay);
    },
  );

  for (const method of ['PUT', 'DELETE'] as const)
    app.route({
      method,
      url: '/stays/:stayId/members/:userId/removal-vote',
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: MemberParams, response: { 200: Stay } },
      handler: async (req) => {
        const { stayId, userId } = req.params;
        const out = await repo.voteRemoval(stayId, req.user!.id, userId, method === 'PUT');
        if (out.status === 'not_found') throw notFound();
        if (out.status === 'too_few')
          throw new ApiError('stay.removal_too_few', {
            title: 'Two people need to agree',
            detail:
              'With only the two of you there, move out of the stay instead: it ends for both.',
          });
        req.log.info({ stayId, agree: method === 'PUT', removed: out.removed }, 'removal vote');
        return shownStay(out.stay);
      },
    });

  // Review rounds (FR-PASS-03, 04).
  app.get(
    '/review-rounds/current',
    { onRequest: app.requireUser, schema: { response: { 200: CurrentReviewRound } } },
    async (req) => {
      const round = await reviews.current(req.user!.id, localeOf(req.headers['accept-language']));
      return { data: round ? { ...round, revealAt: round.revealAt.toISOString() } : null };
    },
  );

  app.post(
    '/review-rounds/:roundId/habit-confirmations',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: RoundParams, body: SubmitConfirmationsRequest },
    },
    async (req, reply) => {
      const out = await reviews.submitConfirmations(
        req.params.roundId,
        req.user!.id,
        req.body.confirmations,
      );
      if (out.status !== 'ok') reviewStop(out);
      req.log.info(
        {
          roundId: req.params.roundId,
          count: req.body.confirmations.length,
          revealed: out.revealed,
        },
        'review submitted',
      );
      reply.code(204);
    },
  );

  app.post(
    '/review-rounds/:roundId/references',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: RoundParams, body: ReferenceRequest },
    },
    async (req, reply) => {
      const out = await reviews.writeReference(
        req.params.roundId,
        req.user!.id,
        req.body.toUserId,
        req.body.body,
      );
      if (out.status !== 'ok') reviewStop(out);
      req.log.info({ roundId: req.params.roundId }, 'reference written');
      reply.code(204);
    },
  );

  // The member's own Passport items and flags (FR-PASS-06).
  app.get(
    '/me/passport',
    { onRequest: app.requireUser, schema: { response: { 200: MyPassport } } },
    async (req) => ({
      items: await reviews.myItems(req.user!.id, localeOf(req.headers['accept-language'])),
    }),
  );

  app.post(
    '/passport/items/:itemId/flag',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'passport-flags', limit: 10, windowMs: 86_400_000 } },
      schema: {
        params: z.object({ itemId: z.uuid() }).strict(),
        body: FlagPassportItemRequest,
        response: { 200: ReportCreated, 201: ReportCreated },
      },
    },
    async (req, reply) => {
      const out = await reviews.flag(
        req.user!.id,
        req.params.itemId,
        req.body.reason,
        req.body.details,
      );
      if (out.status === 'not_found')
        throw new ApiError('not_found', { title: 'This item is not available' });
      req.log.info(
        {
          reportId: out.reportId,
          targetType: 'reference',
          created: out.created,
          // Abusive goes in as harassment: a new one alerts like any safety report (docs/03 §13.3).
          ...(req.body.reason === 'abusive' && out.created ? { event: 'safety.report' } : {}),
        },
        'passport item flagged',
      );
      if (out.created) reply.code(201);
      return { reportId: out.reportId };
    },
  );
};

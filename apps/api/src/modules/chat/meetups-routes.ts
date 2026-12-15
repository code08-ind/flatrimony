/**
 * Pehli Mulaqat (T5.5; FR-MEET-01..03; docs/05 §8.9, §8.11):
 *   GET  /v1/matches/{matchId}/meetups      the match's meet-ups, newest first
 *   GET  /v1/meetups/upcoming               the caller's meet-ups still ahead, soonest first
 *   POST /v1/matches/{matchId}/meetups      propose { startsAt, placeName, placeLocation?, isFlatVisit }
 *   POST /v1/meetups/{meetupId}/respond     { response: accept | decline } (the other member)
 *   POST /v1/meetups/{meetupId}/cancel      either member, before it starts
 *   GET  /v1/matches/{matchId}/decision     is "Still interested?" open; the caller's own answer
 *   POST /v1/matches/{matchId}/decision     { stillInterested } (Idempotency-Key; private)
 *
 * Members only (404 otherwise, and with a block either way); writing needs an open match and both
 * members verified, like a message. A place name goes through the chat's content checks (contact
 * details are hidden). Logs carry ids and outcomes only.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  checkMessage,
  DecisionRequest,
  DecisionState,
  LIMITS,
  Meetup,
  MEETUP_LIMITS,
  MeetupList,
  ProposeMeetupRequest,
  RespondMeetupRequest,
} from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { GateStop, MeetupRow, MeetupsRepository } from './meetups-repository.js';

export interface MeetupsRoutesOptions {
  repo: MeetupsRepository;
  now?: () => number;
}

const MatchParams = z.object({ matchId: z.uuid() }).strict();
const MeetupParams = z.object({ meetupId: z.uuid() }).strict();
const writeLimit = { rateLimit: { bucket: 'meetups', limit: 20, windowMs: 60_000 } };

const notFound = () => new ApiError('not_found', { title: 'This chat is not available' });

function stopped(o: GateStop): never {
  switch (o.status) {
    case 'not_found':
      throw notFound();
    case 'closed':
      throw new ApiError('match.closed', { title: 'This chat has ended' });
    case 'suspended':
      throw new ApiError('account.suspended', { title: 'Account suspended' });
    case 'verification_required':
      throw new ApiError('verification.required', {
        title: 'Verify to plan a meet-up',
        detail: 'Meet-ups open once both of you are verified with DigiLocker.',
      });
    case 'verification_other':
      throw new ApiError('verification.other_party_pending', {
        title: 'Waiting for them to verify',
        detail: 'Meet-ups open once both of you are verified with DigiLocker.',
      });
  }
}

const shown = (m: MeetupRow): Meetup => ({
  id: m.id,
  matchId: m.matchId,
  proposedBy: m.proposedBy,
  startsAt: m.startsAt.toISOString(),
  placeName: m.placeName,
  placeLocation: m.placeLocation,
  isFlatVisit: m.isFlatVisit,
  status: m.status,
  respondedBy: m.respondedBy,
  respondedAt: m.respondedAt?.toISOString() ?? null,
  checkedInBy: m.checkedInBy,
  createdAt: m.createdAt.toISOString(),
});

export const meetupsRoutes: FastifyPluginAsyncZod<MeetupsRoutesOptions> = async (app, opts) => {
  const { repo } = opts;
  const now = opts.now ?? Date.now;

  app.get(
    '/matches/:matchId/meetups',
    { onRequest: app.requireUser, schema: { params: MatchParams, response: { 200: MeetupList } } },
    async (req) => {
      const rows = await repo.list(req.params.matchId, req.user!.id);
      if (!rows) throw notFound();
      return { data: rows.map(shown) };
    },
  );

  // The Rishtas tab's "Upcoming Pehli Mulaqat" (docs/06 §8.9): every Rishta's at once.
  app.get(
    '/meetups/upcoming',
    { onRequest: app.requireUser, schema: { response: { 200: MeetupList } } },
    async (req) => ({ data: (await repo.upcoming(req.user!.id)).map(shown) }),
  );

  app.post(
    '/matches/:matchId/meetups',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: MatchParams, body: ProposeMeetupRequest, response: { 201: Meetup } },
    },
    async (req, reply) => {
      const { startsAt, placeName, placeLocation, isFlatVisit } = req.body;
      const at = new Date(startsAt);
      const lead = at.getTime() - now();
      if (
        lead < MEETUP_LIMITS.minLeadMinutes * 60_000 ||
        lead > MEETUP_LIMITS.maxAheadDays * 24 * 60 * 60_000
      )
        throw new ApiError('meetup.invalid_time', {
          title: 'Pick a time at least an hour ahead and within 30 days',
        });
      const b = LIMITS.ncrBounds;
      const invalid = (path: string, code: string, message: string) =>
        new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [{ path, code, message }],
        });
      if (isFlatVisit && placeLocation)
        throw invalid('body.placeLocation', 'flat_visit_point', 'A flat visit has no point');
      if (
        placeLocation &&
        (placeLocation.lat < b.minLat ||
          placeLocation.lat > b.maxLat ||
          placeLocation.lng < b.minLng ||
          placeLocation.lng > b.maxLng)
      )
        throw invalid('body.placeLocation', 'outside_ncr', 'Pick a place in Delhi NCR');
      // A place name is one line of visible text (the database's display-text rule): no line breaks,
      // tabs, invisible or direction-control characters, and not only blank-looking ones.
      if (
        /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(placeName) ||
        ![...placeName].some(
          (ch) =>
            /[\p{L}\p{N}\p{S}\p{P}]/u.test(ch) &&
            ![0x115f, 0x1160, 0x3164, 0xffa0, 0x2800].includes(ch.codePointAt(0)!),
        )
      )
        throw invalid('body.placeName', 'invalid', 'Write the place on one line');
      // The place name is free text the other member reads: contact details are hidden, as in chat.
      const name = checkMessage(placeName, { early: true }).body;
      const outcome = await repo.propose(req.params.matchId, req.user!.id, {
        startsAt: at,
        placeName: name,
        placeLocation: placeLocation ?? null,
        isFlatVisit,
      });
      if (outcome.status === 'ok') {
        req.log.info(
          { matchId: req.params.matchId, meetupId: outcome.meetup.id },
          'meetup proposed',
        );
        reply.code(201);
        return shown(outcome.meetup);
      }
      if (outcome.status === 'active_exists')
        throw new ApiError('meetup.active_exists', {
          title: 'There is already a meet-up planned',
          detail: 'Answer or cancel it first.',
        });
      if (outcome.status === 'not_room')
        throw invalid('body.isFlatVisit', 'not_room_match', 'Flat visits are for room matches');
      if (outcome.status === 'not_open') throw notFound();
      stopped(outcome);
    },
  );

  for (const [path, run] of [
    [
      '/meetups/:meetupId/respond',
      (id: string, user: string, body: unknown) =>
        repo.respond(id, user, (body as { response: 'accept' | 'decline' }).response === 'accept'),
    ],
    ['/meetups/:meetupId/cancel', (id: string, user: string) => repo.cancel(id, user)],
    // FR-SAFE-05: "I'm here" at the meeting (from 30 minutes before to 3 hours after the start).
    ['/meetups/:meetupId/check-in', (id: string, user: string) => repo.checkIn(id, user)],
  ] as const) {
    app.post(
      path,
      {
        onRequest: app.requireUser,
        config: writeLimit,
        schema: {
          params: MeetupParams,
          ...(path.endsWith('respond') ? { body: RespondMeetupRequest } : {}),
          response: { 200: Meetup },
        },
      },
      async (req) => {
        const outcome = await run(req.params.meetupId, req.user!.id, req.body);
        if (outcome.status === 'ok') {
          req.log.info(
            { meetupId: req.params.meetupId, status: outcome.meetup.status },
            'meetup changed',
          );
          return shown(outcome.meetup);
        }
        if (outcome.status === 'not_open' && path.endsWith('check-in'))
          throw new ApiError('meetup.check_in_closed', {
            title: 'Check-in is not open',
            detail:
              'Check in from 30 minutes before an accepted meet-up until 3 hours after it starts.',
          });
        if (outcome.status === 'not_open')
          throw new ApiError('conflict', {
            title: 'This meet-up cannot be changed now',
            detail: 'It was answered already, has started, or is yours to wait on.',
          });
        if (outcome.status === 'active_exists' || outcome.status === 'not_room') throw notFound();
        stopped(outcome);
      },
    );
  }

  app.get(
    '/matches/:matchId/decision',
    {
      onRequest: app.requireUser,
      schema: { params: MatchParams, response: { 200: DecisionState } },
    },
    async (req) => {
      const state = await repo.decisionState(req.params.matchId, req.user!.id);
      if (!state) throw notFound();
      return state;
    },
  );

  app.post(
    '/matches/:matchId/decision',
    {
      onRequest: app.requireUser,
      config: { idempotent: true, ...writeLimit },
      schema: {
        params: MatchParams,
        body: DecisionRequest,
        response: { 200: DecisionState, 201: DecisionState },
      },
    },
    async (req, reply) => {
      const outcome = await repo.decide(req.params.matchId, req.user!.id, req.body.stillInterested);
      if (outcome.status === 'ok') {
        req.log.info(
          { matchId: req.params.matchId, created: outcome.created },
          'decision recorded',
        );
        reply.code(outcome.created ? 201 : 200);
        // The caller's own answer only; a closed match has no open question any more.
        return { open: outcome.result === 'waiting', mine: req.body.stillInterested };
      }
      if (outcome.status === 'not_open')
        throw new ApiError('match.decision_not_open', {
          title: 'Meet first',
          detail: 'You can answer after your Pehli Mulaqat.',
        });
      if (outcome.status === 'answered')
        throw new ApiError('conflict', { title: 'You have answered already' });
      stopped(outcome);
    },
  );
};

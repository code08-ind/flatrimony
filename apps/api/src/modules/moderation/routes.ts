/**
 * Reports, blocks and unmatching (T5.8; FR-CHAT-06, 07, FR-ADM-05; docs/05 §8.13, §8.8):
 *   POST   /v1/reports                  report a member, a listing or a message (Idempotency-Key)
 *   GET    /v1/me/reports               the member's own reports and how they ended
 *   POST   /v1/blocks                   block a member: hidden both ways, any match closed
 *   DELETE /v1/blocks/{userId}          unblock (the match stays closed)
 *   GET    /v1/me/blocks                blocked members
 *   POST   /v1/matches/{matchId}/unmatch end a match: the chat ends for both
 *
 * Anything the member could not have come across is 404 (never 403). Logs carry ids, reasons and
 * outcomes, never a report's details.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  BlockList,
  BlockRequest,
  CreateReportRequest,
  MyReportList,
  RATE_LIMITS,
  reportPriority,
  ReportCreated,
} from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { ModerationRepository } from './repository.js';

export interface ModerationRoutesOptions {
  repo: ModerationRepository;
}

const UserParams = z.object({ userId: z.uuid() }).strict();
const MatchParams = z.object({ matchId: z.uuid() }).strict();

export const moderationRoutes: FastifyPluginAsyncZod<ModerationRoutesOptions> = async (
  app,
  opts,
) => {
  const { repo } = opts;

  app.post(
    '/reports',
    {
      onRequest: app.requireUser,
      config: {
        idempotent: true,
        rateLimit: { bucket: 'reports', ...RATE_LIMITS.reports },
      },
      schema: { body: CreateReportRequest, response: { 200: ReportCreated, 201: ReportCreated } },
    },
    async (req, reply) => {
      const out = await repo.report(req.user!.id, req.body);
      if (out.status === 'not_found') throw new ApiError('not_found', { title: 'Not found' });
      const priority = reportPriority(req.body.reason);
      req.log.info(
        {
          reportId: out.reportId,
          targetType: req.body.targetType,
          reason: req.body.reason,
          priority,
          created: out.created,
          escalated: out.escalated,
          // A new safety report (harassment, threats; 2-hour SLA), or an open report moved up to
          // safety priority, alerts the founder (docs/03 §13.3).
          ...(priority === 1 && (out.created || out.escalated) ? { event: 'safety.report' } : {}),
        },
        'report',
      );
      reply.code(out.created ? 201 : 200);
      return { reportId: out.reportId };
    },
  );

  app.get(
    '/me/reports',
    { onRequest: app.requireUser, schema: { response: { 200: MyReportList } } },
    async (req) => ({ data: await repo.myReports(req.user!.id) }),
  );

  app.post(
    '/blocks',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'blocks', limit: 30, windowMs: 60 * 60_000 } },
      schema: { body: BlockRequest },
    },
    async (req, reply) => {
      const out = await repo.block(req.user!.id, req.body.userId);
      if (out.status === 'not_found') throw new ApiError('not_found', { title: 'Not found' });
      req.log.info({ created: out.created }, 'block');
      return reply.code(out.created ? 201 : 200).send({ blocked: true });
    },
  );

  app.delete(
    '/blocks/:userId',
    { onRequest: app.requireUser, schema: { params: UserParams } },
    async (req, reply) => {
      if (!(await repo.unblock(req.user!.id, req.params.userId)))
        throw new ApiError('not_found', { title: 'Not blocked' });
      return reply.code(204).send();
    },
  );

  app.get(
    '/me/blocks',
    { onRequest: app.requireUser, schema: { response: { 200: BlockList } } },
    async (req) => ({
      data: (await repo.blocks(req.user!.id)).map((b) => ({
        userId: b.userId,
        displayName: b.displayName,
        blockedAt: b.blockedAt.toISOString(),
      })),
    }),
  );

  app.post(
    '/matches/:matchId/unmatch',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'unmatch', limit: 30, windowMs: 60 * 60_000 } },
      schema: { params: MatchParams },
    },
    async (req) => {
      const out = await repo.unmatch(req.params.matchId, req.user!.id);
      if (out.status === 'not_found')
        throw new ApiError('not_found', { title: 'This chat is not available' });
      req.log.info({ matchId: req.params.matchId, closedNow: out.closedNow }, 'unmatch');
      return { status: 'closed' as const };
    },
  );
};

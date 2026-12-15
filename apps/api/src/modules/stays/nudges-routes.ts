/**
 * Anonymous nudges (v1.2; FR-HOME-03; docs/05 §8.20):
 *   GET  /v1/stays/{stayId}/nudges   the latest nudges to the home, and how many the caller has left
 *   POST /v1/stays/{stayId}/nudges   send one ({ template }); 3 a day per member
 *
 * Never logs or returns who sent a nudge.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Nudges, SendNudgeRequest } from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { NudgesRepository, NudgeStop } from './nudges-repository.js';

export interface NudgesRoutesOptions {
  repo: NudgesRepository;
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const Sent = z.object({ leftToday: z.number().int().min(0) }).strict();

function stop(o: NudgeStop): never {
  if (o.status === 'not_found')
    throw new ApiError('not_found', { title: 'This stay is not available' });
  throw new ApiError('move_in.not_active', {
    title: 'The stay is not active',
    detail: 'Nudges go to the people you live with.',
  });
}

export const nudgesRoutes: FastifyPluginAsyncZod<NudgesRoutesOptions> = async (app, opts) => {
  const { repo } = opts;

  app.get(
    '/stays/:stayId/nudges',
    { onRequest: app.requireUser, schema: { params: StayParams, response: { 200: Nudges } } },
    async (req) => {
      const out = await repo.list(req.params.stayId, req.user!.id);
      if (!out) stop({ status: 'not_found' });
      return {
        data: out.nudges.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() })),
        leftToday: out.leftToday,
      };
    },
  );

  app.post(
    '/stays/:stayId/nudges',
    {
      onRequest: app.requireUser,
      schema: { params: StayParams, body: SendNudgeRequest, response: { 201: Sent } },
    },
    async (req, reply) => {
      const out = await repo.send(req.params.stayId, req.user!.id, req.body.template);
      if (out.status === 'limit')
        throw new ApiError('nudge.daily_limit', {
          title: 'You have sent 3 nudges today',
          detail: 'You can send more tomorrow.',
        });
      if (out.status !== 'ok') stop(out);
      // Ids and counts only: never the sender with the nudge.
      req.log.info({ stayId: req.params.stayId, told: out.told }, 'nudge sent');
      return reply.code(201).send({ leftToday: out.leftToday });
    },
  );
};

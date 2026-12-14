/**
 * The chore rota (v1.2; FR-HOME-01; docs/05 §8.20):
 *   GET    /v1/stays/{stayId}/chores       the active chores (any member of the stay)
 *   POST   /v1/stays/{stayId}/chores       add one (a member living there)
 *   PATCH  /v1/chores/{choreId}            change it (a new rotation starts with its first member)
 *   DELETE /v1/chores/{choreId}            stop it
 *   POST   /v1/chores/{choreId}/complete   done, by whoever's turn it is
 *   POST   /v1/chores/{choreId}/skip       skip: that member moves to the end of the rotation
 *
 * Titles are short free text: contact details in them are hidden. Logs carry ids only.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  checkMessage,
  Chore,
  Chores,
  ChoreTurnRequest,
  CreateChoreRequest,
  UpdateChoreRequest,
} from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { ChoreRow, ChoresRepository, ChoreStop } from './chores-repository.js';

export interface ChoresRoutesOptions {
  repo: ChoresRepository;
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const ChoreParams = z.object({ choreId: z.uuid() }).strict();
const writeLimit = { rateLimit: { bucket: 'chores', limit: 120, windowMs: 60 * 60_000 } };

function stop(o: ChoreStop): never {
  if (o.status === 'not_found')
    throw new ApiError('not_found', { title: 'This chore is not available' });
  if (o.status === 'not_active')
    throw new ApiError('move_in.not_active', {
      title: 'The stay is not active',
      detail: 'Chores are shared while you live there.',
    });
  if (o.status === 'invalid_date')
    throw new ApiError('stay.invalid_date', {
      title: 'Pick a day from yesterday to 60 days ahead',
    });
  throw new ApiError('validation.failed', {
    title: 'Validation failed',
    errors: [
      {
        path: `body.rotation.${o.index}`,
        code: 'not_member',
        message: 'Everyone in the rotation lives there',
      },
    ],
  });
}

const shown = (c: ChoreRow): Chore => ({
  ...c,
  last: c.last ? { ...c.last, at: c.last.at.toISOString() } : null,
});

const clean = (title: string) => checkMessage(title, { early: true }).body;

export const choresRoutes: FastifyPluginAsyncZod<ChoresRoutesOptions> = async (app, opts) => {
  const { repo } = opts;

  app.get(
    '/stays/:stayId/chores',
    { onRequest: app.requireUser, schema: { params: StayParams, response: { 200: Chores } } },
    async (req) => {
      const list = await repo.list(req.params.stayId, req.user!.id);
      if (!list) stop({ status: 'not_found' });
      return { data: list.map(shown) };
    },
  );

  app.post(
    '/stays/:stayId/chores',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: StayParams, body: CreateChoreRequest, response: { 201: Chore } },
    },
    async (req, reply) => {
      const out = await repo.create(req.params.stayId, req.user!.id, {
        ...req.body,
        title: clean(req.body.title),
      });
      if (out.status === 'too_many')
        throw new ApiError('chore.too_many', { title: 'A home can share up to 30 chores' });
      if (out.status !== 'ok') stop(out);
      req.log.info({ stayId: req.params.stayId, choreId: out.chore.id }, 'chore added');
      return reply.code(201).send(shown(out.chore));
    },
  );

  app.patch(
    '/chores/:choreId',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: ChoreParams, body: UpdateChoreRequest, response: { 200: Chore } },
    },
    async (req) => {
      const fields = req.body.title ? { ...req.body, title: clean(req.body.title) } : req.body;
      const out = await repo.update(req.params.choreId, req.user!.id, fields);
      if (out.status !== 'ok') stop(out);
      return shown(out.chore);
    },
  );

  app.delete(
    '/chores/:choreId',
    { onRequest: app.requireUser, config: writeLimit, schema: { params: ChoreParams } },
    async (req, reply) => {
      const out = await repo.remove(req.params.choreId, req.user!.id);
      if (out.status !== 'ok') stop(out);
      return reply.code(204).send();
    },
  );

  for (const action of ['complete', 'skip'] as const)
    app.post(
      `/chores/:choreId/${action}`,
      {
        onRequest: app.requireUser,
        config: writeLimit,
        schema: { params: ChoreParams, body: ChoreTurnRequest, response: { 200: Chore } },
      },
      async (req) => {
        const out = await repo.turn(req.params.choreId, req.user!.id, req.body.dueOn, action);
        if (out.status === 'not_your_turn')
          throw new ApiError('chore.not_your_turn', { title: "It is someone else's turn" });
        if (out.status === 'not_due')
          throw new ApiError('chore.not_due', {
            title: 'This turn has moved on',
            detail: 'Someone already did or skipped it. Reload to see whose turn it is.',
          });
        if (out.status === 'no_one_else')
          throw new ApiError('chore.no_one_else', {
            title: 'Nobody else is in the rotation',
            detail: 'Add someone to the rotation, or mark it done.',
          });
        if (out.status !== 'ok') stop(out);
        return shown(out.chore);
      },
    );
};

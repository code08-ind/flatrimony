/**
 * The home chat (FR-CHAT-10, P2; docs/05 §8.20):
 *   GET  /v1/stays/{stayId}/chat?cursor=&limit=   newest first, since the caller joined
 *   POST /v1/stays/{stayId}/chat                  send { clientId, body } (Idempotency-Key)
 *
 * Only members living in the stay now (404 for anyone else, so a stay's existence is not learnt);
 * writing needs the stay active. Everyone else living there is told (one unread notice each).
 * Logs carry ids only, never message text.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HomeChatPage, HomeMessage, RATE_LIMITS, SendHomeMessageRequest } from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { HomeChatRepository, HomeMessageRow } from './home-chat-repository.js';

export interface HomeChatRoutesOptions {
  repo: HomeChatRepository;
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const PageQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(50),
    cursor: z.string().max(200).optional(),
  })
  .strict();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
// Direction overrides reorder what the reader sees (a spoofing trick): never stored.
const BIDI_OVERRIDE = /[\u202a-\u202e\u2066-\u2069]/u;

const notFound = () => new ApiError('not_found', { title: 'This stay is not available' });
const badCursor = () =>
  new ApiError('validation.failed', {
    title: 'Validation failed',
    errors: [{ path: 'query.cursor', code: 'invalid', message: 'Unknown cursor' }],
  });

export const homeChatRoutes: FastifyPluginAsyncZod<HomeChatRoutesOptions> = async (app, opts) => {
  const { repo } = opts;

  const shown = (r: HomeMessageRow, callerId: string): HomeMessage => ({
    id: r.id,
    senderId: r.senderId,
    senderName: r.senderName,
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    clientId: r.senderId === callerId ? r.clientId : null,
  });

  app.get(
    '/stays/:stayId/chat',
    {
      onRequest: app.requireUser,
      schema: { params: StayParams, querystring: PageQuery, response: { 200: HomeChatPage } },
    },
    async (req) => {
      const callerId = req.user!.id;
      const { limit, cursor } = req.query;
      let before: { at: string; id: string } | undefined;
      if (cursor) {
        const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
        if (!at || !id || !STAMP.test(at) || !UUID.test(id)) throw badCursor();
        before = { at, id };
      }
      const rows = await repo.list(req.params.stayId, callerId, {
        limit: limit + 1,
        ...(before ? { before } : {}),
      });
      if (!rows) throw notFound();
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const hasMore = rows.length > limit;
      return {
        data: page.map((r) => shown(r, callerId)),
        page: {
          hasMore,
          nextCursor:
            hasMore && last
              ? Buffer.from(`${last.cursorAt}|${last.id}`).toString('base64url')
              : null,
        },
      };
    },
  );

  app.post(
    '/stays/:stayId/chat',
    {
      onRequest: app.requireUser,
      config: {
        idempotent: true,
        rateLimit: { bucket: 'home_chat', ...RATE_LIMITS.messages },
      },
      schema: {
        params: StayParams,
        body: SendHomeMessageRequest,
        response: { 200: HomeMessage, 201: HomeMessage },
      },
    },
    async (req, reply) => {
      const callerId = req.user!.id;
      const body = req.body.body;
      if (BIDI_OVERRIDE.test(body))
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            { path: 'body.body', code: 'invalid', message: 'Remove text direction controls' },
          ],
        });
      let out;
      try {
        out = await repo.send(req.params.stayId, callerId, req.body.clientId, body);
      } catch (err) {
        // The database refuses text with nothing visible (only invisible characters).
        if ((err as { code?: string }).code === '23514')
          throw new ApiError('validation.failed', {
            title: 'Validation failed',
            errors: [{ path: 'body.body', code: 'too_small', message: 'Write something first' }],
          });
        throw err;
      }
      if (out.status === 'not_found') throw notFound();
      if (out.status === 'not_active')
        throw new ApiError('move_in.not_active', {
          title: 'The stay is not active',
          detail: 'The home chat is for the people you live with.',
        });
      if (out.status === 'client_id_reused')
        throw new ApiError('idempotency.key_reused', {
          title: 'This message id was already used',
          detail: 'Send the new message with a new clientId.',
        });
      req.log.info(
        { stayId: req.params.stayId, messageId: out.message.id, created: out.created },
        'home message sent',
      );
      reply.code(out.created ? 201 : 200);
      return shown(out.message, callerId);
    },
  );
};

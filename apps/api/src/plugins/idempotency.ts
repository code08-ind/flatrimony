/**
 * Idempotency-Key handling (docs/05 §6.1) for routes with `config.idempotent: true`.
 *
 * - The header is required and must be a UUID; keys are scoped per user.
 * - First request: the key is claimed, the handler runs, and the response (non-5xx) is stored
 *   for 24 h. A 5xx or an aborted request releases the key so the client can retry.
 * - Retry with the same key and the same request: the stored response is replayed with
 *   `Idempotent-Replayed: true`; the handler does not run again.
 * - Same key, different request: 409 `idempotency.key_reused`.
 * - Same key while the first request is still running: 409 `conflict`. A first request that never
 *   finished (the server crashed or was stopped) holds the key for a minute at most; then the
 *   same request runs again. It may have done its work before the crash, so idempotent handlers
 *   must also be safe to repeat (a unique client id, one active proposal, one open report).
 *
 * Idempotent routes must also use `preHandler: app.requireUser`; this plugin's check runs
 * after the route's own preHandlers.
 */
import { createHash } from 'node:crypto';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preHandlerAsyncHookHandler,
} from 'fastify';
import fp from 'fastify-plugin';
import { HEADERS } from '@flatrimony/shared';
import { ApiError } from './errors.js';
import type { IdempotencyStore } from '../lib/stores.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * `true`: the header is required. `'optional'`: replayed when given, but never refused without
     * one (SOS: a client that forgot the header must still get through).
     */
    idempotent?: boolean | 'optional';
  }
  interface FastifyRequest {
    /** This request's claim: the key's scope and when it was claimed (names the claim). */
    idempotencyClaim?: { scope: string; at: number };
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** As long as the apps wait for an answer (REQUEST_TIMEOUT_MS in packages/client). */
const OPTIONAL_WAIT_MS = 15_000;

export interface IdempotencyOptions {
  store: IdempotencyStore;
  now?: () => number;
}

function requestHash(req: FastifyRequest): string {
  return createHash('sha256')
    .update(req.method)
    .update('\n')
    .update(req.url)
    .update('\n')
    .update(JSON.stringify(req.body ?? null))
    .digest('hex');
}

export const idempotencyPlugin = fp<IdempotencyOptions>(
  async (app: FastifyInstance, { store, now = Date.now }) => {
    const check: preHandlerAsyncHookHandler = async (req: FastifyRequest, reply: FastifyReply) => {
      const key = req.headers[HEADERS.idempotencyKey];
      const optional = req.routeOptions.config.idempotent === 'optional';
      // Optional (SOS): a missing or malformed key runs the request without a replay record.
      if (optional && (typeof key !== 'string' || !UUID.test(key))) return;
      if (typeof key !== 'string' || !UUID.test(key)) {
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            {
              path: 'header.idempotency-key',
              code: 'required',
              message: 'A UUID Idempotency-Key header is required',
            },
          ],
        });
      }
      if (!req.user) throw new ApiError('auth.unauthenticated', { title: 'Sign in required' });

      const scope = `${req.user.id}:${key.toLowerCase()}`;
      const hash = requestHash(req);
      const at = now();
      let existing: Awaited<ReturnType<IdempotencyStore['begin']>>;
      try {
        existing = await store.begin(scope, hash, at);
      } catch (err) {
        // Optional (SOS): the key store being down never stops the request.
        if (optional) {
          req.log.warn(
            { err: (err as Error).name },
            'idempotency store unavailable; running without',
          );
          return;
        }
        throw err;
      }

      if (!existing) {
        req.idempotencyClaim = { scope, at }; // claimed: the handler runs and onSend stores the result
        return;
      }
      if (existing.requestHash !== hash) {
        throw new ApiError('idempotency.key_reused', {
          title: 'Idempotency key already used for a different request',
        });
      }
      if (existing.state === 'in_flight') {
        // Optional (SOS): once the app itself has given up waiting, the first try may have died with
        // its server. Somebody in danger is never told to wait: the request runs without a record.
        if (optional && at - existing.createdAt >= OPTIONAL_WAIT_MS) return;
        throw new ApiError('conflict', { title: 'The original request is still being processed' });
      }
      reply.header(HEADERS.idempotentReplayed, 'true');
      if (existing.response.contentType) reply.type(existing.response.contentType);
      return reply.code(existing.response.statusCode).send(existing.response.body);
    };

    app.addHook('onRoute', (route) => {
      if (!route.config?.idempotent) return;
      const own = route.preHandler
        ? Array.isArray(route.preHandler)
          ? route.preHandler
          : [route.preHandler]
        : [];
      route.preHandler = [...own, check];
    });

    app.addHook('onSend', async (req, reply, payload) => {
      const claim = req.idempotencyClaim;
      if (!claim) return payload;
      req.idempotencyClaim = undefined;
      if (reply.statusCode >= 500 || typeof payload !== 'string') {
        await store.release(claim.scope, claim.at);
        return payload;
      }
      const contentType = reply.getHeader('content-type');
      const record = store.complete(claim.scope, claim.at, {
        statusCode: reply.statusCode,
        contentType: typeof contentType === 'string' ? contentType : undefined,
        body: payload,
      });
      // Optional (SOS): the answer goes out even if it could not be recorded for replays.
      if (req.routeOptions.config.idempotent === 'optional')
        await record.catch((err: Error) =>
          req.log.warn({ err: err.name }, 'idempotency record not stored'),
        );
      else await record;
      return payload;
    });

    // Client went away before a response was sent: free the key.
    app.addHook('onRequestAbort', async (req) => {
      const claim = req.idempotencyClaim;
      if (claim) await store.release(claim.scope, claim.at);
    });
  },
);

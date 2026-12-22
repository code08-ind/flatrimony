/**
 * docs/05 §3, rule 2: a suspended member reads but cannot write. For groups of routes whose
 * repositories do not check it themselves (a home's shared tools). Leaving a home and removing one's
 * own things stay possible: a suspension must not keep anyone in a home, or their data in it.
 */
import type { FastifyInstance } from 'fastify';
import { ApiError } from './errors.js';

/** The end of the member's suspension, or null. */
export type SuspendedUntil = (userId: string) => Promise<string | null>;

declare module 'fastify' {
  interface FastifyContextConfig {
    /** A write a suspended member may still make. */
    whileSuspended?: boolean;
  }
}

export function refuseSuspendedWrites(app: FastifyInstance, suspendedUntil: SuspendedUntil) {
  app.addHook('preHandler', async (req) => {
    if (!req.user || ['GET', 'HEAD', 'DELETE'].includes(req.method)) return;
    if (req.routeOptions.config.whileSuspended) return;
    const until = await suspendedUntil(req.user.id);
    if (until)
      throw new ApiError('account.suspended', {
        title: 'Account suspended',
        suspendedUntil: until,
      });
  });
}

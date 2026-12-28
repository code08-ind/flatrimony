/** Health and public config/reference endpoints (docs/05 §8.1). */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { HealthResponse, PublicConfig, ReadyResponse, ReferenceData } from '@flatrimony/shared';
import type { SystemRepository } from './repository.js';

export interface SystemRoutesOptions {
  repo: SystemRepository;
}

export interface V1SystemRoutesOptions extends SystemRoutesOptions {
  /** Whether a selfie check provider is set up (FR-VER-04): the apps hide the check otherwise. */
  selfieCheck: boolean;
  /** Whether accounts have phone numbers to share (SMS_PROVIDER other than none). */
  phoneNumbers: boolean;
}

export const healthRoutes: FastifyPluginAsyncZod<SystemRoutesOptions> = async (app, { repo }) => {
  app.get(
    '/healthz',
    { config: { rateLimit: false }, schema: { response: { 200: HealthResponse } } },
    async () => ({
      status: 'ok' as const,
    }),
  );

  app.get(
    '/readyz',
    {
      config: { rateLimit: false },
      schema: { response: { 200: ReadyResponse, 503: ReadyResponse } },
    },
    async (_req, reply) => {
      const db = await repo.ping();
      const body = {
        status: db.ok ? ('ready' as const) : ('not_ready' as const),
        checks: {
          database: db.ok ? ('ok' as const) : db.skipped ? ('skipped' as const) : ('fail' as const),
        },
        ...(db.migrationVersion ? { migrationVersion: db.migrationVersion } : {}),
      };
      return reply.status(db.ok || db.skipped ? 200 : 503).send(body);
    },
  );
};

export const v1SystemRoutes: FastifyPluginAsyncZod<V1SystemRoutesOptions> = async (
  app,
  { repo, selfieCheck, phoneNumbers },
) => {
  app.get('/config', { schema: { response: { 200: PublicConfig } } }, async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=60');
    const config = await repo.publicConfig();
    return { ...config, features: { ...config.features, selfieCheck, phoneNumbers } };
  });

  app.get('/reference', { schema: { response: { 200: ReferenceData } } }, async (req, reply) => {
    const locale = (req.headers['accept-language'] ?? '').toLowerCase().startsWith('hi')
      ? 'hi'
      : 'en';
    reply.header('vary', 'Accept-Language');
    reply.header('cache-control', 'public, max-age=300');
    return repo.referenceData(locale);
  });
};

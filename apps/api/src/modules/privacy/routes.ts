/**
 * Data export and account deletion (T6.5; FR-PRIV-01, 02; docs/05 §8.15):
 *   POST /v1/me/data-export   202 { requestId } (one in progress; 3 a week)
 *   GET  /v1/me/data-exports  the member's exports, with 24-hour download links while ready
 *   POST /v1/me/deletion      202 { status: scheduled, purgeAfter }; needs a sign-in within the
 *                             last 5 minutes (`403 auth.recent_login_required`)
 *
 * Logs carry ids only.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  DataExportList,
  DataExportRequested,
  DELETION_RECENT_LOGIN_MINUTES,
  DeletionAccepted,
  EXPORT_LIMITS,
} from '@flatrimony/shared';
import type { PhotoStorage } from '../../lib/photo-storage.js';
import { ApiError } from '../../plugins/errors.js';
import type { PrivacyRepository } from './repository.js';

export interface PrivacyRoutesOptions {
  repo: PrivacyRepository;
  /** The `data-exports` bucket (signed links of 24 hours). Without it, exports list no links. */
  exportStorage?: PhotoStorage;
  now?: () => number;
}

export const privacyRoutes: FastifyPluginAsyncZod<PrivacyRoutesOptions> = async (app, opts) => {
  const { repo } = opts;
  const now = opts.now ?? Date.now;

  app.post(
    '/me/data-export',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'data-export', limit: 10, windowMs: 60 * 60_000 } },
      schema: { response: { 202: DataExportRequested } },
    },
    async (req, reply) => {
      const out = await repo.requestExport(req.user!.id);
      if (out.status === 'no_profile')
        throw new ApiError('profile.incomplete', { title: 'Create your profile first' });
      if (out.status === 'deleted')
        throw new ApiError('auth.account_deleted', { title: 'Account deleted' });
      if (out.status === 'too_many') {
        void reply.header('retry-after', out.retryAfterSeconds);
        throw new ApiError('rate_limited', {
          title: 'Too many exports',
          detail: `You can ask for your data ${EXPORT_LIMITS.perWeek} times a week.`,
        });
      }
      req.log.info({ exportId: out.id, created: out.created }, 'data export requested');
      return reply.code(202).send({ requestId: out.id });
    },
  );

  app.get(
    '/me/data-exports',
    { onRequest: app.requireUser, schema: { response: { 200: DataExportList } } },
    async (req) => {
      const rows = await repo.exports(req.user!.id);
      const ready = rows
        .filter((r) => r.status === 'ready')
        .flatMap((r) => r.files.map((f) => f.path));
      const urls =
        ready.length && opts.exportStorage ? await opts.exportStorage.signedUrls(ready) : new Map();
      return {
        data: rows.map((r) => ({
          id: r.id,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
          readyAt: r.readyAt ? r.readyAt.toISOString() : null,
          expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
          files:
            r.status === 'ready'
              ? r.files.flatMap((f) => {
                  const url = urls.get(f.path);
                  return url ? [{ name: f.path.split('/').pop()!, kind: f.kind, url }] : [];
                })
              : [],
        })),
      };
    },
  );

  app.post(
    '/me/deletion',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'deletion', limit: 5, windowMs: 60 * 60_000 } },
      schema: { response: { 202: DeletionAccepted } },
    },
    async (req, reply) => {
      // A fresh sign-in (code or Google): the session's own sign-in, within the last 5 minutes. Where sign-in does
      // not require an OTP (some test setups) there is no otpAt, so this is always 403.
      const otpAt = req.user!.otpAt ?? 0;
      if (now() / 1000 - otpAt > DELETION_RECENT_LOGIN_MINUTES * 60)
        throw new ApiError('auth.recent_login_required', {
          title: 'Confirm it is you',
          detail: 'Enter a new code sent to your email, then delete your account.',
        });
      const out = await repo.deleteAccount(req.user!.id);
      if (out.status === 'no_profile')
        throw new ApiError('profile.incomplete', { title: 'Create your profile first' });
      req.log.info({ already: out.already }, 'account deletion requested');
      return reply
        .code(202)
        .send({ status: 'scheduled', purgeAfter: out.purgeAfter.toISOString() });
    },
  );
};

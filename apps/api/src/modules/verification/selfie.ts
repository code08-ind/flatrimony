/**
 * The selfie liveness check (FR-VER-04, P1; docs/05 §8.4):
 *   POST /v1/verifications/selfie   { consentVersion } → 201 { verificationId, redirectUrl, expiresAt }
 *   GET  /v1/verifications/:id      (shared with DigiLocker) the app polls the attempt
 *   POST /webhooks/liveness         the provider says a session finished (Standard Webhooks
 *                                   signature); the result is fetched from the provider
 *
 * A DigiLocker-verified member with a profile photo opens the provider's page, takes a selfie, and
 * the provider says whether a live person took it and whether it matches the profile photos. A
 * pass sets the profile's selfie badge (migration 0060). No selfie image or face data is stored or
 * logged here.
 *
 * The vendor is **Blocked** on the founder (HyperVerge, IDfy, Signzy, AWS Rekognition Face
 * Liveness…). Until then only a mock exists (`LIVENESS_PROVIDER=mock`, refused in production): it
 * keeps sessions in memory and serves a local test page (selfie-dev-routes.ts) where a tester picks
 * the outcome.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyPluginAsync } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  RATE_LIMITS,
  StartDigiLockerRequest,
  StartDigiLockerResponse,
  type VerificationFailureCode,
} from '@flatrimony/shared';
import type { Locale } from '@flatrimony/i18n';
import type { Database } from '../../lib/db.js';
import { localeOf } from '../../lib/locale.js';
import { verifyWebhook } from '../../lib/standard-webhooks.js';
import { ApiError } from '../../plugins/errors.js';
import type { MeRepository } from '../me/repository.js';
import { mockRef } from './provider.js';
import { StartInProgress, type StartWrite } from './repository.js';

export type LivenessResult =
  | { state: 'pending' }
  | { state: 'done'; live: boolean; matchesPhotos: boolean }
  | { state: 'failed'; reason: 'user_cancelled' | 'provider_error' };

export interface LivenessProvider {
  /** Stored in verifications.provider. */
  name: string;
  /** `locale`: the language of the provider's page, where it has one. */
  start(opts: { verificationId: string; locale?: Locale }): Promise<{
    providerRef: string;
    redirectUrl: string;
    expiresAt: Date;
  }>;
  /** null when the provider does not know the reference. */
  result(providerRef: string): Promise<LivenessResult | null>;
  /**
   * True when the provider sends no webhook: the page that ran the check tells the API it is done
   * (POST /v1/liveness/complete) and the API asks the provider for the result.
   */
  clientCompletes?: boolean;
}

/** The provider could not be reached: try again later (503). */
export class LivenessUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LivenessUnavailable';
  }
}

export type MockOutcome = 'pass' | 'not_live' | 'face_mismatch' | 'cancel';

export interface MockLiveness extends LivenessProvider {
  session(providerRef: string): { expiresAt: Date; done: boolean } | null;
  /** What the tester chose on the test page. */
  complete(providerRef: string, outcome: MockOutcome): boolean;
}

const REF = /^mock_[g-v-]{36}$/;

export function mockLivenessProvider({
  publicApiUrl,
  ttlMs = 10 * 60_000,
  now = Date.now,
}: {
  publicApiUrl: string;
  ttlMs?: number;
  now?: () => number;
}): MockLiveness {
  const sessions = new Map<string, { expiresAt: Date; result: LivenessResult }>();
  const base = publicApiUrl.replace(/\/+$/, '');
  return {
    name: 'mock_liveness',
    async start() {
      for (const [ref, s] of sessions)
        if (s.expiresAt.getTime() < now() - ttlMs) sessions.delete(ref);
      const providerRef = mockRef();
      const expiresAt = new Date(now() + ttlMs);
      sessions.set(providerRef, { expiresAt, result: { state: 'pending' } });
      return { providerRef, redirectUrl: `${base}/dev/liveness/${providerRef}`, expiresAt };
    },
    async result(providerRef) {
      if (!REF.test(providerRef)) return null;
      return sessions.get(providerRef)?.result ?? null;
    },
    session(providerRef) {
      const s = REF.test(providerRef) ? sessions.get(providerRef) : undefined;
      return s ? { expiresAt: s.expiresAt, done: s.result.state !== 'pending' } : null;
    },
    complete(providerRef, outcome) {
      const s = REF.test(providerRef) ? sessions.get(providerRef) : undefined;
      if (!s || s.result.state !== 'pending') return false;
      s.result =
        outcome === 'cancel'
          ? { state: 'failed', reason: 'user_cancelled' }
          : {
              state: 'done',
              live: outcome !== 'not_live',
              matchesPhotos: outcome === 'pass',
            };
      return true;
    },
  };
}

export interface SelfieRepository {
  /**
   * What the start needs to know about the member: their approved photos (the selfie is compared
   * with photos a moderator or the photo check accepted, never with ones nobody has looked at).
   */
  readiness(userId: string): Promise<{ photos: number; selfieBadge: boolean } | null>;
  /** Records the consent, expires a pending selfie attempt and opens a new one. */
  start(userId: string, write: StartWrite): Promise<void>;
  /** The pending, unexpired selfie attempt a provider reference belongs to. */
  findPending(provider: string, providerRef: string): Promise<{ id: string } | null>;
  /**
   * The storage paths of the approved profile photos of the member a pending attempt belongs to
   * (at most 3, first photo first): what the selfie is compared with.
   */
  approvedPhotoPaths(provider: string, providerRef: string): Promise<string[]>;
  /** Decides the attempt: verified (the badge is set) or failed with a code. */
  finish(id: string, outcome: 'verified' | VerificationFailureCode): Promise<boolean>;
}

export function pgSelfieRepository(db: Database): SelfieRepository {
  return {
    async readiness(userId) {
      const row = await sql<{ photos: number; has_selfie_badge: boolean }>`
        select (select count(*)::int from public.profile_photos ph
                 where ph.user_id = p.id and ph.moderation_status = 'approved') as photos,
               p.has_selfie_badge
          from public.profiles p where p.id = ${userId}`.execute(db);
      const r = row.rows[0];
      return r ? { photos: r.photos, selfieBadge: r.has_selfie_badge } : null;
    },
    async start(userId, write) {
      try {
        await db.transaction().execute(async (tx) => {
          await sql`insert into public.consents (user_id, purpose, version)
            values (${userId}, 'identity_verification', ${write.consentVersion})
            on conflict (user_id, purpose, version) where withdrawn_at is null do nothing`.execute(
            tx,
          );
          await sql`update public.verifications
               set status = 'expired', completed_at = greatest(now(), started_at)
             where user_id = ${userId} and type = 'selfie' and status = 'pending'`.execute(tx);
          await sql`insert into public.verifications (id, user_id, type, provider, provider_ref, expires_at)
            values (${write.id}, ${userId}, 'selfie', ${write.provider}, ${write.providerRef},
                    ${write.expiresAt})`.execute(tx);
        });
      } catch (err) {
        const e = err as { code?: string; constraint?: string };
        if (e.code === '23505' && e.constraint === 'verifications_one_pending_idx')
          throw new StartInProgress();
        throw err;
      }
    },
    async findPending(provider, providerRef) {
      const r = await sql<{ id: string }>`select id from public.verifications
         where type = 'selfie' and provider = ${provider} and provider_ref = ${providerRef}
           and status = 'pending' and (expires_at is null or expires_at > now())`.execute(db);
      return r.rows[0] ?? null;
    },
    async approvedPhotoPaths(provider, providerRef) {
      const r = await sql<{ storage_path: string }>`select ph.storage_path
          from public.verifications v
          join public.profile_photos ph on ph.user_id = v.user_id and ph.moderation_status = 'approved'
         where v.type = 'selfie' and v.provider = ${provider} and v.provider_ref = ${providerRef}
           and v.status = 'pending'
         order by ph.position limit 3`.execute(db);
      return r.rows.map((x) => x.storage_path);
    },
    async finish(id, outcome) {
      return db.transaction().execute(async (tx) => {
        const verified = outcome === 'verified';
        const row = await sql<{ user_id: string }>`update public.verifications
             set status = ${verified ? 'verified' : 'failed'}::public.verification_status,
                 failure_code = ${verified ? null : outcome}, completed_at = now()
           where id = ${id} and type = 'selfie' and status = 'pending'
          returning user_id`.execute(tx);
        const userId = row.rows[0]?.user_id;
        if (!userId) return false;
        if (verified) {
          // Checked again now: still DigiLocker-verified, not suspended or deleted, and with an
          // approved photo. Otherwise the pass does not count (the attempt fails instead).
          const ok = await sql<{ ok: boolean }>`select (p.is_identity_verified
               and p.deleted_at is null
               and coalesce(p.suspended_until <= now(), true)
               and exists (select 1 from public.profile_photos ph
                            where ph.user_id = p.id and ph.moderation_status = 'approved')) as ok
            from public.profiles p where p.id = ${userId}`.execute(tx);
          if (!ok.rows[0]?.ok) {
            await sql`update public.verifications set status = 'failed', failure_code = 'provider_error'
               where id = ${id}`.execute(tx);
            return true;
          }
          await sql`update public.profiles set has_selfie_badge = true, updated_at = now()
             where id = ${userId}`.execute(tx);
        }
        // Tell the member how it went (they may have left the app), never why; a cancel is theirs.
        if (outcome !== 'user_cancelled')
          await sql`insert into public.notifications (user_id, type, title_key, params, deep_link)
            values (${userId}, ${verified ? 'verification.completed' : 'verification.failed'},
                    ${verified ? 'notifications.verification.completed' : 'notifications.verification.failed'},
                    '{}'::jsonb, 'flatrimony://verify')`.execute(tx);
        return true;
      });
    },
  };
}

export interface SelfieRoutesOptions {
  repo: SelfieRepository;
  me: Pick<MeRepository, 'profileState' | 'legalVersions'>;
  provider: LivenessProvider;
}

export const selfieRoutes: FastifyPluginAsyncZod<SelfieRoutesOptions> = async (app, opts) => {
  const { repo, me, provider } = opts;
  app.post(
    '/verifications/selfie',
    {
      onRequest: app.requireUser,
      config: {
        rateLimit: {
          bucket: 'verification-start',
          limit: RATE_LIMITS.verificationStart.limit,
          windowMs: RATE_LIMITS.verificationStart.windowMs,
        },
      },
      schema: { body: StartDigiLockerRequest, response: { 201: StartDigiLockerResponse } },
    },
    async (req, reply) => {
      const userId = req.user!.id;
      const state = await me.profileState(userId);
      if (!state) throw new ApiError('profile.incomplete', { title: 'Create your profile first' });
      if (state.deleted) throw new ApiError('auth.account_deleted', { title: 'Account deleted' });
      if (state.suspendedUntil)
        throw new ApiError('account.suspended', { title: 'Account suspended' });
      // The selfie is compared with a verified member's photos: DigiLocker first, then a photo.
      if (!state.isIdentityVerified)
        throw new ApiError('verification.required', {
          title: 'Verify with DigiLocker first',
          detail: 'The selfie check comes after DigiLocker.',
        });
      const ready = await repo.readiness(userId);
      if (!ready || ready.photos === 0)
        throw new ApiError('selfie.photo_required', {
          title: 'Add a profile photo first',
          detail: 'Your selfie is compared with your profile photos.',
        });
      if (ready.selfieBadge) throw new ApiError('conflict', { title: 'Your selfie is checked' });
      const current = (await me.legalVersions())?.identity_verification;
      if (!current)
        throw new ApiError('upstream.unavailable', {
          title: 'The selfie check is not open yet',
          detail: 'The identity verification notice is not published yet.',
        });
      if (req.body.consentVersion !== current)
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            {
              path: 'body.consentVersion',
              code: 'outdated_version',
              message: 'Agree to the current identity verification notice',
            },
          ],
        });
      const id = randomUUID();
      let session;
      try {
        session = await provider.start({
          verificationId: id,
          locale: localeOf(req.headers['accept-language']),
        });
      } catch (err) {
        if (err instanceof LivenessUnavailable) {
          req.log.warn({ err: err.message }, 'liveness start failed');
          throw new ApiError('upstream.unavailable', {
            title: 'The selfie check is not available',
            detail: 'Try again in a moment.',
          });
        }
        throw err;
      }
      try {
        await repo.start(userId, {
          id,
          provider: provider.name,
          providerRef: session.providerRef,
          expiresAt: session.expiresAt,
          consentVersion: current,
        });
      } catch (err) {
        if (err instanceof StartInProgress)
          throw new ApiError('conflict', { title: 'A selfie check is already starting' });
        throw err;
      }
      reply.code(201);
      return {
        verificationId: id,
        redirectUrl: session.redirectUrl,
        expiresAt: session.expiresAt.toISOString(),
      };
    },
  );
};

const WebhookBody = z.object({ providerRef: z.string().min(1).max(200) }).loose();

export const livenessWebhookRoutes: FastifyPluginAsync<{
  repo: SelfieRepository;
  provider: LivenessProvider;
  /** Standard Webhooks keys (LIVENESS_WEBHOOK_SECRETS). */
  keys: readonly Buffer[];
  now?: () => number;
}> = async (app, opts) => {
  const now = opts.now ?? Date.now;
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer', bodyLimit: 16 * 1024 },
    (_req, body, done) => done(null, body),
  );
  app.post('/webhooks/liveness', { config: { rateLimit: false } }, async (req, reply) => {
    const raw = req.body as Buffer;
    const verdict = verifyWebhook(req.headers, raw, opts.keys, Math.floor(now() / 1000));
    if (!verdict.ok) {
      req.log.warn({ reason: verdict.reason }, 'liveness webhook rejected');
      return reply.code(401).send({ error: 'invalid signature' });
    }
    let parsed;
    try {
      parsed = WebhookBody.safeParse(JSON.parse(raw.toString('utf8')));
    } catch {
      parsed = null;
    }
    if (!parsed?.success) return reply.code(400).send({ error: 'bad request' });
    const settled = await settleSelfie(opts.repo, opts.provider, parsed.data.providerRef, req.log);
    if (settled === 'unavailable') return reply.code(503).send({ error: 'try again' });
    return { received: true };
  });
};

/**
 * Asks the provider how a pending selfie attempt went and decides the attempt. Nothing happens for
 * an unknown or already decided reference, or while the provider is still waiting for the member.
 */
export async function settleSelfie(
  repo: SelfieRepository,
  provider: LivenessProvider,
  providerRef: string,
  log: { info(obj: object, msg: string): void },
): Promise<'ok' | 'unavailable'> {
  const attempt = await repo.findPending(provider.name, providerRef);
  if (!attempt) return 'ok';
  let result;
  try {
    result = await provider.result(providerRef);
  } catch (err) {
    if (err instanceof LivenessUnavailable) return 'unavailable';
    throw err;
  }
  if (!result || result.state === 'pending') return 'ok';
  const outcome =
    result.state === 'failed'
      ? result.reason
      : !result.live
        ? ('not_live' as const)
        : !result.matchesPhotos
          ? ('face_mismatch' as const)
          : ('verified' as const);
  await repo.finish(attempt.id, outcome);
  log.info({ verificationId: attempt.id, outcome }, 'selfie check finished');
  return 'ok';
}

/**
 * POST /v1/liveness/complete { sessionId }: for a provider without webhooks (AWS Rekognition) the
 * check page says the member finished. Public, because the Android app opens the page in a browser
 * without the member's session. It cannot forge an outcome: it only makes the API fetch the
 * result from the provider, for a pending attempt whose unguessable session id the caller holds.
 */
export const livenessCompleteRoutes: FastifyPluginAsyncZod<{
  repo: SelfieRepository;
  provider: LivenessProvider;
}> = async (app, opts) => {
  app.post(
    '/liveness/complete',
    {
      config: { rateLimit: { bucket: 'liveness-complete', limit: 30, windowMs: 60_000 } },
      schema: { body: z.object({ sessionId: z.string().min(8).max(200) }) },
    },
    async (req) => {
      const settled = await settleSelfie(opts.repo, opts.provider, req.body.sessionId, req.log);
      if (settled === 'unavailable')
        throw new ApiError('upstream.unavailable', {
          title: 'The selfie check is not available',
          detail: 'Try again in a moment.',
        });
      return { received: true };
    },
  );
};

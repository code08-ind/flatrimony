/**
 * Safety (T5.6; FR-SAFE-01..03; docs/05 §8.12):
 *   GET    /v1/me/trusted-contacts                     the member's contacts (numbers by last 4 digits)
 *   POST   /v1/me/trusted-contacts                     add one (at most 3)
 *   DELETE /v1/me/trusted-contacts/{contactId}         remove one
 *   GET    /v1/safety/sessions/current                 the live session, if any
 *   POST   /v1/safety/sessions                         share live location for a visit; texts the contacts
 *   POST   /v1/safety/sessions/{sessionId}/locations   a batch of fixes (at most 20)
 *   POST   /v1/safety/sessions/{sessionId}/end         "I'm safe": ends it, deletes its points
 *   POST   /v1/safety/sos                              SOS: texts every contact, answers 112
 *   POST   /v1/public/safety                           the trusted contacts' page, by token (410 once over)
 *
 * SOS is never refused for want of contacts, a location or a rate limit (it has none), and it
 * always answers with 112. Texts go out at once; one that fails stays pending and the worker
 * retries it. Logs carry ids, counts and outcomes, never a number, a token or a location.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { t } from '@flatrimony/i18n';
import {
  AddTrustedContactRequest,
  CurrentSafetySession,
  PublicSafetyView,
  SAFETY_LIMITS,
  SafetyPointsRequest,
  SafetySession,
  SosRequest,
  SosResponse,
  StartSafetySessionRequest,
  TrustedContact,
  TrustedContactList,
} from '@flatrimony/shared';
import type { MockSafetyTexter, SafetyTexter } from '@flatrimony/texting';
import { localeOf } from '../../lib/locale.js';
import { ApiError } from '../../plugins/errors.js';
import { isToken, type Outgoing, type SafetyRepository, type SessionRow } from './repository.js';

export interface SafetyRoutesOptions {
  repo: SafetyRepository;
  texter: SafetyTexter;
  /** The web app's origin: the share page is `{webAppUrl}/{locale}/s#{token}`. */
  webAppUrl: string;
  /** How long one text may take before it is left to the worker's retry. */
  sendTimeoutMs?: number;
}

const ContactParams = z.object({ contactId: z.uuid() }).strict();
const SessionParams = z.object({ sessionId: z.uuid() }).strict();
const TokenBody = z.object({ token: z.string().max(64) }).strict();

const sessionNotFound = () =>
  new ApiError('not_found', { title: 'This safety session is not available' });

/** The text a trusted contact gets (the founder's rule: 112 is the only number shown). */
export function alertText(
  locale: 'en' | 'hi',
  kind: 'visit' | 'sos',
  firstName: string,
  url: string,
): string {
  return t(locale, kind === 'sos' ? 'sms.safety.sos' : 'sms.safety.visit', {
    name: firstName,
    url,
  });
}

/**
 * The page in the member's language (the contacts get the text in it too). The token is the
 * link's fragment: browsers never send it to a server, so no request log ever holds it.
 */
export const shareUrl = (webAppUrl: string, locale: 'en' | 'hi', token: string) =>
  `${webAppUrl}/${locale}/s#${token}`;

export const safetyRoutes: FastifyPluginAsyncZod<SafetyRoutesOptions> = async (app, opts) => {
  const { repo, texter, webAppUrl } = opts;
  const timeoutMs = opts.sendTimeoutMs ?? 5_000;

  const view = (s: SessionRow, url?: string): SafetySession => ({
    id: s.id,
    type: s.type,
    meetupId: s.meetupId,
    startedAt: s.startedAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
    endedAt: s.endedAt ? s.endedAt.toISOString() : null,
    ...(url ? { shareUrl: url } : {}),
    alerts: s.alerts.map((a) => ({ name: a.name, status: a.status })),
  });

  /** Sends each text at once, side by side; a failure stays pending for the worker. */
  async function sendAll(
    log: FastifyBaseLogger,
    outgoing: Outgoing[],
    text: string,
    parts: { kind: 'visit' | 'sos'; name: string; url: string; locale: 'en' | 'hi' },
  ): Promise<Map<string, 'sent' | 'pending'>> {
    const results = new Map<string, 'sent' | 'pending'>();
    await Promise.all(
      outgoing.map(async (o) => {
        try {
          await texter.send({ phone: o.phone, text, ...parts }, AbortSignal.timeout(timeoutMs));
          await repo.markSent(o.alertId);
          results.set(o.alertId, 'sent');
        } catch (err) {
          log.warn(
            { alertId: o.alertId, err: (err as Error).name },
            'safety text not sent; worker retries',
          );
          await repo.markAttempt(o.alertId).catch(() => undefined);
          results.set(o.alertId, 'pending');
        }
      }),
    );
    return results;
  }

  /** The session as stored after the sends (each alert's outcome as recorded). */
  const withOutcomes = (s: SessionRow, results: Map<string, 'sent' | 'pending'>): SessionRow => ({
    ...s,
    alerts: s.alerts.map((a) => ({ ...a, status: results.get(a.id) ?? a.status })),
  });

  const firstName = (userId: string) => repo.firstName(userId);

  app.get(
    '/me/trusted-contacts',
    { onRequest: app.requireUser, schema: { response: { 200: TrustedContactList } } },
    async (req) => ({
      data: (await repo.contacts(req.user!.id)).map((c) => ({
        ...c,
        createdAt: c.createdAt.toISOString(),
      })),
    }),
  );

  app.post(
    '/me/trusted-contacts',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'trusted-contacts', limit: 20, windowMs: 60 * 60_000 } },
      schema: { body: AddTrustedContactRequest, response: { 201: TrustedContact } },
    },
    async (req, reply) => {
      const out = await repo.addContact(req.user!.id, req.body);
      if (out.status === 'duplicate')
        throw new ApiError('safety.contacts_duplicate', {
          title: 'This number is already one of your trusted contacts',
        });
      if (out.status === 'own')
        throw new ApiError('safety.contacts_own', {
          title: 'This is your own number',
          detail: 'Add someone who can help you.',
        });
      if (out.status === 'full')
        throw new ApiError('safety.contacts_full', {
          title: 'You have 3 trusted contacts',
          detail: `Remove one to add another (at most ${SAFETY_LIMITS.maxContacts}).`,
        });
      req.log.info({ contactId: out.contact.id }, 'trusted contact added');
      reply.code(201);
      return { ...out.contact, createdAt: out.contact.createdAt.toISOString() };
    },
  );

  app.delete(
    '/me/trusted-contacts/:contactId',
    { onRequest: app.requireUser, schema: { params: ContactParams } },
    async (req, reply) => {
      if (!(await repo.removeContact(req.user!.id, req.params.contactId)))
        throw new ApiError('not_found', { title: 'This contact is not on your list' });
      req.log.info({ contactId: req.params.contactId }, 'trusted contact removed');
      return reply.code(204).send();
    },
  );

  app.get(
    '/safety/sessions/current',
    { onRequest: app.requireUser, schema: { response: { 200: CurrentSafetySession } } },
    async (req) => {
      const s = await repo.current(req.user!.id);
      return { session: s ? view(s) : null };
    },
  );

  app.post(
    '/safety/sessions',
    {
      onRequest: app.requireUser,
      // Starting is safety: never held back by the general limits; a burst is still bounded.
      config: { rateLimit: { bucket: 'safety-start', limit: 30, windowMs: 60 * 60_000 } },
      schema: {
        body: StartSafetySessionRequest,
        response: { 200: SafetySession, 201: SafetySession },
      },
    },
    async (req, reply) => {
      const userId = req.user!.id;
      const locale = localeOf(req.headers['accept-language']);
      const out = await repo.startVisit(userId, req.body, locale);
      if (out.status === 'no_contacts')
        throw new ApiError('safety.contacts_required', {
          title: 'Add a trusted contact first',
          detail: 'Safety sharing sends your live location to your trusted contacts.',
        });
      if (out.status === 'meetup_not_now')
        throw new ApiError('conflict', {
          title: 'Sharing for this meet-up opens a day before it',
          detail:
            'Share your location from a day before the meet-up until 3 hours after it starts.',
        });
      if (out.status === 'meetup_not_found')
        throw new ApiError('not_found', { title: 'This meet-up is not available' });
      if (!out.created || !out.token) {
        reply.code(200);
        return view(out.session);
      }
      const url = shareUrl(webAppUrl, locale, out.token);
      const name = await firstName(userId);
      const results = await sendAll(req.log, out.outgoing, alertText(locale, 'visit', name, url), {
        kind: 'visit',
        name,
        url,
        locale,
      });
      req.log.info(
        {
          sessionId: out.session.id,
          contacts: out.outgoing.length,
          sent: [...results.values()].filter((v) => v === 'sent').length,
        },
        'safety session started',
      );
      reply.code(201);
      return view(withOutcomes(out.session, results), url);
    },
  );

  app.post(
    '/safety/sessions/:sessionId/locations',
    {
      onRequest: app.requireUser,
      // A phone sends a batch a minute or so; a stuck loop is stopped without touching SOS.
      config: { rateLimit: { bucket: 'safety-points', limit: 120, windowMs: 60 * 60_000 } },
      schema: { params: SessionParams, body: SafetyPointsRequest },
    },
    async (req) => {
      const out = await repo.addPoints(req.user!.id, req.params.sessionId, req.body.points);
      if (out.status === 'not_found') throw sessionNotFound();
      if (out.status === 'over')
        throw new ApiError('safety.session_over', { title: 'This safety session has ended' });
      return { accepted: out.accepted };
    },
  );

  app.post(
    '/safety/sessions/:sessionId/end',
    {
      onRequest: app.requireUser,
      config: { rateLimit: false },
      schema: { params: SessionParams, response: { 200: SafetySession } },
    },
    async (req) => {
      const s = await repo.end(req.user!.id, req.params.sessionId);
      if (!s) throw sessionNotFound();
      req.log.info({ sessionId: s.id }, 'safety session ended');
      return view(s);
    },
  );

  app.post(
    '/safety/sos',
    {
      onRequest: app.requireUser,
      config: { rateLimit: false, idempotent: 'optional' },
      schema: { body: SosRequest, response: { 201: SosResponse } },
    },
    async (req, reply) => {
      const userId = req.user!.id;
      const locale = localeOf(req.headers['accept-language']);
      const out = await repo.sos(userId, req.body, locale);
      const url = shareUrl(webAppUrl, locale, out.token);
      const name = await firstName(userId);
      const results = await sendAll(req.log, out.outgoing, alertText(locale, 'sos', name, url), {
        kind: 'sos',
        name,
        url,
        locale,
      });
      // Ops are told at once (the alert policy watches this event); ids only.
      req.log.error(
        {
          event: 'safety.sos',
          sessionId: out.session.id,
          contacts: out.outgoing.length,
          withLocation: !!req.body.location,
        },
        'SOS raised',
      );
      reply.code(201);
      return {
        emergencyNumber: SAFETY_LIMITS.emergencyNumber,
        session: view(withOutcomes(out.session, results), url),
      };
    },
  );

  app.post(
    '/public/safety',
    {
      // Tokens are 32 random bytes: the limit only bounds the work an attacker can cause.
      config: { rateLimit: { bucket: 'safety-public', limit: 120, windowMs: 60_000 } },
      // The token comes in the body, never the path: request logs (ours and Cloud Run's) carry
      // URLs, and the token is the key to someone's live location.
      schema: { body: TokenBody, response: { 200: PublicSafetyView } },
    },
    async (req, reply) => {
      reply.header('cache-control', 'no-store');
      reply.header('referrer-policy', 'no-referrer');
      const v = isToken(req.body.token) ? await repo.publicView(req.body.token) : null;
      if (!v)
        throw new ApiError('safety.session_over', {
          title: 'This safety link has ended',
          detail: 'The person ended sharing, or it ran out. If you are worried, call 112.',
        });
      return {
        firstName: v.firstName,
        type: v.type,
        startedAt: v.startedAt.toISOString(),
        expiresAt: v.expiresAt.toISOString(),
        lastLocation: v.lastLocation
          ? { ...v.lastLocation, recordedAt: v.lastLocation.recordedAt.toISOString() }
          : null,
        meetup: v.meetup
          ? { placeName: v.meetup.placeName, startsAt: v.meetup.startsAt.toISOString() }
          : null,
        emergencyNumber: SAFETY_LIMITS.emergencyNumber,
      };
    },
  );
};

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Local only (APP_ENV=local with the mock texter, see app.ts): the latest text "sent" to a number,
 * so developers and E2E tests can open the contacts' page. Loopback connections only.
 */
export const devSafetyOutboxRoutes: FastifyPluginAsyncZod<{ texter: MockSafetyTexter }> = async (
  app,
  opts,
) => {
  const Body = z.object({ phone: z.string() });
  app.post('/dev/safety-outbox/latest', async (req, reply) => {
    if (!LOOPBACK.has(req.socket.remoteAddress ?? '')) return reply.code(404).send({ text: null });
    const parsed = Body.safeParse(req.body);
    const text = parsed.success ? opts.texter.latest(parsed.data.phone) : undefined;
    if (!text) return reply.code(404).send({ text: null });
    return { text };
  });
};

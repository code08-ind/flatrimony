/**
 * Supabase Auth "Send SMS" HTTP hook (T2.2, FR-AUTH-01; docs/05 §8.22).
 *
 * Supabase Auth calls this once per OTP SMS with `{ user, sms: { otp } }`, signed with Standard
 * Webhooks. We verify the signature against the RAW body bytes, reject stale deliveries, dedupe by
 * `webhook-id`, accept only Indian mobile numbers, and hand the OTP to the SMS provider.
 *
 * Response contract (Supabase auth hooks): 200 `{}` on success; otherwise
 * `{ "error": { "http_code", "message" } }` with Content-Type application/json. 429/503 are
 * retried by Auth when `retry-after` is present; 400/403 surface to the client as 500. Auth gives
 * the whole hook (including retries) 5 seconds, so the provider call is aborted after 4 s.
 *
 * This plugin must stay encapsulated (no fastify-plugin wrapper): its raw-body JSON parser would
 * otherwise apply to every route. Never logs the phone number or the OTP.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { verifyWebhook } from '../../lib/standard-webhooks.js';
import type { MockSmsProvider, SmsProvider } from '@flatrimony/texting';
import { normaliseIndianMobile } from '../../lib/phone.js';
import type { SendSmsGate } from '../auth/otp-guard.js';
import type { PhoneChangeGate } from '../auth/phone-change.js';
import { readPref, type OtpChannelPrefs } from '../auth/otp-channel.js';

// Supabase sends a 6-digit OTP (Auth's SMS OTP length, default 6). If that setting ever changes,
// change this pattern with it, or every hook call fails and nobody can sign in.
const Payload = z.object({
  user: z
    .object({
      id: z.uuid(),
      phone: z.string(),
    })
    .loose(),
  sms: z
    .object({
      otp: z.string().regex(/^\d{6}$/),
      // The number the code must go to. Observed (Supabase Auth, local CLI, Nov 2026): for a
      // phone-number change this is the NEW number while user.phone is still the old one.
      // Not in Supabase's documented schema, so fall back to user.phone when absent.
      phone: z.string().optional(),
    })
    .loose(),
});

export { normaliseIndianMobile } from '../../lib/phone.js';

export interface SendSmsHookOptions {
  keys: readonly Buffer[];
  provider: SmsProvider;
  /**
   * WhatsApp or SMS for this code (T16.1). The hook payload has no channel, so the app says it to
   * otp-guard first. Without an entry: WhatsApp, then SMS.
   */
  channels?: OtpChannelPrefs;
  nowSeconds?: () => number;
  /** Abort the provider call after this long (leaves room for one Auth retry within 5 s). */
  providerTimeoutMs?: number;
  /** Failed signature checks allowed per IP per minute before answering 429 without verifying. */
  maxFailuresPerMinute?: number;
  /**
   * Server-side OTP policy (T2.3): banned phones and the per-phone send limit. Runs before the
   * provider; cannot be bypassed by skipping /v1/auth/otp-guard.
   */
  gate?: SendSmsGate;
  /** Give up on the gate (DB lookup) after this long and fail closed. */
  gateTimeoutMs?: number;
  /**
   * FR-AUTH-03: a code for a NEW number (a phone-number change) is sent only while the API's grant
   * names it, i.e. after the old number was confirmed. Without this option such codes are refused.
   */
  phoneChange?: PhoneChangeGate;
}

const REPLAY_WINDOW_SECONDS = 600; // > 2 × the 5-minute timestamp tolerance

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('deadline_exceeded')), ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e: unknown) => (clearTimeout(timer), reject(e)),
    );
  });
}

function hookError(reply: FastifyReply, httpCode: number, message: string, retry = false) {
  if (retry) reply.header('retry-after', '1');
  return reply
    .code(httpCode)
    .type('application/json')
    .send({ error: { http_code: httpCode, message } });
}

export async function sendSmsHookRoutes(app: FastifyInstance, opts: SendSmsHookOptions) {
  const nowSeconds = opts.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  // Auth gives the hook 5 s: WhatsApp 1.2 s, then the SMS fallback 2.6 s (packages/texting).
  const timeoutMs = opts.providerTimeoutMs ?? 4_000;
  const maxFailures = opts.maxFailuresPerMinute ?? 30;

  // webhook-id → state. 'in_flight' blocks a concurrent duplicate; 'done' makes a replay a no-op.
  // Per instance; cross-instance dedupe needs private.idempotency_keys (migration 0012).
  const deliveries = new Map<string, { state: 'in_flight' | 'done'; at: number }>();
  // Failed signature checks per IP per minute: bounds HMAC work and log volume from forgers.
  const failures = new Map<string, { count: number; minute: number }>();

  // Keep the exact bytes for signature verification (re-serialising JSON would break it).
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer', bodyLimit: 20 * 1024 },
    (_req, body, done) => {
      done(null, body);
    },
  );

  function tooManyFailures(req: FastifyRequest, now: number): boolean {
    const minute = Math.floor(now / 60);
    const entry = failures.get(req.ip);
    return !!entry && entry.minute === minute && entry.count >= maxFailures;
  }

  function recordFailure(req: FastifyRequest, now: number, reason: string) {
    const minute = Math.floor(now / 60);
    const entry = failures.get(req.ip);
    const count = entry && entry.minute === minute ? entry.count + 1 : 1;
    failures.set(req.ip, { count, minute });
    if (failures.size > 10_000) failures.clear();
    // Log the first failure per IP per minute, then stay quiet until the next minute.
    if (count === 1) req.log.warn({ reason }, 'send-sms hook rejected');
  }

  // Every error in this plugin (oversized body, bad content type, …) answers in the hook format.
  app.setErrorHandler((err: { statusCode?: number }, req, reply) => {
    const status =
      err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ error: (err as Error).name }, 'send-sms hook error');
    const message =
      status === 413
        ? 'Payload too large'
        : status === 415
          ? 'Content-Type must be application/json'
          : 'Bad request';
    return hookError(reply, status, message);
  });

  app.post(
    '/webhooks/auth/send-sms',
    { config: { rateLimit: false }, bodyLimit: 20 * 1024 },
    async (req, reply) => {
      const now = nowSeconds();
      // Auth always sends JSON; any other type would bypass the raw-JSON parser above.
      if (
        !Buffer.isBuffer(req.body) ||
        !/^application\/json\b/i.test(req.headers['content-type'] ?? '')
      ) {
        return hookError(reply, 415, 'Content-Type must be application/json');
      }
      if (tooManyFailures(req, now)) return hookError(reply, 429, 'Too many invalid requests');

      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const verdict = verifyWebhook(req.headers, raw, opts.keys, now);
      if (!verdict.ok) {
        recordFailure(req, now, verdict.reason);
        return hookError(reply, 401, 'Invalid webhook signature');
      }

      for (const [id, d] of deliveries)
        if (now - d.at > REPLAY_WINDOW_SECONDS) deliveries.delete(id);
      const previous = deliveries.get(verdict.id);
      if (previous?.state === 'done') return reply.code(200).type('application/json').send({});
      if (previous?.state === 'in_flight')
        return hookError(reply, 503, 'Delivery already in progress', true);

      let payload: z.infer<typeof Payload>;
      try {
        payload = Payload.parse(JSON.parse(raw.toString('utf8')));
      } catch {
        return hookError(reply, 400, 'Malformed hook payload');
      }

      const target = payload.sms.phone || payload.user.phone;
      const phone = normaliseIndianMobile(target);
      if (!phone) {
        req.log.info({ userId: payload.user.id }, 'send-sms hook: non-Indian number refused');
        return hookError(reply, 400, 'Only Indian mobile numbers are supported');
      }

      // Claim the delivery BEFORE any await, so a concurrent duplicate sees it in flight.
      deliveries.set(verdict.id, { state: 'in_flight', at: now });

      // A phone-number change (FR-AUTH-03): Auth texts the new number while user.phone is the old
      // one. Only after the API confirmed the old number for exactly this new one.
      if (normaliseIndianMobile(payload.user.phone) !== phone) {
        let allowed: boolean;
        try {
          allowed = opts.phoneChange
            ? await withDeadline(
                opts.phoneChange.allows(payload.user.id, phone),
                opts.gateTimeoutMs ?? 1_000,
              )
            : false;
        } catch (err) {
          deliveries.delete(verdict.id);
          req.log.error(
            { userId: payload.user.id, error: (err as Error).name },
            'send-sms hook: phone change check failed',
          );
          return hookError(reply, 500, 'OTP policy check failed');
        }
        if (!allowed) {
          deliveries.delete(verdict.id);
          req.log.info(
            { userId: payload.user.id, event: 'phone_change.refused' },
            'send-sms hook: phone change without a confirmed old number',
          );
          return hookError(reply, 403, 'Confirm your current number first');
        }
      }

      if (opts.gate) {
        let decision;
        try {
          decision = await withDeadline(opts.gate.check(phone), opts.gateTimeoutMs ?? 1_000);
        } catch (err) {
          deliveries.delete(verdict.id);
          req.log.error(
            { userId: payload.user.id, error: (err as Error).name },
            'send-sms hook: policy check failed',
          );
          return hookError(reply, 500, 'OTP policy check failed');
        }
        if (!decision.ok) {
          deliveries.delete(verdict.id);
          // One answer for "banned" and "over the limit" (no oracle). No retry-after: retrying cannot help.
          req.log.info(
            { userId: payload.user.id, event: 'otp.refused' },
            'send-sms hook: OTP refused by policy',
          );
          return hookError(reply, 403, 'OTP not available for this number');
        }
      }

      const pref = await readPref(opts.channels, phone, (error) =>
        req.log.warn({ error }, 'send-sms hook: channel not read'),
      );
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(new Error('sms_provider_timeout')), timeoutMs);
      try {
        await Promise.race([
          opts.provider.sendOtp({ phone, otp: payload.sms.otp, ...pref }, abort.signal),
          new Promise<never>((_resolve, reject) => {
            abort.signal.addEventListener('abort', () => reject(abort.signal.reason), {
              once: true,
            });
          }),
        ]);
      } catch (err) {
        deliveries.delete(verdict.id); // Auth's retry may send again
        // err.name only: provider messages can echo the destination number.
        req.log.error(
          { userId: payload.user.id, provider: opts.provider.name, error: (err as Error).name },
          'OTP SMS failed',
        );
        return hookError(reply, 503, 'SMS provider unavailable', true);
      } finally {
        clearTimeout(timer);
      }

      deliveries.set(verdict.id, { state: 'done', at: now });
      opts.gate?.recordSent(phone);
      // `event: 'otp.sent'` feeds the SMS-pumping alert (infra/terraform/modules/platform/monitoring.tf): every SMS goes
      // through this hook, whether or not the client called /v1/auth/otp-guard first.
      req.log.info(
        {
          userId: payload.user.id,
          provider: opts.provider.name,
          webhookId: verdict.id,
          event: 'otp.sent',
        },
        'OTP SMS sent',
      );
      return reply.code(200).type('application/json').send({});
    },
  );
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Local-only helper so developers and E2E tests can read the OTP the mock "sent".
 * Registered only when APP_ENV=local with the mock provider (see app.ts), and answers only to
 * loopback connections (the dev server binds 0.0.0.0, so the LAN could otherwise reach it). Uses
 * the socket address, not req.ip, which proxies can influence. The phone goes in the body.
 */
export async function devSmsOutboxRoutes(
  app: FastifyInstance,
  opts: { provider: MockSmsProvider },
) {
  const Body = z.object({ phone: z.string() });
  app.post('/dev/sms-outbox/latest', async (req, reply) => {
    if (!LOOPBACK.has(req.socket.remoteAddress ?? '')) return reply.code(404).send({ otp: null });
    const parsed = Body.safeParse(req.body);
    const phone = parsed.success ? normaliseIndianMobile(parsed.data.phone) : null;
    const otp = phone ? opts.provider.latest(phone) : undefined;
    if (!otp) return reply.code(404).send({ otp: null });
    return { otp };
  });
}

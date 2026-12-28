/**
 * Supabase Auth "Send Email" HTTP hook (FR-AUTH-01 since migration 0069; docs/05 §8.22).
 *
 * Supabase Auth calls this instead of sending an email itself, with `{ user, email_data }` signed
 * with Standard Webhooks (https://supabase.com/docs/guides/auth/auth-hooks/send-email-hook). We
 * verify the signature over the RAW body, dedupe by `webhook-id`, apply our own limits and bans
 * (they cannot be bypassed by calling Auth directly) and send the 6-digit code with our email
 * provider. Only codes are ever sent, never a link: a link in a mailbox can be opened by scanners.
 *
 * Which code goes where: `token` belongs to the address in `user.email`. For an address change with
 * both addresses confirmed, Auth sends two pairs whose names are crossed (Supabase's own docs):
 * the CURRENT address gets `token`, the NEW one (`user.new_email`) gets `token_new`.
 *
 * This plugin must stay encapsulated: its raw-body JSON parser would otherwise apply to every
 * route. Never logs an address or a code.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Locale } from '@flatrimony/i18n';
import { normaliseEmail } from '@flatrimony/shared';
import type { EmailProvider } from '@flatrimony/texting';
import { verifyWebhook } from '../../lib/standard-webhooks.js';
import { withDeadline } from '../../lib/deadline.js';
import type { SendCodeGate } from '../auth/otp-guard.js';
import { codeEmail } from './code-email.js';

const Code = z.string().regex(/^\d{6}$/);
const Payload = z.object({
  user: z
    .object({
      id: z.uuid(),
      email: z.string().optional(),
      new_email: z.string().optional(),
      user_metadata: z.object({ language: z.unknown() }).partial().loose().nullish(),
    })
    .loose(),
  email_data: z
    .object({
      token: z.string().optional(),
      token_new: z.string().optional(),
      email_action_type: z.string(),
    })
    .loose(),
});

/** Sign-in and sign-up codes. Links, passwords and reauthentication are not used: refused. */
const SIGN_IN = new Set(['signup', 'magiclink', 'email']);

export interface SendEmailHookOptions {
  keys: readonly Buffer[];
  provider: EmailProvider;
  gate: SendCodeGate;
  nowSeconds?: () => number;
  /** Give up on the ban lookup after this long and fail closed. */
  gateTimeoutMs?: number;
  /** Auth gives the whole hook 5 s. */
  providerTimeoutMs?: number;
}

const REPLAY_WINDOW_SECONDS = 600;

function hookError(reply: FastifyReply, httpCode: number, message: string, retry = false) {
  // Auth retries a 503 only when this header is present (up to 3 times within its 5 s).
  if (retry) reply.header('retry-after', '1');
  return reply
    .code(httpCode)
    .type('application/json')
    .send({ error: { http_code: httpCode, message } });
}

export async function sendEmailHookRoutes(app: FastifyInstance, opts: SendEmailHookOptions) {
  const nowSeconds = opts.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const deliveries = new Map<string, { state: 'in_flight' | 'done'; at: number }>();

  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer', bodyLimit: 20 * 1024 },
    (_req, body, done) => done(null, body),
  );
  app.setErrorHandler((err: { statusCode?: number }, req, reply) => {
    const status =
      err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ error: (err as Error).name }, 'send-email hook error');
    return hookError(reply, status, 'Bad request');
  });

  app.post(
    '/webhooks/auth/send-email',
    { config: { rateLimit: false }, bodyLimit: 20 * 1024 },
    async (req, reply) => {
      const now = nowSeconds();
      if (!Buffer.isBuffer(req.body))
        return hookError(reply, 415, 'Content-Type must be application/json');
      const verdict = verifyWebhook(req.headers, req.body, opts.keys, now);
      if (!verdict.ok) {
        req.log.warn({ reason: verdict.reason }, 'send-email hook rejected');
        return hookError(reply, 401, 'Invalid webhook signature');
      }
      for (const [id, d] of deliveries)
        if (now - d.at > REPLAY_WINDOW_SECONDS) deliveries.delete(id);
      const previous = deliveries.get(verdict.id);
      if (previous?.state === 'done') return reply.code(200).send({});
      if (previous) return hookError(reply, 503, 'Delivery already in progress', true);

      let payload: z.infer<typeof Payload>;
      try {
        payload = Payload.parse(JSON.parse(req.body.toString('utf8')));
      } catch {
        return hookError(reply, 400, 'Malformed hook payload');
      }
      const { user, email_data: data } = payload;
      // News about the account ("your email was changed"…): not sent, and never an error for Auth.
      if (data.email_action_type.endsWith('_notification')) return reply.code(200).send({});
      const messages: { to: string; code: string; kind: 'sign_in' | 'change' }[] = [];
      if (SIGN_IN.has(data.email_action_type))
        messages.push({ to: user.email ?? '', code: data.token ?? '', kind: 'sign_in' });
      else if (data.email_action_type === 'email_change') {
        if (user.email) messages.push({ to: user.email, code: data.token ?? '', kind: 'change' });
        messages.push({ to: user.new_email ?? '', code: data.token_new ?? '', kind: 'change' });
      } else return hookError(reply, 400, 'This email is not sent');
      if (messages.some((m) => !normaliseEmail(m.to) || !Code.safeParse(m.code).success))
        return hookError(reply, 400, 'Malformed hook payload');

      // Claimed before any await, so a concurrent duplicate sees it in flight.
      deliveries.set(verdict.id, { state: 'in_flight', at: now });
      const locale: Locale = user.user_metadata?.language === 'hi' ? 'hi' : 'en';
      try {
        for (const m of messages)
          if (!(await withDeadline(opts.gate.check(m.to), opts.gateTimeoutMs ?? 1_000)).ok) {
            deliveries.delete(verdict.id);
            // One answer for "banned" and "over the limit" (no oracle).
            req.log.info({ userId: user.id, event: 'otp.refused' }, 'send-email hook: refused');
            return hookError(reply, 403, 'A code is not available for this address');
          }
        await Promise.all(
          messages.map((m, i) =>
            opts.provider.send(
              {
                to: m.to,
                ...codeEmail(locale, m.kind, m.code),
                idempotencyKey: `auth-code-${verdict.id}-${i}`,
              },
              AbortSignal.timeout(opts.providerTimeoutMs ?? 2_500),
            ),
          ),
        );
      } catch (err) {
        deliveries.delete(verdict.id);
        req.log.error(
          { userId: user.id, provider: opts.provider.name, error: (err as Error).name },
          'sign-in code not sent',
        );
        return hookError(reply, 503, 'The code could not be sent', true);
      }
      deliveries.set(verdict.id, { state: 'done', at: now });
      for (const m of messages) opts.gate.recordSent(m.to);
      // `otp.sent` feeds the code-pumping alert (infra/terraform/modules/platform/monitoring.tf).
      req.log.info(
        { userId: user.id, provider: opts.provider.name, event: 'otp.sent' },
        'sign-in code sent',
      );
      return reply.code(200).send({});
    },
  );
}

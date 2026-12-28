/**
 * Transactional email: sign-in codes, safety emails to trusted contacts (sent by the API, retried by
 * the worker), and work and college email links (T3.3, FR-VER-05). `mock` is the
 * default for local development and CI and is refused in production at startup; `resend` sends
 * through Resend's HTTP API (T16.6; docs/launch/lean-launch-plan.md).
 *
 * Never log addresses, links or tokens (docs/03 §13.1).
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  /** Optional HTML alternative (the plain text is always sent too). */
  html?: string;
  /**
   * A stable id for this send (for example the verification id). Providers that support it use it
   * so a retried request does not deliver twice. Never put an address or token in it.
   */
  idempotencyKey?: string;
}

export interface EmailProvider {
  readonly name: string;
  /**
   * Sends one message. Errors must not carry the address or the body in `message` or `name`: the
   * caller logs `err.name` only.
   */
  send(message: EmailMessage, signal?: AbortSignal): Promise<void>;
}

/** The provider could not take the message (try again later: rate limit, outage, timeout). */
export class EmailUnavailable extends Error {
  readonly retryable = true;
  constructor() {
    super('email_unavailable');
    this.name = 'EmailUnavailable';
  }
}

/** The provider refused the message (bad sender, bad key, bad address): retrying will not help. */
export class EmailRejected extends Error {
  readonly retryable = false;
  constructor() {
    super('email_rejected');
    this.name = 'EmailRejected';
  }
}

/** In-memory outbox for local development and tests: the latest message per address, briefly. */
export interface MockEmailProvider extends EmailProvider {
  latest(to: string, nowMs?: number): EmailMessage | undefined;
  readonly sentCount: number;
  /** Tests: make the next sends to this address fail. */
  failFor(to: string, times?: number): void;
}

export function mockEmailProvider(
  opts: { ttlMs?: number; now?: () => number; fail?: () => boolean } = {},
): MockEmailProvider {
  const ttlMs = opts.ttlMs ?? 24 * 60 * 60_000;
  const now = opts.now ?? Date.now;
  const outbox = new Map<string, { message: EmailMessage; at: number }>();
  const failures = new Map<string, number>();
  let sentCount = 0;
  const key = (to: string) => to.trim().toLowerCase();
  return {
    name: 'mock',
    async send(message, signal) {
      signal?.throwIfAborted();
      const left = failures.get(key(message.to)) ?? 0;
      if (left > 0) failures.set(key(message.to), left - 1);
      if (left > 0 || opts.fail?.()) throw new EmailUnavailable();
      sentCount += 1;
      for (const [k, v] of outbox) if (now() - v.at > ttlMs) outbox.delete(k);
      outbox.set(key(message.to), { message, at: now() });
    },
    latest(to, nowMs = now()) {
      const entry = outbox.get(key(to));
      return entry && nowMs - entry.at <= ttlMs ? entry.message : undefined;
    },
    get sentCount() {
      return sentCount;
    },
    failFor(to, times = 1) {
      failures.set(key(to), times);
    },
  };
}

export function isMockEmailProvider(p: EmailProvider): p is MockEmailProvider {
  return p.name === 'mock' && typeof (p as Partial<MockEmailProvider>).latest === 'function';
}

export interface ResendConfig {
  apiKey: string;
  /** The sender, for example `Flatrimony <no-reply@flatrimony.in>`; the domain must be verified. */
  from: string;
  replyTo?: string;
  /** Tests inject a fake. */
  fetch?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

const RESEND_TIMEOUT_MS = 8_000;

/**
 * Resend's HTTP API: POST /emails with a Bearer API key, `from`, `to`, `subject`, `text`, `html`,
 * `reply_to` and an `Idempotency-Key` header (1 to 256 characters, kept for 24 hours).
 * Docs: https://resend.com/docs/api-reference/emails/send-email and
 * https://resend.com/docs/api-reference/errors (400/401/403/422 are ours to fix; 409 means the same
 * idempotency key is in flight; 429 and 5xx are worth retrying later).
 *
 * Nothing about the message goes into a thrown error or a log line: only the error class name.
 */
export function resendEmailProvider(cfg: ResendConfig): EmailProvider {
  const doFetch = cfg.fetch ?? fetch;
  const url = `${(cfg.baseUrl ?? 'https://api.resend.com').replace(/\/+$/, '')}/emails`;
  return {
    name: 'resend',
    async send(message, signal) {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(cfg.timeoutMs ?? RESEND_TIMEOUT_MS);
      const headers: Record<string, string> = {
        authorization: `Bearer ${cfg.apiKey}`,
        'content-type': 'application/json',
      };
      if (message.idempotencyKey) headers['idempotency-key'] = message.idempotencyKey.slice(0, 256);
      const body: Record<string, unknown> = {
        from: cfg.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
      };
      if (message.html) body.html = message.html;
      if (cfg.replyTo) body.reply_to = cfg.replyTo;
      let res: Response;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch {
        // Timeout, abort or network failure.
        throw new EmailUnavailable();
      }
      // The body is never read: it can echo the address.
      void res.body?.cancel().catch(() => undefined);
      if (res.ok) return;
      // 409 is a concurrent request with the same key: a retry shortly after is fine.
      if (res.status === 429 || res.status === 409 || res.status >= 500)
        throw new EmailUnavailable();
      throw new EmailRejected();
    },
  };
}

/** Picks the provider named by EMAIL_PROVIDER. `resend` needs its config (checked in loadEnv). */
export function createEmailProvider(name: 'mock' | 'resend', resend?: ResendConfig): EmailProvider {
  switch (name) {
    case 'mock':
      return mockEmailProvider();
    case 'resend':
      if (!resend) throw new Error('EMAIL_PROVIDER=resend needs RESEND_API_KEY and EMAIL_FROM');
      return resendEmailProvider(resend);
  }
}

/** The settings the email sender reads (a subset of the API's and the worker's). */
export interface EmailSettings {
  EMAIL_PROVIDER: 'mock' | 'resend';
  RESEND_API_KEY?: string | undefined;
  EMAIL_FROM?: string | undefined;
  EMAIL_REPLY_TO?: string | undefined;
}

export function emailProviderFromEnv(env: EmailSettings): EmailProvider {
  return createEmailProvider(
    env.EMAIL_PROVIDER,
    env.RESEND_API_KEY && env.EMAIL_FROM
      ? {
          apiKey: env.RESEND_API_KEY,
          from: env.EMAIL_FROM,
          ...(env.EMAIL_REPLY_TO ? { replyTo: env.EMAIL_REPLY_TO } : {}),
        }
      : undefined,
  );
}

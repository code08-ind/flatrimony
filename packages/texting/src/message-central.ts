/**
 * Message Central SMS (the sign-in code fallback, and safety texts when WhatsApp fails; T16.1).
 *
 * VerifyNow cannot be used here: it generates and checks its own code, and Supabase Auth must stay
 * the one that issues ours. So this uses Message Now, the plain SMS API, with our own text:
 *   token: GET  https://cpaas.messagecentral.com/auth/v1/authentication/token?customerId&key&scope=NEW&country=91
 *   send:  POST https://cpaas.messagecentral.com/verification/v3/send  (header `authToken`)
 *          query: countryCode, mobileNumber, flowType=SMS, type=SMS, senderId, message, messageType,
 *          optional templateId + entityId (both or neither)
 * Docs: https://www.messagecentral.com/product/message-now/api and
 * https://www.messagecentral.com/product/verify-now/api-india (success is HTTP 200 with
 * `responseCode: 200` and `data.responseCode: "200"`).
 *
 * UNCONFIRMED: the token's lifetime (we refresh on a 401 and every 50 minutes); the token's field
 * name in the response (the sample shows `authToken: null`; we accept `data.authToken` or
 * `authToken`); whether a plain SMS can go under Message Central's own DLT registration, and which
 * template and entity ids apply (ask support@messagecentral.com). The vendor takes the number and
 * the text as QUERY parameters, so they can appear in vendor-side request logs; nothing here logs
 * them, and errors are named `MessageCentralError<code>` only.
 */
import type { SafetyTexter, SmsProvider } from './index.js';

export interface MessageCentralConfig {
  customerId: string;
  /** The Base64-encoded password, as the token call wants it. */
  key: string;
  senderId: string;
  /** The code text; `{otp}` is replaced by the code. */
  otpMessage: string;
  templateId?: string;
  entityId?: string;
  /** One send (default 1.4 s) and one token call (1.2 s): see the time budget in index.ts. */
  timeoutMs?: number;
  tokenTimeoutMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

const BASE = 'https://cpaas.messagecentral.com';
const TOKEN_TTL_MS = 50 * 60_000;

function mcError(code: string | number): Error {
  return Object.assign(new Error('sms send failed'), {
    name: `MessageCentralError${String(code).replace(/\D/g, '') || 'Unknown'}`,
  });
}

function createSender(cfg: MessageCentralConfig) {
  const doFetch = cfg.fetchImpl ?? fetch;
  const now = cfg.now ?? Date.now;
  let token: { value: string; at: number } | undefined;

  async function call(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      return await doFetch(url, {
        ...init,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw mcError('Network');
    }
  }

  async function authToken(signal?: AbortSignal, force = false): Promise<string> {
    if (!force && token && now() - token.at < TOKEN_TTL_MS) return token.value;
    const q = new URLSearchParams({
      customerId: cfg.customerId,
      key: cfg.key,
      scope: 'NEW',
      country: '91',
    });
    const res = await call(
      `${BASE}/auth/v1/authentication/token?${q}`,
      { method: 'GET', headers: { accept: '*/*' } },
      cfg.tokenTimeoutMs ?? 1_200,
      signal,
    );
    const body = (await res.json().catch(() => null)) as {
      authToken?: unknown;
      data?: { authToken?: unknown };
    } | null;
    const value = body?.data?.authToken ?? body?.authToken;
    if (!res.ok || typeof value !== 'string' || !value) throw mcError(res.status);
    token = { value, at: now() };
    return value;
  }

  async function post(phone: string, message: string, messageType: string, signal?: AbortSignal) {
    const digits = phone.replace(/\D/g, '');
    const national = digits.startsWith('91') ? digits.slice(2) : digits;
    const q = new URLSearchParams({
      countryCode: '91',
      mobileNumber: national,
      flowType: 'SMS',
      type: 'SMS',
      senderId: cfg.senderId,
      message,
      messageType,
    });
    if (cfg.templateId && cfg.entityId) {
      q.set('templateId', cfg.templateId);
      q.set('entityId', cfg.entityId);
    }
    const attempt = async (force: boolean) => {
      const t = await authToken(signal, force);
      return call(
        `${BASE}/verification/v3/send?${q}`,
        { method: 'POST', headers: { authToken: t } },
        cfg.timeoutMs ?? 1_400,
        signal,
      );
    };
    let res = await attempt(false);
    if (res.status === 401) res = await attempt(true);
    const body = (await res.json().catch(() => null)) as {
      responseCode?: unknown;
      data?: { responseCode?: unknown };
    } | null;
    const ok =
      res.ok &&
      Number(body?.responseCode) === 200 &&
      Number(body?.data?.responseCode ?? 200) === 200;
    if (!ok) throw mcError(Number(body?.data?.responseCode ?? body?.responseCode) || res.status);
  }
  return post;
}

export function messageCentralOtpProvider(cfg: MessageCentralConfig): SmsProvider {
  if (!cfg.otpMessage.includes('{otp}'))
    throw new Error('MESSAGE_CENTRAL_OTP_MESSAGE must contain {otp}');
  const post = createSender(cfg);
  return {
    name: 'message_central',
    async sendOtp({ phone, otp }, signal) {
      signal?.throwIfAborted();
      return post(phone, cfg.otpMessage.replaceAll('{otp}', otp), 'OTP', signal);
    },
  };
}

export function messageCentralSafetyTexter(cfg: MessageCentralConfig): SafetyTexter {
  const post = createSender(cfg);
  return {
    name: 'message_central',
    async send({ phone, text }, signal) {
      signal?.throwIfAborted();
      return post(phone, text, 'TRANSACTION', signal);
    },
  };
}

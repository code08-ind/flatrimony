/**
 * Delivery of sign-in codes (FR-AUTH-01) and safety texts: a mock for local and CI, WhatsApp
 * (Meta Cloud API, whatsapp.ts) and Message Central SMS (message-central.ts, the fallback; it sends
 * under its own DLT registration). The API sends both kinds; the worker retries the safety texts.
 * The mock is refused in production at startup.
 *
 * Time budget: Supabase Auth gives the Send SMS hook 5 s and the hook gives the
 * provider 4 s. WhatsApp 1.2 s, then a Message Central token 1.2 s and its send 1.4 s is 3.8 s, so
 * the fallback still finishes when every call is slow.
 *
 * Never log phone numbers or OTPs (docs/03 §13.1).
 */
import {
  messageCentralOtpProvider,
  messageCentralSafetyTexter,
  type MessageCentralConfig,
} from './message-central.js';
import { whatsappOtpProvider, whatsappSafetyTexter, type WhatsAppConfig } from './whatsapp.js';

export interface SmsProvider {
  readonly name: string;
  /**
   * Sends the OTP. Must honour `signal` (abort the HTTP call) so a timed-out send is not completed
   * after the hook has already told Auth to retry. Errors must not carry the phone number or OTP in
   * `name`; the hook logs only `err.name`.
   */
  sendOtp(message: OtpMessage, signal?: AbortSignal): Promise<void>;
}

export type OtpChannel = 'whatsapp' | 'sms';

export interface OtpMessage {
  phone: string;
  otp: string;
  /** Where the member asked for it (default WhatsApp, then SMS if that fails at once). */
  channel?: OtpChannel;
  /** The member's language, for the WhatsApp template. */
  language?: 'en' | 'hi';
}

/** In-memory outbox for local development and tests. Keeps only the latest OTP per phone, briefly. */
export interface MockSmsProvider extends SmsProvider {
  latest(phone: string, nowMs?: number): string | undefined;
  readonly sentCount: number;
}

export function mockSmsProvider(
  opts: { ttlMs?: number; now?: () => number } = {},
): MockSmsProvider {
  const ttlMs = opts.ttlMs ?? 10 * 60_000;
  const now = opts.now ?? Date.now;
  const outbox = new Map<string, { otp: string; at: number }>();
  let sentCount = 0;
  return {
    name: 'mock',
    async sendOtp({ phone, otp }, signal) {
      signal?.throwIfAborted();
      sentCount += 1;
      outbox.set(phone, { otp, at: now() });
      for (const [p, v] of outbox) if (now() - v.at > ttlMs) outbox.delete(p);
    },
    latest(phone, nowMs = now()) {
      const entry = outbox.get(phone);
      return entry && nowMs - entry.at <= ttlMs ? entry.otp : undefined;
    },
    get sentCount() {
      return sentCount;
    },
  };
}

export function isMockSmsProvider(p: SmsProvider): p is MockSmsProvider {
  return p.name === 'mock' && typeof (p as Partial<MockSmsProvider>).latest === 'function';
}

const isAbort = (err: unknown) =>
  (err as { name?: string } | null)?.name === 'AbortError' ||
  (err as { name?: string } | null)?.name === 'TimeoutError';

/**
 * WhatsApp first (unless the member asked for SMS); when WhatsApp fails at once (not on the
 * caller's own abort), the same code goes by SMS. `onFallback` receives the error name only.
 */
export function routedSmsProvider(opts: {
  whatsapp?: SmsProvider;
  sms?: SmsProvider;
  onFallback?: (errorName: string) => void;
}): SmsProvider {
  const { whatsapp, sms } = opts;
  return {
    name: whatsapp && sms ? 'whatsapp+sms' : ((whatsapp ?? sms)?.name ?? 'none'),
    async sendOtp(message, signal) {
      const wantSms = message.channel === 'sms';
      if (whatsapp && !wantSms) {
        try {
          return await whatsapp.sendOtp(message, signal);
        } catch (err) {
          if (!sms || signal?.aborted || isAbort(err)) throw err;
          opts.onFallback?.((err as Error).name);
        }
      }
      const route = sms ?? whatsapp;
      if (!route) throw Object.assign(new Error('no route'), { name: 'NoSmsRoute' });
      return route.sendOtp(message, signal);
    },
  };
}

/** The settings the real providers read (a subset of Env). */
export interface SmsSettings {
  /** `none`: phone sign-in, number sharing and texts are off (since migration 0069). */
  SMS_PROVIDER: 'none' | 'mock' | 'whatsapp' | 'message_central';
  WHATSAPP_ACCESS_TOKEN?: string | undefined;
  WHATSAPP_PHONE_NUMBER_ID?: string | undefined;
  WHATSAPP_OTP_TEMPLATE?: string | undefined;
  WHATSAPP_TEMPLATE_LANGUAGE?: string | undefined;
  WHATSAPP_SAFETY_VISIT_TEMPLATE?: string | undefined;
  WHATSAPP_SAFETY_SOS_TEMPLATE?: string | undefined;
  WHATSAPP_API_VERSION?: string | undefined;
  MESSAGE_CENTRAL_CUSTOMER_ID?: string | undefined;
  MESSAGE_CENTRAL_KEY?: string | undefined;
  MESSAGE_CENTRAL_SENDER_ID?: string | undefined;
  MESSAGE_CENTRAL_TEMPLATE_ID?: string | undefined;
  MESSAGE_CENTRAL_ENTITY_ID?: string | undefined;
  MESSAGE_CENTRAL_OTP_MESSAGE?: string | undefined;
}

function whatsappConfig(s: SmsSettings, fetchImpl?: typeof fetch): WhatsAppConfig | undefined {
  if (s.SMS_PROVIDER !== 'whatsapp') return undefined;
  if (!s.WHATSAPP_ACCESS_TOKEN || !s.WHATSAPP_PHONE_NUMBER_ID || !s.WHATSAPP_OTP_TEMPLATE)
    throw new Error('WhatsApp settings are incomplete');
  return {
    accessToken: s.WHATSAPP_ACCESS_TOKEN,
    phoneNumberId: s.WHATSAPP_PHONE_NUMBER_ID,
    otpTemplate: s.WHATSAPP_OTP_TEMPLATE,
    ...(s.WHATSAPP_TEMPLATE_LANGUAGE ? { defaultLanguage: s.WHATSAPP_TEMPLATE_LANGUAGE } : {}),
    ...(s.WHATSAPP_SAFETY_VISIT_TEMPLATE
      ? { visitTemplate: s.WHATSAPP_SAFETY_VISIT_TEMPLATE }
      : {}),
    ...(s.WHATSAPP_SAFETY_SOS_TEMPLATE ? { sosTemplate: s.WHATSAPP_SAFETY_SOS_TEMPLATE } : {}),
    ...(s.WHATSAPP_API_VERSION ? { apiVersion: s.WHATSAPP_API_VERSION } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  };
}

function messageCentralConfig(
  s: SmsSettings,
  fetchImpl?: typeof fetch,
): MessageCentralConfig | undefined {
  if (
    !s.MESSAGE_CENTRAL_CUSTOMER_ID ||
    !s.MESSAGE_CENTRAL_KEY ||
    !s.MESSAGE_CENTRAL_SENDER_ID ||
    !s.MESSAGE_CENTRAL_OTP_MESSAGE
  )
    return undefined;
  return {
    customerId: s.MESSAGE_CENTRAL_CUSTOMER_ID,
    key: s.MESSAGE_CENTRAL_KEY,
    senderId: s.MESSAGE_CENTRAL_SENDER_ID,
    otpMessage: s.MESSAGE_CENTRAL_OTP_MESSAGE,
    ...(s.MESSAGE_CENTRAL_TEMPLATE_ID && s.MESSAGE_CENTRAL_ENTITY_ID
      ? { templateId: s.MESSAGE_CENTRAL_TEMPLATE_ID, entityId: s.MESSAGE_CENTRAL_ENTITY_ID }
      : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  };
}

/** What is wrong with the settings (names only), or null. The API and the worker refuse to start. */
export function smsSettingsProblem(s: SmsSettings): string | null {
  if (s.SMS_PROVIDER === 'none') return null;
  const mc = [
    s.MESSAGE_CENTRAL_CUSTOMER_ID,
    s.MESSAGE_CENTRAL_KEY,
    s.MESSAGE_CENTRAL_SENDER_ID,
    s.MESSAGE_CENTRAL_OTP_MESSAGE,
  ];
  if (
    s.SMS_PROVIDER === 'whatsapp' &&
    !(s.WHATSAPP_ACCESS_TOKEN && s.WHATSAPP_PHONE_NUMBER_ID && s.WHATSAPP_OTP_TEMPLATE)
  )
    return 'SMS_PROVIDER=whatsapp needs WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_OTP_TEMPLATE';
  if (s.SMS_PROVIDER === 'message_central' && !mc.every(Boolean))
    return 'SMS_PROVIDER=message_central needs MESSAGE_CENTRAL_CUSTOMER_ID, MESSAGE_CENTRAL_KEY, MESSAGE_CENTRAL_SENDER_ID and MESSAGE_CENTRAL_OTP_MESSAGE';
  if (s.SMS_PROVIDER !== 'mock' && mc.some(Boolean) && !mc.every(Boolean))
    return 'MESSAGE_CENTRAL_* settings are incomplete';
  if (!s.MESSAGE_CENTRAL_TEMPLATE_ID !== !s.MESSAGE_CENTRAL_ENTITY_ID)
    return 'MESSAGE_CENTRAL_TEMPLATE_ID and MESSAGE_CENTRAL_ENTITY_ID go together';
  // Without a template a WhatsApp safety text always fails, so an SOS would reach nobody.
  if (
    s.SMS_PROVIDER === 'whatsapp' &&
    !(s.WHATSAPP_SAFETY_VISIT_TEMPLATE && s.WHATSAPP_SAFETY_SOS_TEMPLATE) &&
    !mc.every(Boolean)
  )
    return 'SMS_PROVIDER=whatsapp needs WHATSAPP_SAFETY_VISIT_TEMPLATE and WHATSAPP_SAFETY_SOS_TEMPLATE, or the MESSAGE_CENTRAL_* settings, for safety texts';
  return null;
}

/** Picks the provider named by SMS_PROVIDER. */
export function createSmsProvider(
  settings: SmsSettings | 'mock',
  hooks: { onFallback?: (errorName: string) => void; fetchImpl?: typeof fetch } = {},
): SmsProvider {
  if (settings === 'mock' || settings.SMS_PROVIDER === 'mock') return mockSmsProvider();
  const wa = whatsappConfig(settings, hooks.fetchImpl);
  const mc = messageCentralConfig(settings, hooks.fetchImpl);
  return routedSmsProvider({
    ...(wa ? { whatsapp: whatsappOtpProvider(wa) } : {}),
    ...(mc ? { sms: messageCentralOtpProvider(mc) } : {}),
    ...(hooks.onFallback ? { onFallback: hooks.onFallback } : {}),
  });
}

/** The texter for trusted contacts and SOS, from the same settings. */
export function createSafetyTexter(
  settings: SmsSettings,
  hooks: { onFallback?: (errorName: string) => void; fetchImpl?: typeof fetch } = {},
): SafetyTexter {
  if (settings.SMS_PROVIDER === 'mock') return mockSafetyTexter();
  const wa = whatsappConfig(settings, hooks.fetchImpl);
  const mc = messageCentralConfig(settings, hooks.fetchImpl);
  const whatsapp = wa ? whatsappSafetyTexter(wa) : undefined;
  const sms = mc ? messageCentralSafetyTexter(mc) : undefined;
  return {
    name: whatsapp && sms ? 'whatsapp+sms' : ((whatsapp ?? sms)?.name ?? 'none'),
    async send(message, signal) {
      if (whatsapp) {
        try {
          return await whatsapp.send(message, signal);
        } catch (err) {
          if (!sms || signal?.aborted || isAbort(err)) throw err;
          hooks.onFallback?.((err as Error).name);
        }
      }
      const route = sms ?? whatsapp;
      if (!route) throw Object.assign(new Error('no route'), { name: 'NoSmsRoute' });
      return route.send(message, signal);
    },
  };
}

/**
 * Texts to trusted contacts (FR-SAFE-02, 03): the safety link, or an SOS. WhatsApp utility
 * templates first, SMS after. Never log the number or the text (the link is a secret).
 */
export interface SafetyTexter {
  readonly name: string;
  send(message: SafetyMessage, signal?: AbortSignal): Promise<void>;
}

export interface SafetyMessage {
  phone: string;
  /** The full text, for SMS. */
  text: string;
  /** What it is and its parts, for the WhatsApp utility template ({{1}} name, {{2}} link). */
  kind?: 'visit' | 'sos';
  name?: string;
  url?: string;
  locale?: 'en' | 'hi';
}

/** Keeps the latest text per number, briefly, for local development and tests. */
export interface MockSafetyTexter extends SafetyTexter {
  latest(phone: string): string | undefined;
  readonly sentCount: number;
  /** Tests: make the next sends to this number fail. */
  failFor(phone: string, times?: number): void;
}

export function mockSafetyTexter(
  opts: { ttlMs?: number; now?: () => number } = {},
): MockSafetyTexter {
  const ttlMs = opts.ttlMs ?? 3 * 60 * 60_000;
  const now = opts.now ?? Date.now;
  const outbox = new Map<string, { text: string; at: number }>();
  const failures = new Map<string, number>();
  let sentCount = 0;
  return {
    name: 'mock',
    async send({ phone, text }, signal) {
      signal?.throwIfAborted();
      const left = failures.get(phone) ?? 0;
      if (left > 0) {
        failures.set(phone, left - 1);
        throw Object.assign(new Error('mock send failed'), { name: 'SmsSendError' });
      }
      sentCount += 1;
      outbox.set(phone, { text, at: now() });
      for (const [p, v] of outbox) if (now() - v.at > ttlMs) outbox.delete(p);
    },
    latest(phone) {
      const entry = outbox.get(phone);
      return entry && now() - entry.at <= ttlMs ? entry.text : undefined;
    },
    get sentCount() {
      return sentCount;
    },
    failFor(phone, times = 1) {
      failures.set(phone, times);
    },
  };
}

export function isMockSafetyTexter(t: SafetyTexter): t is MockSafetyTexter {
  return t.name === 'mock' && typeof (t as Partial<MockSafetyTexter>).latest === 'function';
}

export {
  messageCentralOtpProvider,
  messageCentralSafetyTexter,
  type MessageCentralConfig,
} from './message-central.js';
export { whatsappOtpProvider, whatsappSafetyTexter, type WhatsAppConfig } from './whatsapp.js';
export * from './email.js';

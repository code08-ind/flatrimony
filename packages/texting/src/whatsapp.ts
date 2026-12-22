/**
 * WhatsApp Cloud API (Meta) sender for sign-in codes and safety texts (T16.1; FR-AUTH-01,
 * FR-SAFE-02, 03).
 *
 * Docs: POST https://graph.facebook.com/{version}/{phone-number-id}/messages with
 * `Authorization: Bearer <token>`; success carries `messages[0].id`
 * (https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages). Authentication
 * templates and the copy-code button:
 * https://developers.facebook.com/docs/whatsapp/business-management-api/authentication-templates/
 * Language codes: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/supported-languages
 *
 * UNCONFIRMED against the live docs (those pages did not load when this was written): the send
 * payload of an authentication template (body parameter plus a `url` button parameter at index 0,
 * the shape Meta's published samples use), whether `to` may carry a `+` (digits only are sent), and
 * the error body shape (`error.code`). Check these on the first staging send.
 *
 * Never logs or puts in an error: the number, the code, the text, the token. Errors are named
 * `WhatsAppError<code>` (Meta's numeric error code when there is one, else the HTTP status).
 */
import type { SafetyTexter, SmsProvider } from './index.js';

export interface WhatsAppConfig {
  accessToken: string;
  phoneNumberId: string;
  otpTemplate: string;
  /** Fallback template language (default `en`); `hi` is used for members who read Hindi. */
  defaultLanguage?: string;
  visitTemplate?: string;
  sosTemplate?: string;
  apiVersion?: string;
  /** Default 1.2 s: see the time budget in index.ts. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const BASE = 'https://graph.facebook.com';

function whatsappError(code: string | number): Error {
  return Object.assign(new Error('whatsapp send failed'), {
    name: `WhatsAppError${String(code).replace(/\D/g, '') || 'Unknown'}`,
  });
}

type Param = { type: 'text'; text: string };
type Component =
  | { type: 'body'; parameters: Param[] }
  | { type: 'button'; sub_type: 'url'; index: '0'; parameters: Param[] };

function createSender(cfg: WhatsAppConfig) {
  const doFetch = cfg.fetchImpl ?? fetch;
  const url = `${BASE}/${cfg.apiVersion ?? 'v25.0'}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
  return async function sendTemplate(
    message: { phone: string; template: string; language: string; components: Component[] },
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(cfg.timeoutMs ?? 1_200);
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${cfg.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: message.phone.replace(/\D/g, ''),
          type: 'template',
          template: {
            name: message.template,
            language: { code: message.language },
            components: message.components,
          },
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw whatsappError('Network');
    }
    const body = (await res.json().catch(() => null)) as {
      messages?: { id?: unknown }[];
      error?: { code?: unknown };
    } | null;
    if (!res.ok || typeof body?.messages?.[0]?.id !== 'string') {
      const code = body?.error?.code;
      throw whatsappError(typeof code === 'number' || typeof code === 'string' ? code : res.status);
    }
  };
}

const text = (value: string): Param => ({ type: 'text', text: value });

/** Template language for a member: Hindi when they use it, else the configured default. */
function language(cfg: WhatsAppConfig, wanted?: string): string {
  return wanted === 'hi' ? 'hi' : (cfg.defaultLanguage ?? 'en');
}

export function whatsappOtpProvider(cfg: WhatsAppConfig): SmsProvider {
  const send = createSender(cfg);
  return {
    name: 'whatsapp',
    async sendOtp({ phone, otp, language: wanted }, signal) {
      return send(
        {
          phone,
          template: cfg.otpTemplate,
          language: language(cfg, wanted),
          components: [
            { type: 'body', parameters: [text(otp)] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [text(otp)] },
          ],
        },
        signal,
      );
    },
  };
}

/** Trusted-contact texts as UTILITY templates; `{{1}}` is the member's first name, `{{2}}` the link. */
export function whatsappSafetyTexter(cfg: WhatsAppConfig): SafetyTexter {
  const send = createSender(cfg);
  return {
    name: 'whatsapp',
    async send(message, signal) {
      const template = message.kind === 'sos' ? cfg.sosTemplate : cfg.visitTemplate;
      // No template, or a text from an older caller: let the next route (SMS) take it.
      if (!template || !message.kind || message.name === undefined || !message.url)
        throw whatsappError('NoTemplate');
      return send(
        {
          phone: message.phone,
          template,
          language: language(cfg, message.locale),
          components: [{ type: 'body', parameters: [text(message.name), text(message.url)] }],
        },
        signal,
      );
    },
  };
}

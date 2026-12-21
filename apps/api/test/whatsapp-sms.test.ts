import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import {
  messageCentralOtpProvider,
  messageCentralSafetyTexter,
} from '../src/lib/message-central.js';
import {
  createSafetyTexter,
  createSmsProvider,
  routedSmsProvider,
  type SmsProvider,
  type SmsSettings,
} from '../src/lib/sms.js';
import { signWebhook } from '../src/lib/standard-webhooks.js';
import { whatsappOtpProvider, whatsappSafetyTexter } from '../src/lib/whatsapp.js';

const PHONE = '+919812345678';
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const WA_OK = () => json(200, { messages: [{ id: 'wamid.x' }] });
const MC_TOKEN = () => json(200, { data: { authToken: 'tok' } });
const MC_OK = () => json(200, { responseCode: 200, data: { responseCode: '200' } });

const wa = (fetchImpl: typeof fetch) => ({
  accessToken: 'access',
  phoneNumberId: '123',
  otpTemplate: 'otp_code',
  visitTemplate: 'visit',
  sosTemplate: 'sos',
  fetchImpl,
});
const mc = (fetchImpl: typeof fetch, extra = {}) => ({
  customerId: 'C-1',
  key: 'a2V5',
  senderId: 'FLTRMY',
  otpMessage: 'Your Flatrimony code is {otp}',
  fetchImpl,
  ...extra,
});

describe('WhatsApp provider', () => {
  it('sends the authentication template with the code in the body and the copy button', async () => {
    const f = vi.fn(async () => WA_OK());
    await whatsappOtpProvider(wa(f as never)).sendOtp({ phone: PHONE, otp: '123456' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v25.0/123/messages');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer access');
    const body = JSON.parse(init.body as string);
    expect(body.to).toBe('919812345678');
    expect(body.template).toEqual({
      name: 'otp_code',
      language: { code: 'en' },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: '123456' }] },
        {
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: '123456' }],
        },
      ],
    });
  });

  it('uses Hindi when the member does, else the configured default', async () => {
    const f = vi.fn(async () => WA_OK());
    const p = whatsappOtpProvider({ ...wa(f as never), defaultLanguage: 'en_IN' });
    await p.sendOtp({ phone: PHONE, otp: '123456', language: 'hi' });
    await p.sendOtp({ phone: PHONE, otp: '123456', language: 'en' });
    const langs = f.mock.calls.map(
      (c) =>
        JSON.parse((c as unknown as [string, RequestInit])[1].body as string).template.language
          .code,
    );
    expect(langs).toEqual(['hi', 'en_IN']);
  });

  it('names the error by Meta code without echoing the number or code', async () => {
    const f = async () => json(400, { error: { code: 131026, message: `to ${PHONE} 123456` } });
    const err = await whatsappOtpProvider(wa(f as never))
      .sendOtp({ phone: PHONE, otp: '123456' })
      .catch((e: Error) => e);
    expect((err as Error).name).toBe('WhatsAppError131026');
    expect(JSON.stringify([(err as Error).message, (err as Error).name])).not.toMatch(
      /9812345678|123456/,
    );
  });

  it('falls back to the HTTP status, and treats a network failure as an error', async () => {
    const a = await whatsappOtpProvider(
      wa((async () => new Response('x', { status: 503 })) as never),
    )
      .sendOtp({ phone: PHONE, otp: '123456' })
      .catch((e: Error) => e);
    expect((a as Error).name).toBe('WhatsAppError503');
    const b = await whatsappOtpProvider(
      wa((async () => {
        throw new TypeError('down');
      }) as never),
    )
      .sendOtp({ phone: PHONE, otp: '123456' })
      .catch((e: Error) => e);
    expect((b as Error).name).toBe('WhatsAppErrorUnknown');
  });

  it('rethrows the caller abort and passes the signal on', async () => {
    const c = new AbortController();
    c.abort(new Error('stop'));
    await expect(
      whatsappOtpProvider(wa((async () => WA_OK()) as never)).sendOtp(
        { phone: PHONE, otp: '123456' },
        c.signal,
      ),
    ).rejects.toThrow('stop');
  });

  it('safety texts use the utility template with name and link; no template means failure', async () => {
    const f = vi.fn(async () => WA_OK());
    const t = whatsappSafetyTexter(wa(f as never));
    await t.send({
      phone: PHONE,
      text: 't',
      kind: 'sos',
      name: 'Asha',
      url: 'https://x.test/en/s#tok',
      locale: 'hi',
    });
    const body = JSON.parse(
      (f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.template.name).toBe('sos');
    expect(body.template.language.code).toBe('hi');
    expect(body.template.components[0].parameters.map((p: { text: string }) => p.text)).toEqual([
      'Asha',
      'https://x.test/en/s#tok',
    ]);
    await t.send({ phone: PHONE, text: 't', kind: 'visit', name: 'Asha', url: 'u' });
    expect(
      JSON.parse((f.mock.calls[1] as unknown as [string, RequestInit])[1].body as string).template
        .name,
    ).toBe('visit');
    await expect(t.send({ phone: PHONE, text: 't' })).rejects.toMatchObject({
      name: 'WhatsAppErrorUnknown',
    });
    await expect(
      whatsappSafetyTexter({ ...wa(f as never), sosTemplate: undefined as never }).send({
        phone: PHONE,
        text: 't',
        kind: 'sos',
        name: 'A',
        url: 'u',
      }),
    ).rejects.toBeInstanceOf(Error);
  });
});

describe('Message Central provider', () => {
  it('gets a token once, then sends our own code as the SMS text', async () => {
    const f = vi.fn(async (url: string) =>
      url.includes('/authentication/token') ? MC_TOKEN() : MC_OK(),
    );
    const p = messageCentralOtpProvider(mc(f as never, { templateId: 'T1', entityId: 'E1' }));
    await p.sendOtp({ phone: PHONE, otp: '654321' });
    await p.sendOtp({ phone: PHONE, otp: '111111' });
    expect(f.mock.calls.filter((c) => (c[0] as string).includes('/token'))).toHaveLength(1);
    const [url, init] = f.mock.calls[1] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.pathname).toBe('/verification/v3/send');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authToken).toBe('tok');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      countryCode: '91',
      mobileNumber: '9812345678',
      flowType: 'SMS',
      type: 'SMS',
      senderId: 'FLTRMY',
      message: 'Your Flatrimony code is 654321',
      templateId: 'T1',
      entityId: 'E1',
    });
  });

  it('refreshes the token once on a 401, and after it ages', async () => {
    let sends = 0;
    let clock = 0;
    const f = vi.fn(async (url: string) => {
      if (url.includes('/token')) return MC_TOKEN();
      return ++sends === 1 ? new Response('', { status: 401 }) : MC_OK();
    });
    const p = messageCentralOtpProvider(mc(f as never, { now: () => clock }));
    await p.sendOtp({ phone: PHONE, otp: '123456' });
    expect(f.mock.calls.filter((c) => (c[0] as string).includes('/token'))).toHaveLength(2);
    clock = 51 * 60_000;
    await p.sendOtp({ phone: PHONE, otp: '123456' });
    expect(f.mock.calls.filter((c) => (c[0] as string).includes('/token'))).toHaveLength(3);
  });

  it('fails with a named error on a vendor refusal, a bad token reply or a network error', async () => {
    const refuse = async (url: string) =>
      url.includes('/token')
        ? MC_TOKEN()
        : json(200, { responseCode: 400, data: { responseCode: '501' } });
    await expect(
      messageCentralOtpProvider(mc(refuse as never)).sendOtp({ phone: PHONE, otp: '123456' }),
    ).rejects.toMatchObject({ name: 'MessageCentralError501' });
    const noToken = async () => json(200, { data: {} });
    await expect(
      messageCentralOtpProvider(mc(noToken as never)).sendOtp({ phone: PHONE, otp: '123456' }),
    ).rejects.toMatchObject({ name: 'MessageCentralError200' });
    const down = async () => {
      throw new TypeError('down');
    };
    await expect(
      messageCentralOtpProvider(mc(down as never)).sendOtp({ phone: PHONE, otp: '123456' }),
    ).rejects.toMatchObject({ name: 'MessageCentralErrorUnknown' });
  });

  it('needs {otp} in the text; sends safety texts as transaction SMS; honours abort', async () => {
    expect(() => messageCentralOtpProvider(mc(fetch, { otpMessage: 'no code' }))).toThrow(
      /\{otp\}/,
    );
    const f = vi.fn(async (url: string) => (url.includes('/token') ? MC_TOKEN() : MC_OK()));
    await messageCentralSafetyTexter(mc(f as never)).send({
      phone: PHONE,
      text: 'Help: https://x.test',
    });
    const u = new URL((f.mock.calls[1] as unknown as [string])[0]);
    expect(u.searchParams.get('messageType')).toBe('TRANSACTION');
    expect(u.searchParams.get('message')).toBe('Help: https://x.test');
    const c = new AbortController();
    c.abort(new Error('stop'));
    await expect(
      messageCentralSafetyTexter(mc(f as never)).send({ phone: PHONE, text: 't' }, c.signal),
    ).rejects.toThrow('stop');
    await expect(
      messageCentralOtpProvider(mc(f as never)).sendOtp({ phone: PHONE, otp: '123456' }, c.signal),
    ).rejects.toThrow('stop');
  });
});

describe('routing', () => {
  const rec = (name: string, fail?: Error) => {
    const sent: unknown[] = [];
    const p: SmsProvider = {
      name,
      async sendOtp(m) {
        if (fail) throw fail;
        sent.push(m);
      },
    };
    return { p, sent };
  };

  it('WhatsApp first; SMS when asked; SMS when WhatsApp fails', async () => {
    const a = rec('wa');
    const b = rec('sms');
    const r = routedSmsProvider({ whatsapp: a.p, sms: b.p });
    await r.sendOtp({ phone: PHONE, otp: '123456' });
    await r.sendOtp({ phone: PHONE, otp: '123456', channel: 'sms' });
    expect([a.sent.length, b.sent.length]).toEqual([1, 1]);
    const failing = rec('wa', Object.assign(new Error('x'), { name: 'WhatsAppError131026' }));
    const seen: string[] = [];
    const r2 = routedSmsProvider({
      whatsapp: failing.p,
      sms: b.p,
      onFallback: (n) => seen.push(n),
    });
    await r2.sendOtp({ phone: PHONE, otp: '123456' });
    expect(b.sent).toHaveLength(2);
    expect(seen).toEqual(['WhatsAppError131026']);
    expect(r2.name).toBe('whatsapp+sms');
  });

  it('does not fall back after the caller aborts, or without an SMS route', async () => {
    const b = rec('sms');
    const c = new AbortController();
    c.abort();
    const wa1 = rec('wa', new Error('x'));
    await expect(
      routedSmsProvider({ whatsapp: wa1.p, sms: b.p }).sendOtp(
        { phone: PHONE, otp: '123456' },
        c.signal,
      ),
    ).rejects.toThrow();
    expect(b.sent).toHaveLength(0);
    const timeout = rec('wa', Object.assign(new Error('t'), { name: 'TimeoutError' }));
    await expect(
      routedSmsProvider({ whatsapp: timeout.p, sms: b.p }).sendOtp({ phone: PHONE, otp: '123456' }),
    ).rejects.toThrow('t');
    await expect(
      routedSmsProvider({ whatsapp: wa1.p }).sendOtp({ phone: PHONE, otp: '123456' }),
    ).rejects.toThrow('x');
    await expect(
      routedSmsProvider({}).sendOtp({ phone: PHONE, otp: '123456' }),
    ).rejects.toMatchObject({ name: 'NoSmsRoute' });
    expect(routedSmsProvider({ sms: b.p }).name).toBe('sms');
    // SMS-only route with the code asked by WhatsApp still sends by SMS.
    await routedSmsProvider({ sms: b.p }).sendOtp({ phone: PHONE, otp: '123456' });
    expect(b.sent).toHaveLength(1);
  });

  const settings = (extra: Partial<SmsSettings> = {}): SmsSettings => ({
    SMS_PROVIDER: 'whatsapp',
    WHATSAPP_ACCESS_TOKEN: 'a',
    WHATSAPP_PHONE_NUMBER_ID: '1',
    WHATSAPP_OTP_TEMPLATE: 'otp',
    WHATSAPP_TEMPLATE_LANGUAGE: 'en',
    WHATSAPP_API_VERSION: 'v25.0',
    WHATSAPP_SAFETY_VISIT_TEMPLATE: 'v',
    WHATSAPP_SAFETY_SOS_TEMPLATE: 's',
    MESSAGE_CENTRAL_CUSTOMER_ID: 'c',
    MESSAGE_CENTRAL_KEY: 'k',
    MESSAGE_CENTRAL_SENDER_ID: 'S',
    MESSAGE_CENTRAL_OTP_MESSAGE: '{otp}',
    MESSAGE_CENTRAL_TEMPLATE_ID: 't',
    MESSAGE_CENTRAL_ENTITY_ID: 'e',
    ...extra,
  });

  it('createSmsProvider builds mock, whatsapp+sms and sms-only from settings', async () => {
    expect(createSmsProvider('mock').name).toBe('mock');
    expect(createSmsProvider(settings({ SMS_PROVIDER: 'mock' })).name).toBe('mock');
    const f = vi.fn(async (url: string) =>
      url.includes('graph.facebook.com')
        ? json(400, { error: { code: 1 } })
        : url.includes('/token')
          ? MC_TOKEN()
          : MC_OK(),
    );
    const seen: string[] = [];
    const both = createSmsProvider(settings(), {
      fetchImpl: f as never,
      onFallback: (n) => seen.push(n),
    });
    await both.sendOtp({ phone: PHONE, otp: '123456' });
    expect(seen).toEqual(['WhatsAppError1']);
    const smsOnly = createSmsProvider(
      settings({
        SMS_PROVIDER: 'message_central',
        WHATSAPP_ACCESS_TOKEN: undefined,
        MESSAGE_CENTRAL_TEMPLATE_ID: undefined,
        MESSAGE_CENTRAL_ENTITY_ID: undefined,
      }),
      { fetchImpl: f as never },
    );
    expect(smsOnly.name).toBe('message_central');
    expect(() => createSmsProvider(settings({ WHATSAPP_OTP_TEMPLATE: undefined }))).toThrow(
      /incomplete/,
    );
    const waOnly = createSmsProvider(
      settings({
        MESSAGE_CENTRAL_KEY: undefined,
        WHATSAPP_TEMPLATE_LANGUAGE: undefined,
        WHATSAPP_API_VERSION: undefined,
      }),
      { fetchImpl: f as never },
    );
    expect(waOnly.name).toBe('whatsapp');
  });

  it('createSafetyTexter: mock, WhatsApp then SMS, errors without any route', async () => {
    expect(createSafetyTexter({ SMS_PROVIDER: 'mock' }).name).toBe('mock');
    const f = vi.fn(async (url: string) =>
      url.includes('graph.facebook.com')
        ? json(500, {})
        : url.includes('/token')
          ? MC_TOKEN()
          : MC_OK(),
    );
    const seen: string[] = [];
    const t = createSafetyTexter(settings(), {
      fetchImpl: f as never,
      onFallback: (n) => seen.push(n),
    });
    await t.send({ phone: PHONE, text: 'hi', kind: 'sos', name: 'A', url: 'u' });
    expect(seen).toEqual(['WhatsAppError500']);
    expect(t.name).toBe('whatsapp+sms');
    const c = new AbortController();
    c.abort();
    await expect(t.send({ phone: PHONE, text: 'hi' }, c.signal)).rejects.toThrow();
    const timeoutErr = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const t2 = createSafetyTexter(settings(), {
      fetchImpl: (async () => {
        throw timeoutErr;
      }) as never,
    });
    await expect(
      t2.send({ phone: PHONE, text: 'hi', kind: 'sos', name: 'A', url: 'u' }),
    ).rejects.toBeInstanceOf(Error);
    const smsOnly = createSafetyTexter(settings({ SMS_PROVIDER: 'message_central' }), {
      fetchImpl: f as never,
    });
    await smsOnly.send({ phone: PHONE, text: 'hi' });
    expect(smsOnly.name).toBe('message_central');
    const waOnly = createSafetyTexter(settings({ MESSAGE_CENTRAL_KEY: undefined }), {
      fetchImpl: f as never,
    });
    await expect(waOnly.send({ phone: PHONE, text: 'hi' })).rejects.toThrow();
    expect(waOnly.name).toBe('whatsapp');
    const none = createSafetyTexter({ SMS_PROVIDER: 'message_central' });
    await expect(none.send({ phone: PHONE, text: 'hi' })).rejects.toMatchObject({
      name: 'NoSmsRoute',
    });
  });
});

describe('env', () => {
  it('names what each provider needs', () => {
    expect(() => loadEnv({ NODE_ENV: 'test', SMS_PROVIDER: 'whatsapp' })).toThrow(
      /WHATSAPP_ACCESS_TOKEN/,
    );
    expect(() => loadEnv({ NODE_ENV: 'test', SMS_PROVIDER: 'message_central' })).toThrow(
      /MESSAGE_CENTRAL_CUSTOMER_ID/,
    );
    expect(() =>
      loadEnv({
        NODE_ENV: 'test',
        SMS_PROVIDER: 'whatsapp',
        WHATSAPP_ACCESS_TOKEN: 'a',
        WHATSAPP_PHONE_NUMBER_ID: '1',
        WHATSAPP_OTP_TEMPLATE: 'o',
        MESSAGE_CENTRAL_CUSTOMER_ID: 'c',
      }),
    ).toThrow(/incomplete/);
    expect(() => loadEnv({ NODE_ENV: 'test', MESSAGE_CENTRAL_TEMPLATE_ID: 't' })).toThrow(
      /go together/,
    );
    const ok = loadEnv({
      NODE_ENV: 'test',
      SMS_PROVIDER: 'whatsapp',
      WHATSAPP_ACCESS_TOKEN: 'a',
      WHATSAPP_PHONE_NUMBER_ID: '1',
      WHATSAPP_OTP_TEMPLATE: 'o',
    });
    expect(ok.WHATSAPP_TEMPLATE_LANGUAGE).toBe('en');
  });
});

describe('channel from the app to the hook', () => {
  const secretB64 = randomBytes(32).toString('base64');
  const KEY = Buffer.from(secretB64, 'base64');
  let open: FastifyInstance[] = [];
  afterEach(async () => {
    await Promise.all(open.map((a) => a.close()));
    open = [];
  });

  it('otp-guard records the channel and language; the hook hands them to the provider', async () => {
    const got: unknown[] = [];
    const app = await buildApp({
      env: loadEnv({
        NODE_ENV: 'test',
        HASH_PEPPER: randomBytes(32).toString('base64'),
        SEND_SMS_HOOK_SECRETS: `v1,whsec_${secretB64}`,
      }),
      smsProvider: { name: 'rec', sendOtp: async (m) => void got.push(m) },
      logStream: { write: () => undefined },
    });
    open.push(app);
    const deliver = async () => {
      const id = `msg_${randomUUID()}`;
      const ts = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({
        user: { id: randomUUID(), phone: PHONE.slice(1) },
        sms: { otp: '123456' },
      });
      return app.inject({
        method: 'POST',
        url: '/webhooks/auth/send-sms',
        headers: {
          'content-type': 'application/json',
          'webhook-id': id,
          'webhook-timestamp': String(ts),
          'webhook-signature': `v1,${signWebhook(KEY, id, ts, body)}`,
        },
        payload: body,
      });
    };
    const guard = (extra: object) =>
      app.inject({
        method: 'POST',
        url: '/v1/auth/otp-guard',
        payload: { phone: PHONE, deviceId: 'device-12345678', ...extra },
      });
    expect((await deliver()).statusCode).toBe(200); // no guard call: no channel
    expect((await guard({ channel: 'sms', language: 'hi' })).statusCode).toBe(200);
    expect((await deliver()).statusCode).toBe(200);
    expect((await guard({})).statusCode).toBe(200);
    expect((await deliver()).statusCode).toBe(200);
    expect(got).toEqual([
      { phone: PHONE, otp: '123456' },
      { phone: PHONE, otp: '123456', channel: 'sms', language: 'hi' },
      { phone: PHONE, otp: '123456', channel: 'whatsapp' },
    ]);
    expect((await guard({ channel: 'telegram' })).statusCode).toBe(422);
  });
});

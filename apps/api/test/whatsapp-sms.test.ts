import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/env.js';
import { signWebhook } from '../src/lib/standard-webhooks.js';

const PHONE = '+919812345678';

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
      WHATSAPP_SAFETY_VISIT_TEMPLATE: 'v',
      WHATSAPP_SAFETY_SOS_TEMPLATE: 's',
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

  it('a store that fails or hangs never stops the code', async () => {
    const got: unknown[] = [];
    let mode: 'throw' | 'hang' = 'throw';
    const broken = async () =>
      mode === 'throw' ? Promise.reject(new Error('db down')) : new Promise<never>(() => undefined);
    const app = await buildApp({
      env: loadEnv({
        NODE_ENV: 'test',
        HASH_PEPPER: randomBytes(32).toString('base64'),
        SEND_SMS_HOOK_SECRETS: `v1,whsec_${secretB64}`,
      }),
      smsProvider: { name: 'rec', sendOtp: async (m) => void got.push(m) },
      otpChannels: () => ({ set: broken, get: broken }),
      logStream: { write: () => undefined },
    });
    open.push(app);
    for (mode of ['throw', 'hang'] as const) {
      const guard = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp-guard',
        payload: { phone: PHONE, deviceId: 'device-12345678', channel: 'sms' },
      });
      expect(guard.statusCode).toBe(200);
      const id = `msg_${randomUUID()}`;
      const ts = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({
        user: { id: randomUUID(), phone: PHONE.slice(1) },
        sms: { otp: '123456' },
      });
      const sent = await app.inject({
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
      expect(sent.statusCode).toBe(200);
    }
    expect(got).toEqual([
      { phone: PHONE, otp: '123456' },
      { phone: PHONE, otp: '123456' },
    ]);
  });
});

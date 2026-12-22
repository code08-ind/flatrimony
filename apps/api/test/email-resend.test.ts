import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env.js';
import {
  createEmailProvider,
  EmailRejected,
  EmailUnavailable,
  resendEmailProvider,
} from '../src/lib/email.js';
import { emailVerificationMessage } from '../src/modules/verification/email-message.js';

const msg = {
  to: 'asha@infosys.com',
  subject: 'Subject',
  text: 'Body https://x.test/en/verify-email#token=abc',
  html: '<p>Body</p>',
  idempotencyKey: 'email-verification-1',
};

function fake(status: number, bodyText = '{"id":"1"}') {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(bodyText, { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('resend email provider', () => {
  it('posts the message with the key, sender, reply-to and idempotency key', async () => {
    const { f, calls } = fake(200);
    const p = resendEmailProvider({
      apiKey: 're_test',
      from: 'Flatrimony <no-reply@x.test>',
      replyTo: 'help@x.test',
      fetch: f,
    });
    await p.send(msg);
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h.authorization).toBe('Bearer re_test');
    expect(h['idempotency-key']).toBe('email-verification-1');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      from: 'Flatrimony <no-reply@x.test>',
      to: ['asha@infosys.com'],
      subject: 'Subject',
      text: msg.text,
      html: '<p>Body</p>',
      reply_to: 'help@x.test',
    });
    expect(calls[0]!.url).not.toContain('asha');
  });

  it('omits optional fields when absent', async () => {
    const { f, calls } = fake(200);
    await resendEmailProvider({
      apiKey: 'k',
      from: 'a@b.test',
      fetch: f,
      baseUrl: 'https://r.test/',
    }).send({
      to: 'a@b.test',
      subject: 's',
      text: 't',
    });
    expect(calls[0]!.url).toBe('https://r.test/emails');
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body).not.toHaveProperty('html');
    expect(body).not.toHaveProperty('reply_to');
    expect((calls[0]!.init.headers as Record<string, string>)['idempotency-key']).toBeUndefined();
  });

  it.each([429, 409, 500, 503])('%i is retryable and leaks nothing', async (status) => {
    const { f } = fake(status, '{"message":"asha@infosys.com"}');
    const p = resendEmailProvider({ apiKey: 'k', from: 'a@b.test', fetch: f });
    const err = await p.send(msg).catch((e: Error) => e);
    expect(err).toBeInstanceOf(EmailUnavailable);
    expect((err as EmailUnavailable).retryable).toBe(true);
    expect(JSON.stringify(err) + (err as Error).message).not.toMatch(/asha|infosys/);
  });

  it.each([400, 401, 403, 422])('%i is a rejection, not retryable', async (status) => {
    const { f } = fake(status);
    const err = await resendEmailProvider({ apiKey: 'k', from: 'a@b.test', fetch: f })
      .send(msg)
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(EmailRejected);
    expect((err as EmailRejected).retryable).toBe(false);
  });

  it('maps network failure to unavailable and honours an aborted signal', async () => {
    const boom = (async () => {
      throw new TypeError('fetch failed asha@infosys.com');
    }) as unknown as typeof fetch;
    const p = resendEmailProvider({ apiKey: 'k', from: 'a@b.test', fetch: boom });
    const err = await p.send(msg).catch((e: Error) => e);
    expect(err).toBeInstanceOf(EmailUnavailable);
    expect((err as Error).message).not.toMatch(/asha/);
    const ac = new AbortController();
    ac.abort();
    await expect(p.send(msg, ac.signal)).rejects.toThrow();
  });

  it('passes a combined abort signal to fetch', async () => {
    const { f, calls } = fake(200);
    await resendEmailProvider({ apiKey: 'k', from: 'a@b.test', fetch: f }).send(
      msg,
      new AbortController().signal,
    );
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('createEmailProvider and env', () => {
  it('builds mock and resend; resend needs config', () => {
    expect(createEmailProvider('mock').name).toBe('mock');
    expect(createEmailProvider('resend', { apiKey: 'k', from: 'a@b.test' }).name).toBe('resend');
    expect(() => createEmailProvider('resend')).toThrow(/RESEND_API_KEY/);
  });

  it('EMAIL_PROVIDER=resend needs the key and sender', () => {
    const base = { NODE_ENV: 'test', EMAIL_PROVIDER: 'resend' };
    expect(() => loadEnv(base)).toThrow(/RESEND_API_KEY and EMAIL_FROM/);
    expect(() => loadEnv({ ...base, RESEND_API_KEY: 'k' })).toThrow(/EMAIL_FROM/);
    const env = loadEnv({ ...base, RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.test' });
    expect(env.EMAIL_PROVIDER).toBe('resend');
  });
});

describe('verification message bodies', () => {
  it.each(['en', 'hi'])('has text and escaped html in %s', (locale) => {
    const link = 'https://app.test/en/verify-email#token=abc_-1&x="<';
    const m = emailVerificationMessage({
      to: 'a@b.test',
      type: 'work_email',
      locale,
      link,
      idempotencyKey: 'k1',
    });
    expect(m.text).toContain(link);
    expect(m.html).toContain('&amp;x=&quot;&lt;');
    expect(m.html).not.toContain('<"');
    expect(m.idempotencyKey).toBe('k1');
  });
});

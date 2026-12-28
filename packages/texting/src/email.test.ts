import { describe, expect, it } from 'vitest';
import {
  createEmailProvider,
  emailProviderFromEnv,
  EmailRejected,
  EmailUnavailable,
  isMockEmailProvider,
  mockEmailProvider,
  resendEmailProvider,
} from './email.js';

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

describe('createEmailProvider', () => {
  it('builds mock and resend; resend needs config', () => {
    expect(createEmailProvider('mock').name).toBe('mock');
    expect(createEmailProvider('resend', { apiKey: 'k', from: 'a@b.test' }).name).toBe('resend');
    expect(() => createEmailProvider('resend')).toThrow(/RESEND_API_KEY/);
  });

  it('reads the settings of the API and the worker', () => {
    const mock = emailProviderFromEnv({ EMAIL_PROVIDER: 'mock' });
    expect(isMockEmailProvider(mock)).toBe(true);
    const resend = emailProviderFromEnv({
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 'k',
      EMAIL_FROM: 'a@b.test',
      EMAIL_REPLY_TO: 'help@b.test',
    });
    expect(resend.name).toBe('resend');
    expect(isMockEmailProvider(resend)).toBe(false);
  });
});

describe('mock email provider', () => {
  const to = 'asha@example.com';
  it('keeps the latest message per address for a while, whatever the case', async () => {
    let clock = 0;
    const p = mockEmailProvider({ ttlMs: 1_000, now: () => clock });
    await p.send({ to, subject: '1', text: 't' });
    await p.send({ to: 'Asha@Example.com', subject: '2', text: 't' });
    expect(p.latest(to)?.subject).toBe('2');
    expect(p.sentCount).toBe(2);
    clock = 1_001;
    expect(p.latest(to)).toBeUndefined();
    await p.send({ to: 'other@example.com', subject: '3', text: 't' });
    expect(p.latest('other@example.com')?.subject).toBe('3');
  });

  it('fails on request, and only as often as asked', async () => {
    const p = mockEmailProvider();
    p.failFor(to, 1);
    await expect(p.send({ to, subject: 's', text: 't' })).rejects.toBeInstanceOf(EmailUnavailable);
    await p.send({ to, subject: 's', text: 't' });
    expect(p.sentCount).toBe(1);
    const down = mockEmailProvider({ fail: () => true });
    await expect(down.send({ to, subject: 's', text: 't' })).rejects.toThrow();
  });
});

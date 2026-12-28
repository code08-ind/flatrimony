import { afterEach, describe, expect, it, vi } from 'vitest';
import { messages } from '@flatrimony/i18n';
import {
  applyKey,
  cleanEmail,
  sanitiseCode,
  formatCountdown,
  secondsLeft,
  codeStillFresh,
  fetchWithTimeout,
  clearsCode,
  requestOtp,
  verifyOtp,
  type AuthClient,
  type AuthError,
  type FlowDeps,
  requestErrorKey,
  verifyErrorKey,
  parseRich,
} from '../src/index.js';

describe('address and code entry', () => {
  it('tidies an address as typed or autofilled, and refuses what is not one', () => {
    expect(cleanEmail('  Asha.Rao@Gmail.com ')).toBe('asha.rao@gmail.com');
    for (const bad of ['', 'asha', 'asha@', 'a b@c.in', '+919812345678'])
      expect(cleanEmail(bad), bad).toBeNull();
  });

  it('builds the code from keypad keys, capped at 6 digits', () => {
    let v = '';
    for (const k of '12345678'.split('')) v = applyKey(v, k);
    expect(v).toBe('123456');
    expect(applyKey(v, 'backspace')).toBe('12345');
    expect(applyKey('', 'backspace')).toBe('');
    expect(applyKey('12', 'x')).toBe('12');
    expect(sanitiseCode(' 123-456 78')).toBe('123456');
  });

  it('reuses a fresh code for the same address only (QA T2.4 QA-01)', () => {
    const sent = { email: 'a@example.com', sentAt: 1_000_000 };
    expect(codeStillFresh(sent, 'a@example.com', 1_000_000 + 29_000)).toBe(true);
    expect(codeStillFresh(sent, 'a@example.com', 1_000_000 + 30_000)).toBe(false);
    expect(codeStillFresh(sent, 'b@example.com', 1_000_000 + 1_000)).toBe(false);
    expect(codeStillFresh(null, 'a@example.com', 1_000_000)).toBe(false);
  });
});

describe('resend countdown', () => {
  it('counts down 30 s and never goes negative', () => {
    expect(secondsLeft(0, 0)).toBe(30);
    expect(secondsLeft(0, 7_200)).toBe(23);
    expect(secondsLeft(0, 30_000)).toBe(0);
    expect(secondsLeft(0, 99_000)).toBe(0);
    expect(formatCountdown(23)).toBe('0:23');
    expect(formatCountdown(75)).toBe('1:15');
    expect(formatCountdown(-3)).toBe('0:00');
  });
});

function deps(
  opts: {
    guardStatus?: number;
    guardBody?: unknown;
    guardThrows?: boolean;
    signIn?: AuthError | null;
    signInThrows?: unknown;
  } = {},
) {
  const calls: { url: string; body: unknown; headers: Record<string, string> }[] = [];
  const signInCalls: unknown[] = [];
  const auth: AuthClient = {
    async signInWithOtp(args) {
      signInCalls.push(args);
      if (opts.signInThrows) throw opts.signInThrows;
      return { error: opts.signIn ?? null };
    },
    async verifyOtp() {
      return { error: null };
    },
  };
  const d: FlowDeps = {
    auth,
    apiUrl: 'http://api.test',
    deviceId: 'device-123456',
    appVersion: '0.1.0',
    platform: 'android',
    fetch: async (url, init) => {
      if (opts.guardThrows) throw new TypeError('Network request failed');
      calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
      return {
        status: opts.guardStatus ?? 200,
        json: async () => opts.guardBody ?? { allowed: true },
      };
    },
  };
  return { d, calls, signInCalls };
}

describe('requestOtp', () => {
  it('asks otp-guard first, then Supabase, with the address and device id', async () => {
    const { d, calls, signInCalls } = deps();
    expect(await requestOtp(d, 'asha@example.com')).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({
      url: 'http://api.test/v1/auth/otp-guard',
      body: { email: 'asha@example.com', deviceId: 'device-123456' },
      headers: { 'x-app-platform': 'android', 'x-app-version': '0.1.0' },
    });
    expect(signInCalls).toEqual([{ email: 'asha@example.com' }]);
  });

  it('tells Supabase the language, for the email of a new account', async () => {
    const { d, signInCalls } = deps();
    await requestOtp(d, 'asha@example.com', { language: 'hi' });
    expect(signInCalls).toEqual([
      { email: 'asha@example.com', options: { data: { language: 'hi' } } },
    ]);
  });

  it('never asks Supabase when the guard refuses', async () => {
    for (const [status, reason] of [
      [403, 'banned'],
      [422, 'invalid_email'],
      [500, 'unavailable'],
    ] as const) {
      const { d, signInCalls } = deps({ guardStatus: status });
      expect(await requestOtp(d, 'asha@example.com')).toEqual({ ok: false, reason });
      expect(signInCalls).toEqual([]);
    }
  });

  it('passes the guard’s wait time through, with a safe default', async () => {
    expect(
      await requestOtp(
        deps({ guardStatus: 429, guardBody: { retryAfterSeconds: 540 } }).d,
        'asha@example.com',
      ),
    ).toEqual({
      ok: false,
      reason: 'rate_limited',
      retryAfterSeconds: 540,
    });
    expect(
      await requestOtp(deps({ guardStatus: 429, guardBody: {} }).d, 'asha@example.com'),
    ).toMatchObject({ retryAfterSeconds: 60 });
  });

  it('maps network and Supabase failures', async () => {
    expect(await requestOtp(deps({ guardThrows: true }).d, 'asha@example.com')).toEqual({
      ok: false,
      reason: 'network',
    });
    expect(
      await requestOtp(
        deps({ signIn: { status: 429, code: 'over_email_send_rate_limit' } }).d,
        'asha@example.com',
      ),
    ).toEqual({ ok: false, reason: 'resend_too_soon' });
    // Auth's per-IP limits (minutes, shared carrier IPs) are not "wait a few seconds".
    expect(
      await requestOtp(
        deps({ signIn: { status: 429, code: 'over_request_rate_limit' } }).d,
        'asha@example.com',
      ),
    ).toEqual({ ok: false, reason: 'too_many_requests' });
    expect(await requestOtp(deps({ signIn: { status: 400 } }).d, 'asha@example.com')).toEqual({
      ok: false,
      reason: 'invalid_email',
    });
    expect(await requestOtp(deps({ signIn: { status: 500 } }).d, 'asha@example.com')).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(
      await requestOtp(deps({ signIn: { name: 'AuthRetryableFetchError' } }).d, 'asha@example.com'),
    ).toEqual({ ok: false, reason: 'network' });
    expect(
      await requestOtp(deps({ signInThrows: new TypeError('x') }).d, 'asha@example.com'),
    ).toEqual({ ok: false, reason: 'network' });
    // Our request timeout aborts the fetch.
    const timeout = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(await requestOtp(deps({ signInThrows: timeout }).d, 'asha@example.com')).toEqual({
      ok: false,
      reason: 'network',
    });
  });
});

describe('verifyOtp', () => {
  const auth = (error: AuthError | null, onCall?: () => void): AuthClient => ({
    signInWithOtp: async () => ({ error: null }),
    verifyOtp: async () => {
      onCall?.();
      return { error };
    },
  });

  it('accepts a correct 6-digit code', async () => {
    expect(await verifyOtp({ auth: auth(null) }, 'asha@example.com', '123456')).toEqual({
      ok: true,
    });
  });

  it('does not call Supabase for anything but 6 digits', async () => {
    let called = false;
    expect(
      await verifyOtp({ auth: auth(null, () => (called = true)) }, 'asha@example.com', '12345'),
    ).toEqual({ ok: false, reason: 'wrong_or_expired_code' });
    expect(called).toBe(false);
  });

  it('maps wrong/expired, rate-limited and network failures', async () => {
    expect(
      await verifyOtp(
        { auth: auth({ status: 403, code: 'otp_expired' }) },
        'asha@example.com',
        '000000',
      ),
    ).toEqual({ ok: false, reason: 'wrong_or_expired_code' });
    expect(await verifyOtp({ auth: auth({ status: 429 }) }, 'asha@example.com', '000000')).toEqual({
      ok: false,
      reason: 'too_many_attempts',
    });
    expect(
      await verifyOtp(
        { auth: auth({ name: 'AuthRetryableFetchError' }) },
        'asha@example.com',
        '000000',
      ),
    ).toEqual({ ok: false, reason: 'network' });
    expect(await verifyOtp({ auth: auth({ status: 500 }) }, 'asha@example.com', '000000')).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('keeps the code for a retry only after network or server failures', () => {
    expect(clearsCode('wrong_or_expired_code')).toBe(true);
    expect(clearsCode('too_many_attempts')).toBe(true);
    expect(clearsCode('network')).toBe(false);
    expect(clearsCode('unavailable')).toBe(false);
  });

  it('every failure has a message in English and Hindi', () => {
    const lookup = (locale: 'en' | 'hi', key: string) =>
      key
        .split('.')
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], messages[locale]);
    const keys = [
      ...(
        [
          'resend_too_soon',
          'too_many_requests',
          'banned',
          'invalid_email',
          'network',
          'unavailable',
        ] as const
      ).map(requestErrorKey),
      ...(['wrong_or_expired_code', 'too_many_attempts', 'network', 'unavailable'] as const).map(
        verifyErrorKey,
      ),
      'auth.google.failed',
      'auth.errors.rateLimited',
      'auth.errors.notConfigured',
    ];
    for (const key of keys)
      for (const locale of ['en', 'hi'] as const)
        expect(typeof lookup(locale, key), `${locale} ${key}`).toBe('string');
  });
});

describe('rich text', () => {
  it('splits allowed tags and keeps text order', () => {
    expect(
      parseRich('Agree to <terms>Terms</terms> and <privacy>Privacy</privacy>.', [
        'terms',
        'privacy',
      ]),
    ).toEqual([
      { text: 'Agree to ' },
      { tag: 'terms', text: 'Terms' },
      { text: ' and ' },
      { tag: 'privacy', text: 'Privacy' },
      { text: '.' },
    ]);
  });

  it('leaves unknown or unbalanced tags as text', () => {
    expect(parseRich('a <b>x</b>', ['terms'])).toEqual([{ text: 'a <b>x</b>' }]);
    expect(parseRich('a <terms>x', ['terms'])).toEqual([{ text: 'a <terms>x' }]);
  });
});

describe('fetchWithTimeout', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('aborts a request that takes too long', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        }),
    );
    const pending = fetchWithTimeout('https://api.test/x', {}, 1000);
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it('passes a quick response through', async () => {
    const res = new Response('{}', { status: 200 });
    vi.stubGlobal('fetch', async () => res);
    await expect(fetchWithTimeout('https://api.test/x')).resolves.toBe(res);
  });
});

describe("verifyOtp with a reviewer's fixed code", () => {
  const run = async (answer: { status: number; body?: unknown }, codes: string[]) => {
    const tried: string[] = [];
    const asked: unknown[] = [];
    const result = await verifyOtp(
      {
        auth: {
          signInWithOtp: async () => ({ error: null }),
          verifyOtp: async ({ token }) => {
            tried.push(token);
            return { error: codes.includes(token) ? null : { status: 403, code: 'otp_expired' } };
          },
        },
        apiUrl: 'http://api.test',
        fetch: async (url, init) => {
          asked.push([url, JSON.parse(init.body)]);
          return { status: answer.status, json: async () => answer.body };
        },
      },
      'play-a@example.com',
      '246810',
    );
    return { result, tried, asked };
  };

  it('swaps it for a one-time code when the API accepts it', async () => {
    const r = await run({ status: 200, body: { token: '555555' } }, ['555555']);
    expect(r.result).toEqual({ ok: true });
    expect(r.tried).toEqual(['246810', '555555']);
    expect(r.asked).toEqual([
      ['http://api.test/v1/auth/review-code', { email: 'play-a@example.com', code: '246810' }],
    ]);
  });
  it('stays a wrong code for everyone else, and a right code never asks', async () => {
    const wrong = await run({ status: 404, body: {} }, []);
    expect(wrong.result).toEqual({ ok: false, reason: 'wrong_or_expired_code' });
    expect(wrong.tried).toEqual(['246810']);
    const right = await run({ status: 200, body: { token: '555555' } }, ['246810']);
    expect(right.result).toEqual({ ok: true });
    expect(right.asked).toEqual([]);
  });
});

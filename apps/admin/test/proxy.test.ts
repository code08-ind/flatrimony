import { describe, expect, it } from 'vitest';
import { precheck } from '../lib/server/proxy';
import { cookieNames, cookieOptions, sessionOver } from '../lib/server/session';

const h = (init: Record<string, string> = {}) => new Headers({ host: 'admin.test', ...init });

describe('the admin proxy reaches the admin API only', () => {
  it('lets /admin/* through and nothing else', () => {
    expect(precheck('GET', ['admin', 'reports'], h())).toBeNull();
    for (const root of ['me', 'listings', 'auth', 'dev', 'webhooks', 'public'])
      expect(precheck('GET', [root], h())?.status).toBe(404);
    expect(precheck('GET', ['admin', '..', 'me'], h())?.status).toBe(404);
  });

  it('writes must come from this site', () => {
    expect(
      precheck('POST', ['admin', 'reports', 'x', 'decision'], h({ origin: 'https://evil.test' }))
        ?.status,
    ).toBe(403);
    expect(
      precheck('POST', ['admin', 'reports', 'x', 'decision'], h({ origin: 'https://admin.test' })),
    ).toBeNull();
  });
});

describe('the admin session', () => {
  it('uses its own HttpOnly cookies, Lax, for at most a working day', () => {
    expect(cookieOptions({ secureCookies: true })).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 12 * 60 * 60,
    });
  });
});

describe('the 12-hour session', () => {
  const token = (otpSecondsAgo: number | null) => {
    const amr =
      otpSecondsAgo === null
        ? []
        : [{ method: 'otp', timestamp: Math.floor(Date.now() / 1000) - otpSecondsAgo }];
    return `x.${Buffer.from(JSON.stringify({ amr })).toString('base64url')}.y`;
  };

  it('counts from the emailed code, however often the tokens were refreshed', () => {
    expect(sessionOver(token(60), Date.now())).toBe(false);
    expect(sessionOver(token(11 * 3600), Date.now())).toBe(false);
    expect(sessionOver(token(12 * 3600 + 60), Date.now())).toBe(true);
  });

  it('a token without a code time is over', () => {
    expect(sessionOver(token(null), Date.now())).toBe(true);
    expect(sessionOver('not-a-jwt', Date.now())).toBe(true);
  });

  it('cookie names are __Host- outside local', () => {
    expect(cookieNames({ secureCookies: true })).toEqual({
      access: '__Host-fa_at',
      refresh: '__Host-fa_rt',
    });
    expect(cookieNames({ secureCookies: false })).toEqual({ access: 'fa_at', refresh: 'fa_rt' });
  });
});

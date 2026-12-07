import { describe, expect, it } from 'vitest';
import { precheck } from '../lib/server/proxy';
import { cookieOptions, ACCESS_COOKIE, REFRESH_COOKIE } from '../lib/server/session';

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
  it('uses its own cookies, strict and for a working day', () => {
    expect([ACCESS_COOKIE, REFRESH_COOKIE]).toEqual(['fa_at', 'fa_rt']);
    expect(cookieOptions({ secureCookies: true })).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      maxAge: 12 * 60 * 60,
    });
  });
});

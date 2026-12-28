import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  authorizeUrl,
  bannedAfterGoogle,
  base64Url,
  createPkce,
  exchangeCode,
  finishGoogle,
  googleEnabled,
  readReturn,
  startGoogle,
  type GoogleTab,
} from '../src/index.js';

const SERVER = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'anon' };
const sha256 = async (text: string) => new Uint8Array(createHash('sha256').update(text).digest());
const answer = (status: number, body: unknown) => async () => ({
  ok: status < 400,
  status,
  json: async () => body,
});
const SESSION = { access_token: 'at', refresh_token: 'rt', user: { email: 'asha@example.com' } };

describe('PKCE', () => {
  it('base64url matches Node for every length', () => {
    for (let n = 0; n < 40; n += 1) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 73 + n) % 256);
      expect(base64Url(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
    }
  });

  it('the challenge is the hash of the verifier; too little randomness is refused', async () => {
    const pkce = await createPkce(new Uint8Array(32).fill(7), sha256);
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkce.challenge).toBe(createHash('sha256').update(pkce.verifier).digest('base64url'));
    await expect(createPkce(new Uint8Array(16), sha256)).rejects.toThrow();
  });
});

describe('Google sign-in', () => {
  it('is offered only when Supabase says it is on', async () => {
    const on = answer(200, { external: { google: true, email: true } });
    expect(await googleEnabled(SERVER, on)).toBe(true);
    expect(await googleEnabled(SERVER, answer(200, { external: { google: false } }))).toBe(false);
    expect(await googleEnabled(SERVER, answer(500, null))).toBe(false);
    expect(await googleEnabled(SERVER, () => Promise.reject(new TypeError('offline')))).toBe(false);
  });

  it('opens Supabase with the challenge, never the verifier', async () => {
    const pkce = { verifier: 'secret-verifier', challenge: 'chal' };
    const url = new URL(authorizeUrl(SERVER, 'https://a.in/en/sign-in?x=1&y=2', pkce));
    expect(url.pathname).toBe('/auth/v1/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      provider: 'google',
      redirect_to: 'https://a.in/en/sign-in?x=1&y=2',
      code_challenge: 'chal',
      code_challenge_method: 's256',
      prompt: 'select_account',
    });
    expect(url.href).not.toContain('secret-verifier');
  });

  it('reads the way back: a code, a cancel, a failure, or not a return at all', () => {
    expect(readReturn('flatrimony://google?code=abc-1')).toEqual({ code: 'abc-1' });
    expect(readReturn('https://a.in/en/sign-in?error=access_denied')).toEqual({ cancelled: true });
    expect(
      readReturn('https://a.in/#error=server_error&error_code=unexpected_failure&x=%E0%A4%A'),
    ).toEqual({ failed: true });
    expect(readReturn('https://a.in/en/sign-in?error=access_denied&error_code=x')).toEqual({
      failed: true,
    });
    expect(readReturn('https://a.in/en/sign-in?next=%2Fen%2Fhome')).toBeNull();
  });

  it('changes the code for a session, and says when it cannot', async () => {
    expect(await exchangeCode(SERVER, answer(200, SESSION), 'c', 'v')).toEqual({
      ok: true,
      session: { accessToken: 'at', refreshToken: 'rt', email: 'asha@example.com' },
    });
    const failed = { ok: false, reason: 'failed' };
    expect(await exchangeCode(SERVER, answer(400, {}), 'c', 'v')).toEqual(failed);
    // No confirmed address on the account: nothing to sign in with here.
    const noEmail = answer(200, { ...SESSION, user: {} });
    expect(await exchangeCode(SERVER, noEmail, 'c', 'v')).toEqual(failed);
    const offline = () => Promise.reject(new TypeError('offline'));
    expect(await exchangeCode(SERVER, offline, 'c', 'v')).toEqual({ ok: false, reason: 'network' });
  });

  it('a banned member is told so; a failing check lets the API decide', async () => {
    const deps = (status: number) => ({
      fetch: async () => ({ status, json: async () => ({}) }),
      apiUrl: 'https://api',
      deviceId: 'device-1',
      appVersion: '1',
      platform: 'web' as const,
    });
    expect(await bannedAfterGoogle(deps(403), 'a@b.in')).toBe(true);
    expect(await bannedAfterGoogle(deps(200), 'a@b.in')).toBe(false);
    expect(await bannedAfterGoogle(deps(429), 'a@b.in')).toBe(false);
    const down = { ...deps(200), fetch: () => Promise.reject(new TypeError('offline')) };
    expect(await bannedAfterGoogle(down, 'a@b.in')).toBe(false);
  });
});

describe('Google in a browser tab', () => {
  const tab = () => {
    const kept = new Map<string, string>();
    const t: GoogleTab = {
      storage: {
        getItem: (k) => kept.get(k) ?? null,
        setItem: (k, v) => void kept.set(k, v),
        removeItem: (k) => void kept.delete(k),
      },
      random: () => new Uint8Array(32).fill(9),
      sha256,
    };
    return { t, kept };
  };

  it('goes and comes back with the same secret, once', async () => {
    const { t, kept } = tab();
    const url = await startGoogle(t, SERVER, 'https://a.in/en/sign-in', '/en/home');
    let sent: Record<string, string> = {};
    const fetch = async (_url: string, init: { body?: string }) => {
      sent = JSON.parse(init.body!) as Record<string, string>;
      return answer(200, SESSION)();
    };
    const back = 'https://a.in/en/sign-in?code=one-time';
    expect(await finishGoogle(t, SERVER, fetch, back)).toMatchObject({
      ok: true,
      after: '/en/home',
      session: { email: 'asha@example.com' },
    });
    expect(sent.auth_code).toBe('one-time');
    const challenge = createHash('sha256').update(sent.code_verifier!).digest('base64url');
    expect(new URL(url).searchParams.get('code_challenge')).toBe(challenge);
    expect(kept.size).toBe(0);
    // The page opened again with the same address: nothing left to use.
    expect(await finishGoogle(t, SERVER, fetch, back)).toEqual({ ok: false, reason: 'failed' });
  });

  it('ignores a code nobody here asked for, a cancel and other pages', async () => {
    const { t, kept } = tab();
    const never = () => Promise.reject(new Error('must not be called'));
    const at = (q: string) => finishGoogle(t, SERVER, never, `https://a.in/en/sign-in${q}`);
    expect(await at('?code=planted')).toEqual({ ok: false, reason: 'failed' });
    kept.set('flatrimony.google', 'not json');
    expect(await at('?code=planted')).toEqual({ ok: false, reason: 'failed' });
    expect(await at('?error=access_denied')).toEqual({ ok: false, reason: 'cancelled' });
    expect(await at('')).toBeNull();
  });
});

/**
 * Sign in with Google (FR-AUTH-01), the same on Android, the website and admin: Google's page in
 * the browser, through Supabase Auth, and back with a one-time code. PKCE: that code is worth
 * nothing without the `verifier`, which never leaves the app or the tab.
 *
 *   authorizeUrl → (Google) → `?code=` on our return address → exchangeCode → a Supabase session
 *
 * In the browser rather than Google's Android library, so no Google settings live in the app and
 * one web client serves every platform. The button shows only when Supabase says Google is on.
 */
import { callGuard, isNetworkError, type GuardDeps } from './otp-flow.js';

export interface AuthServer {
  supabaseUrl: string;
  supabaseAnonKey: string;
}
type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface Pkce {
  verifier: string;
  challenge: string;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** Bytes as unpadded base64url (React Native has no Buffer). */
export function base64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = Math.min(4, bytes.length - i + 1);
    for (let c = 0; c < chars; c += 1) out += ALPHABET[(n >> (18 - 6 * c)) & 63];
  }
  return out;
}

/** `random` must be 32 bytes from a cryptographic source; `sha256` hashes the text's UTF-8. */
export async function createPkce(
  random: Uint8Array,
  sha256: (text: string) => Promise<Uint8Array>,
): Promise<Pkce> {
  if (random.length < 32) throw new Error('PKCE needs 32 random bytes');
  const verifier = base64Url(random);
  return { verifier, challenge: base64Url(await sha256(verifier)) };
}

/** Whether Google is switched on in Supabase; false when that cannot be read. */
export async function googleEnabled(server: AuthServer, fetch: Fetch): Promise<boolean> {
  try {
    const res = await fetch(`${server.supabaseUrl}/auth/v1/settings`, {
      method: 'GET',
      headers: { apikey: server.supabaseAnonKey },
    });
    const body = res.ok ? ((await res.json()) as { external?: { google?: unknown } }) : null;
    return body?.external?.google === true;
  } catch {
    return false;
  }
}

/** The page to open; Supabase sends the browser on to Google. */
export function authorizeUrl(server: AuthServer, returnTo: string, pkce: Pkce): string {
  const query = [
    ['provider', 'google'],
    ['redirect_to', returnTo],
    ['code_challenge', pkce.challenge],
    ['code_challenge_method', 's256'],
    // People share phones and computers: they choose the account each time.
    ['prompt', 'select_account'],
  ]
    .map(([k, v]) => `${k}=${encodeURIComponent(v!)}`)
    .join('&');
  return `${server.supabaseUrl}/auth/v1/authorize?${query}`;
}

export type GoogleReturn = { code: string } | { cancelled: true } | { failed: true };

/** What the return address says, or null when it is not a return from Google. */
export function readReturn(url: string): GoogleReturn | null {
  const said = new Map<string, string>();
  for (const part of url.split(/[?#]/).slice(1).join('&').split('&')) {
    const [k, v = ''] = part.split('=');
    try {
      if (k) said.set(k, decodeURIComponent(v.replace(/\+/g, ' ')));
    } catch {
      // Not percent-encoding: not ours.
    }
  }
  const code = said.get('code');
  if (code) return { code };
  if (!said.has('error')) return null;
  // "Cancel" on Google's page is not a problem to report.
  return said.get('error') === 'access_denied' && !said.get('error_code')
    ? { cancelled: true }
    : { failed: true };
}

export interface GoogleSession {
  accessToken: string;
  refreshToken: string;
  email: string;
}
export type ExchangeResult =
  { ok: true; session: GoogleSession } | { ok: false; reason: 'network' | 'failed' };

export async function exchangeCode(
  server: AuthServer,
  fetch: Fetch,
  code: string,
  verifier: string,
): Promise<ExchangeResult> {
  try {
    const res = await fetch(`${server.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: { apikey: server.supabaseAnonKey, 'content-type': 'application/json' },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
    });
    const s = (res.ok ? await res.json() : null) as {
      access_token?: unknown;
      refresh_token?: unknown;
      user?: { email?: unknown };
    } | null;
    if (
      typeof s?.access_token !== 'string' ||
      typeof s.refresh_token !== 'string' ||
      typeof s.user?.email !== 'string'
    )
      return { ok: false, reason: 'failed' };
    return {
      ok: true,
      session: {
        accessToken: s.access_token,
        refreshToken: s.refresh_token,
        email: s.user.email,
      },
    };
  } catch (err) {
    return { ok: false, reason: isNetworkError(err) ? 'network' : 'failed' };
  }
}

/**
 * Google skips the emailed code, so also the refusal a banned member gets there. Asked before the
 * session is kept, so they see the ban and its appeal instead of an app that answers nothing (the
 * API refuses a banned account's sessions whatever this says).
 */
export async function bannedAfterGoogle(deps: GuardDeps, email: string): Promise<boolean> {
  try {
    return (await callGuard(deps, email)).status === 403;
  } catch {
    return false;
  }
}

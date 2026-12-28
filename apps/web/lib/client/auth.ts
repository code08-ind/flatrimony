import {
  fetchWithTimeout,
  type AuthClient,
  type AuthError,
  type GoogleSession,
  type GoogleTab,
} from '@flatrimony/client';
import { resetDraft } from './onboarding';
import { forgetStay } from './stay';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Supabase Auth's error body: `error_code` in current versions, `code` (a string) in some. */
async function authError(res: Response): Promise<AuthError> {
  const body = (await res.json().catch(() => null)) as {
    error_code?: unknown;
    code?: unknown;
  } | null;
  const code =
    typeof body?.error_code === 'string'
      ? body.error_code
      : typeof body?.code === 'string'
        ? body.code
        : undefined;
  return { status: res.status, ...(code ? { code } : {}) };
}

/**
 * The two Supabase Auth calls of the email-code sign-in (docs/05 §2), straight from the browser so
 * Supabase applies its per-IP limits to the user. A verified session is handed to this site's
 * server at once (/api/session, HttpOnly cookies); the tokens are not kept in the page.
 */
export function webAuthClient(
  config: { supabaseUrl: string; supabaseAnonKey: string },
  fetchImpl: Fetch = (url, init) => fetchWithTimeout(url, init),
  /**
   * false: only existing accounts get a code (the deletion page). An address without an account
   * then gets the same answer as one with an account, so the page does not tell who has one.
   */
  { createUser = true }: { createUser?: boolean } = {},
): AuthClient {
  const headers = { apikey: config.supabaseAnonKey, 'content-type': 'application/json' };
  return {
    async signInWithOtp({ email, options }) {
      const res = await fetchImpl(`${config.supabaseUrl}/auth/v1/otp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email,
          create_user: createUser,
          ...(options?.data ? { data: options.data } : {}),
        }),
      });
      if (res.ok) return { error: null };
      const error = await authError(res);
      // "Signups not allowed": no account with this address. Answer as if a code was sent.
      if (!createUser && error.status === 422 && error.code === 'otp_disabled')
        return { error: null };
      return { error };
    },
    async verifyOtp({ email, token, type }) {
      const res = await fetchImpl(`${config.supabaseUrl}/auth/v1/verify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, token, type }),
      });
      if (!res.ok) return { error: await authError(res) };
      const session = (await res.json().catch(() => null)) as {
        access_token?: unknown;
        refresh_token?: unknown;
      } | null;
      if (typeof session?.access_token !== 'string' || typeof session.refresh_token !== 'string')
        return { error: { status: 500 } };
      const stored = await storeSession(
        { accessToken: session.access_token, refreshToken: session.refresh_token },
        fetchImpl,
      );
      return { error: stored ? null : { status: 500 } };
    },
  };
}

/** Hands a new session to this site's server, once (HttpOnly cookies). */
export async function storeSession(
  session: Pick<GoogleSession, 'accessToken' | 'refreshToken'>,
  fetchImpl: Fetch = (url, init) => fetchWithTimeout(url, init),
): Promise<boolean> {
  const res = await fetchImpl('/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
    }),
  });
  return res.ok;
}

/** This tab, for a trip to Google and back (packages/client/src/auth/google-web.ts). */
export const googleTab = (): GoogleTab => ({
  storage: window.sessionStorage,
  random: () => crypto.getRandomValues(new Uint8Array(32)),
  sha256: async (text) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
});

const DEVICE_KEY = 'flatrimony.install_id';
let cachedDevice: string | undefined;

/**
 * A random id for this browser, for otp-guard's per-device limits and device bans (FR-AUTH-08).
 * Not a fingerprint; clearing site data resets it. The API only stores its HMAC.
 */
export function getDeviceId(): string {
  if (cachedDevice) return cachedDevice;
  try {
    const existing = window.localStorage.getItem(DEVICE_KEY);
    if (existing) return (cachedDevice = existing);
    const id = crypto.randomUUID();
    window.localStorage.setItem(DEVICE_KEY, id);
    return (cachedDevice = id);
  } catch {
    // Storage blocked (private mode): a per-tab id still lets the guard count this tab.
    return (cachedDevice = crypto.randomUUID());
  }
}

/**
 * Signs out on this site (`global`: on every phone and browser, which also stop getting pushes):
 * the server revokes the session(s) and clears its cookies. False when that
 * did not happen (offline, refused): the page must not carry on as if signed out.
 */
export async function signOut(scope: 'local' | 'global' = 'local'): Promise<boolean> {
  // The unsaved onboarding answers belong to this person: never to whoever signs in next.
  resetDraft();
  forgetStay();
  try {
    const url = scope === 'global' ? '/api/session?scope=global' : '/api/session';
    const res = await fetch(url, { method: 'DELETE', credentials: 'same-origin' });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Changing the email address, last step (FR-AUTH-03): one of the two codes Supabase Auth sent, to
 * the address it was sent to. Checked with Supabase from the browser (its per-IP limits apply to
 * the user). The second right code changes the address and answers with a new session, which is
 * handed to this site's server at once; the first one answers without a session.
 */
export async function verifyEmailChange(
  config: { supabaseUrl: string; supabaseAnonKey: string },
  email: string,
  token: string,
  fetchImpl: Fetch = (url, init) => fetchWithTimeout(url, init),
): Promise<{ error: AuthError | null }> {
  const res = await fetchImpl(`${config.supabaseUrl}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: config.supabaseAnonKey, 'content-type': 'application/json' },
    body: JSON.stringify({ email, token, type: 'email_change' }),
  });
  if (!res.ok) return { error: await authError(res) };
  const session = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
  } | null;
  // If the new session cannot be stored the address has changed all the same: the site asks the
  // member to sign in again (with the new address) on its next call.
  if (typeof session?.access_token === 'string' && typeof session.refresh_token === 'string')
    await storeSession(
      { accessToken: session.access_token, refreshToken: session.refresh_token },
      fetchImpl,
    ).catch(() => false);
  return { error: null };
}

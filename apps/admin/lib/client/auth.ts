/**
 * Staff sign-in (FR-ADM-01): a code to the staff member's email, verified with Supabase Auth from
 * the browser, then handed once to this site's server (HttpOnly cookies, /api/session). A code
 * never creates an account here (`create_user: false`): staff are existing accounts given a role. (Google
 * sign-in would create one for anybody who tried it, so it is not offered here.)
 */
import { normaliseEmail } from '@flatrimony/shared';

export interface PublicConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

type Result = { ok: true } | { ok: false; message: string };

/** The address trimmed and in lower case, or null. */
export function cleanEmail(input: string): string | null {
  return normaliseEmail(input)?.address.toLowerCase() ?? null;
}

const headers = (c: PublicConfig) => ({
  apikey: c.supabaseAnonKey,
  'content-type': 'application/json',
});

export async function sendCode(config: PublicConfig, email: string): Promise<Result> {
  try {
    const res = await fetch(`${config.supabaseUrl}/auth/v1/otp`, {
      method: 'POST',
      headers: headers(config),
      body: JSON.stringify({ email, create_user: false }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429)
      return { ok: false, message: 'Too many codes. Wait a little, then try again.' };
    // Any other answer moves on to the code step, so this page never says whether an address has an
    // account (a code only reaches a staff member's mailbox; T6.3 adds Cloudflare Access in front).
    return { ok: true };
  } catch {
    return { ok: false, message: 'No connection. Try again.' };
  }
}

export async function verifyCode(
  config: PublicConfig,
  email: string,
  code: string,
): Promise<Result> {
  try {
    const res = await fetch(`${config.supabaseUrl}/auth/v1/verify`, {
      method: 'POST',
      headers: headers(config),
      body: JSON.stringify({ email, token: code, type: 'email' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok)
      return {
        ok: false,
        message:
          res.status === 429
            ? 'Too many tries. Wait a little.'
            : 'That code did not match or has expired.',
      };
    const s = (await res.json()) as { access_token?: unknown; refresh_token?: unknown };
    if (typeof s.access_token !== 'string' || typeof s.refresh_token !== 'string')
      return { ok: false, message: 'Sign-in failed. Try again.' };
    const stored = await fetch('/api/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accessToken: s.access_token, refreshToken: s.refresh_token }),
    });
    return stored.ok ? { ok: true } : { ok: false, message: 'Sign-in failed. Try again.' };
  } catch {
    return { ok: false, message: 'No connection. Try again.' };
  }
}

/** A page to return to after sign-in: a path on this site only (never `//other.site`). */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\')
    ? next
    : '/';
}

/** Back to sign-in, then to this page (the session ended or was revoked). */
export function toSignIn(): void {
  const here = window.location.pathname + window.location.search;
  window.location.replace(`/sign-in?next=${encodeURIComponent(here)}`);
}

/** Ends the session on this site (the server revokes it at Supabase). */
export async function signOut(): Promise<void> {
  await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin' }).catch(
    () => undefined,
  );
}

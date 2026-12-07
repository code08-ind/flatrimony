/**
 * Staff sign-in (FR-ADM-01): a code to the staff member's phone, verified with Supabase Auth from
 * the browser, then handed once to this site's server (HttpOnly cookies, /api/session). A code
 * never creates an account here (`create_user: false`): staff are existing accounts given a role.
 */
export interface PublicConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

type Result = { ok: true } | { ok: false; message: string };

const MOBILE = /^[6-9]\d{9}$/;

/** "98765 43210" → "+919876543210", or null. */
export function toE164(input: string): string | null {
  const digits = input.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  return MOBILE.test(digits) ? `+91${digits}` : null;
}

const headers = (c: PublicConfig) => ({
  apikey: c.supabaseAnonKey,
  'content-type': 'application/json',
});

export async function sendCode(config: PublicConfig, phone: string): Promise<Result> {
  try {
    const res = await fetch(`${config.supabaseUrl}/auth/v1/otp`, {
      method: 'POST',
      headers: headers(config),
      body: JSON.stringify({ phone, create_user: false }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429)
      return { ok: false, message: 'Too many codes. Wait a little, then try again.' };
    // Any other answer moves on to the code step, so this page never says whether a number has an
    // account (a code only reaches a staff member's phone; T6.3 adds Cloudflare Access in front).
    return { ok: true };
  } catch {
    return { ok: false, message: 'No connection. Try again.' };
  }
}

export async function verifyCode(
  config: PublicConfig,
  phone: string,
  code: string,
): Promise<Result> {
  try {
    const res = await fetch(`${config.supabaseUrl}/auth/v1/verify`, {
      method: 'POST',
      headers: headers(config),
      body: JSON.stringify({ phone, token: code, type: 'sms' }),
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

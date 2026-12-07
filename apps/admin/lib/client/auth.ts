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
    if (res.ok) return { ok: true };
    if (res.status === 429)
      return { ok: false, message: 'Too many codes. Wait a little, then try again.' };
    // Unknown numbers are told the same as known ones would be by the next step: no account lookup.
    return { ok: false, message: 'We could not send a code to that number.' };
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

/** Ends the session on this site (the server revokes it at Supabase). */
export async function signOut(): Promise<void> {
  await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin' }).catch(
    () => undefined,
  );
}

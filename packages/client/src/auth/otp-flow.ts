/**
 * Email-code sign-in (FR-AUTH-01/02/08; docs/05 §2). Pure orchestration with injected
 * dependencies so it is unit-tested without React Native, Supabase or the network.
 *
 *   requestOtp: POST /v1/auth/otp-guard  →  supabase.auth.signInWithOtp({ email })
 *   verifyOtp:  supabase.auth.verifyOtp({ email, token, type: 'email' })
 *
 * A code Auth refuses is also tried as the fixed code of Google Play's reviewers (reviewCode).
 *
 * Results are typed outcomes the screens map to translated messages; raw server text is never
 * shown (it is English-only and may change).
 */
import { normaliseEmail } from '@flatrimony/shared';

export type RequestOtpResult =
  | { ok: true }
  | { ok: false; reason: 'rate_limited'; retryAfterSeconds: number }
  | { ok: false; reason: 'resend_too_soon' }
  | { ok: false; reason: 'too_many_requests' }
  | { ok: false; reason: 'banned' }
  | { ok: false; reason: 'invalid_email' }
  | { ok: false; reason: 'network' }
  | { ok: false; reason: 'unavailable' };

export type VerifyOtpResult =
  | { ok: true }
  | { ok: false; reason: 'wrong_or_expired_code' }
  | { ok: false; reason: 'too_many_attempts' }
  | { ok: false; reason: 'network' }
  | { ok: false; reason: 'unavailable' };

/** The subset of supabase-js we use; its errors carry `status` and `code`. */
export interface AuthClient {
  signInWithOtp(args: {
    email: string;
    /** `data` is kept on a new account: the Send Email hook writes in its language. */
    options?: { data?: { language: 'en' | 'hi' } };
  }): Promise<{ error: AuthError | null }>;
  verifyOtp(args: {
    email: string;
    token: string;
    type: 'email';
  }): Promise<{ error: AuthError | null }>;
}
export interface AuthError {
  status?: number;
  code?: string;
  name?: string;
}

/** What the guard call needs (also after a Google sign-in, see google.ts). */
export interface GuardDeps {
  /** fetch-compatible */
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
  ) => Promise<{
    status: number;
    json(): Promise<unknown>;
  }>;
  apiUrl: string;
  deviceId: string;
  appVersion: string;
  platform: 'android' | 'ios' | 'web';
}

export interface FlowDeps extends GuardDeps {
  auth: AuthClient;
}

const NETWORK_ERROR_NAMES = new Set(['AuthRetryableFetchError', 'AbortError', 'TimeoutError']);

/** No connection, DNS failure or our request timeout (fetchWithTimeout aborts). */
export function isNetworkError(err: unknown): boolean {
  return (
    err instanceof TypeError ||
    NETWORK_ERROR_NAMES.has((err as { name?: string } | null)?.name ?? '')
  );
}

/**
 * Whether a failed verification should empty the code boxes. A wrong or used-up code is cleared
 * (the user needs a new one); after a network or server failure the code is kept, so "Verify"
 * can simply be tapped again without finding the email once more.
 */
export function clearsCode(reason: Exclude<VerifyOtpResult, { ok: true }>['reason']): boolean {
  return reason === 'wrong_or_expired_code' || reason === 'too_many_attempts';
}

/** The address as it is used everywhere (trimmed, lower case), or null when it is not one. */
export function cleanEmail(input: string): string | null {
  return normaliseEmail(input)?.address.toLowerCase() ?? null;
}

/** Our guard: bans and per address/device/IP limits (advisory; the hook enforces them). */
export function callGuard(deps: GuardDeps, email: string) {
  return deps.fetch(`${deps.apiUrl}/v1/auth/otp-guard`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-app-platform': deps.platform,
      'x-app-version': deps.appVersion,
    },
    body: JSON.stringify({ email, deviceId: deps.deviceId }),
  });
}

export async function requestOtp(
  deps: FlowDeps,
  email: string,
  options: { language?: 'en' | 'hi' } = {},
): Promise<RequestOtpResult> {
  let guard;
  try {
    guard = await callGuard(deps, email);
  } catch {
    return { ok: false, reason: 'network' };
  }
  if (guard.status === 429) {
    const body = (await guard.json().catch(() => ({}))) as { retryAfterSeconds?: unknown };
    const wait =
      typeof body.retryAfterSeconds === 'number' && body.retryAfterSeconds > 0
        ? body.retryAfterSeconds
        : 60;
    return { ok: false, reason: 'rate_limited', retryAfterSeconds: wait };
  }
  if (guard.status === 403) return { ok: false, reason: 'banned' };
  if (guard.status === 422) return { ok: false, reason: 'invalid_email' };
  if (guard.status !== 200) return { ok: false, reason: 'unavailable' };

  try {
    const { error } = await deps.auth.signInWithOtp({
      email,
      ...(options.language ? { options: { data: { language: options.language } } } : {}),
    });
    if (!error) return { ok: true };
    // The 30 s per-address interval (auth.email.max_frequency) vs Auth's own per-IP request
    // limits, which can last minutes (many users share one carrier IP).
    if (error.code === 'over_email_send_rate_limit')
      return { ok: false, reason: 'resend_too_soon' };
    if (error.status === 429) return { ok: false, reason: 'too_many_requests' };
    if (error.status === 400) return { ok: false, reason: 'invalid_email' };
    if (isNetworkError(error)) return { ok: false, reason: 'network' };
    return { ok: false, reason: 'unavailable' };
  } catch (err) {
    return { ok: false, reason: isNetworkError(err) ? 'network' : 'unavailable' };
  }
}

/** What a failed Auth `/verify` call means to the member. */
export function verifyFailure(error: AuthError): Exclude<VerifyOtpResult, { ok: true }> {
  if (error.status === 429) return { ok: false, reason: 'too_many_attempts' };
  if (error.status === 401 || error.status === 403 || error.code === 'otp_expired')
    return { ok: false, reason: 'wrong_or_expired_code' };
  if (isNetworkError(error)) return { ok: false, reason: 'network' };
  return { ok: false, reason: 'unavailable' };
}

/**
 * The fixed code of Google Play's reviewers, who cannot open the mailbox (docs/launch/play-store.md
 * §6): the API swaps it for a one-time code, for review accounts only. Null for everyone else.
 */
async function reviewCode(
  deps: Pick<GuardDeps, 'fetch' | 'apiUrl'>,
  email: string,
  code: string,
): Promise<string | null> {
  try {
    const res = await deps.fetch(`${deps.apiUrl}/v1/auth/review-code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, code }),
    });
    const body = res.status === 200 ? ((await res.json()) as { token?: unknown }) : null;
    return typeof body?.token === 'string' ? body.token : null;
  } catch {
    return null;
  }
}

/** Checks a code. With `fetch` and `apiUrl` (the sign-in screens) a reviewer's code works too. */
export async function verifyOtp(
  deps: Pick<FlowDeps, 'auth'> & Partial<Pick<GuardDeps, 'fetch' | 'apiUrl'>>,
  email: string,
  code: string,
): Promise<VerifyOtpResult> {
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: 'wrong_or_expired_code' };
  try {
    const { error } = await deps.auth.verifyOtp({ email, token: code, type: 'email' });
    if (!error) return { ok: true };
    const failure = verifyFailure(error);
    if (failure.reason !== 'wrong_or_expired_code' || !deps.fetch || !deps.apiUrl) return failure;
    const token = await reviewCode({ fetch: deps.fetch, apiUrl: deps.apiUrl }, email, code);
    if (!token) return failure;
    const { error: refused } = await deps.auth.verifyOtp({ email, token, type: 'email' });
    return refused ? verifyFailure(refused) : { ok: true };
  } catch (err) {
    return { ok: false, reason: isNetworkError(err) ? 'network' : 'unavailable' };
  }
}

/**
 * The member's email address on the website (FR-AUTH-03; docs/05 §2), for changing it. Supabase
 * Auth needs the session's access token for both calls, and the browser does not hold it (HttpOnly
 * cookies), so this server makes them:
 *   GET  → 200 { email } (from Supabase Auth itself), 401 without a session
 *   POST { email } → 204 once Supabase Auth has sent a code to BOTH addresses
 *        (`409 auth.email_in_use`, `429 auth.rate_limited`, 502 otherwise)
 * The browser then checks both codes with Supabase itself (lib/client/auth.ts); the address
 * changes only when both are right. Addresses are never logged.
 */
import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { EmailAddress } from '@flatrimony/shared';
import { webConfig } from '../../../lib/server/config';
import {
  ACCESS_COOKIE,
  cookieOptions,
  needsRefresh,
  REFRESH_COOKIE,
  refreshTokens,
  sameOrigin,
} from '../../../lib/server/session';

export const dynamic = 'force-dynamic';

const Body = z.object({ email: EmailAddress }).strict();

const problem = (status: number, code: string, title: string) =>
  NextResponse.json(
    { type: `https://docs.flatrimony.in/errors/${code}`, title, status, code },
    {
      status,
      headers: { 'content-type': 'application/problem+json', 'cache-control': 'no-store' },
    },
  );

/** The access token, renewed first when it is about to expire (the cookies follow). */
async function accessToken(): Promise<string | null> {
  const config = webConfig();
  const jar = await cookies();
  const access = jar.get(ACCESS_COOKIE)?.value;
  const refresh = jar.get(REFRESH_COOKIE)?.value;
  if (!refresh) return null;
  if (!needsRefresh(access, Date.now())) return access ?? null;
  const renewed = await refreshTokens(config, refresh);
  if (typeof renewed !== 'object') return null;
  jar.set(ACCESS_COOKIE, renewed.accessToken, cookieOptions(config));
  jar.set(REFRESH_COOKIE, renewed.refreshToken, cookieOptions(config));
  return renewed.accessToken;
}

export async function GET() {
  const config = webConfig();
  const token = await accessToken();
  if (!token) return problem(401, 'auth.required', 'Sign in');
  const res = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: config.supabaseAnonKey, authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (!res) return problem(502, 'auth.unavailable', 'Try again');
  if (res.status === 401 || res.status === 403) return problem(401, 'auth.required', 'Sign in');
  const user = (await res.json().catch(() => null)) as { email?: unknown } | null;
  return NextResponse.json(
    { email: typeof user?.email === 'string' && user.email ? user.email : null },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export async function POST(req: Request) {
  const h = await headers();
  if (!sameOrigin(h.get('origin'), h.get('host'))) return problem(403, 'forbidden', 'Forbidden');
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return problem(400, 'validation.failed', 'Validation failed');
  const config = webConfig();
  const token = await accessToken();
  if (!token) return problem(401, 'auth.required', 'Sign in');
  const res = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
    method: 'PUT',
    headers: {
      apikey: config.supabaseAnonKey,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email: parsed.data.email }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res) return problem(502, 'auth.unavailable', 'Try again');
  if (res.ok)
    return new NextResponse(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  const error = (await res.json().catch(() => null)) as {
    error_code?: unknown;
    code?: unknown;
  } | null;
  const code = typeof error?.error_code === 'string' ? error.error_code : String(error?.code ?? '');
  if (code === 'email_exists') return problem(409, 'auth.email_in_use', 'Address in use');
  if (res.status === 429 || code === 'over_email_send_rate_limit')
    return problem(429, 'auth.rate_limited', 'Too many requests');
  // The session ended meanwhile: sign in again.
  if (res.status === 401) return problem(401, 'auth.required', 'Sign in');
  // Also when the Send Email hook refused an address (a ban): which one is not said.
  return problem(502, 'auth.unavailable', 'Try again');
}

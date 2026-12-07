/**
 * Runs before every request (Next.js 16 "proxy", formerly middleware):
 *
 * 1. Cloudflare Access (T6.3): nothing but Next.js's public build assets (/_next/static/*, the
 *    favicon) is answered unless it came through Access with a valid token for this application
 *    (lib/server/access.ts): pages, 404s, the API proxy, the session route, images and prefetches
 *    alike. Locally, without Access settings, it is skipped.
 * 2. For documents: a fresh nonce and the Content Security Policy that uses it (lib/server/csp.ts).
 *    Next.js reads the policy from the request headers and puts the nonce on its scripts. The API
 *    proxy and Next.js's own prefetches get no policy (they are not pages).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_HEADER, accessConfig, checkAccess } from './lib/server/access';
import { webConfig } from './lib/server/config';
import { contentSecurityPolicy, newNonce } from './lib/server/csp';

const refuse = (status: 403 | 503, text: string) =>
  new NextResponse(text, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Next.js's public build assets: the only paths answered without Access. */
export const isPublicAsset = (pathname: string) =>
  pathname.startsWith('/_next/static/') || pathname === '/favicon.ico';

export async function proxy(request: NextRequest) {
  if (isPublicAsset(request.nextUrl.pathname)) return NextResponse.next();
  const verdict = await checkAccess(request.headers.get(ACCESS_HEADER), accessConfig());
  if (verdict === 'not_configured')
    return refuse(503, 'The admin app is not configured for Cloudflare Access.');
  if (verdict === 'unavailable') return refuse(503, 'Sign-in is unavailable. Try again shortly.');
  if (verdict === 'deny') return refuse(403, 'Sign in through Cloudflare Access.');

  const isDocument =
    !request.nextUrl.pathname.startsWith('/api/') && !request.headers.has('next-router-prefetch');
  if (!isDocument) return NextResponse.next();

  const nonce = newNonce();
  const policy = contentSecurityPolicy(nonce, webConfig(), {
    dev: process.env.NODE_ENV === 'development',
  });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  // Every path: the few public build assets are let through in code (isPublicAsset), exactly.
  matcher: ['/:path*'],
};

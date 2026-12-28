/**
 * Runs before every page (Next.js 16 "proxy", formerly middleware): gives the request a fresh
 * nonce and sets the Content Security Policy that uses it (lib/server/csp.ts). Next.js reads the
 * policy from the request headers and puts the nonce on its scripts, so pages render per request.
 * Only the API proxy, Next.js's static files and its own prefetches skip it.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { webConfig } from './lib/server/config';
import { contentSecurityPolicy, newNonce } from './lib/server/csp';
import { PAGE_HEADER } from './lib/server/require-session';

export function proxy(request: NextRequest) {
  const nonce = newNonce();
  const policy = contentSecurityPolicy(nonce, webConfig(), {
    dev: process.env.NODE_ENV === 'development',
    // Razorpay Checkout is allowed on the Move Pass page only.
    razorpay: /^\/(en|hi)\/profile\/move-pass\/?$/.test(request.nextUrl.pathname),
  });
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set(PAGE_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: [
    {
      // Every document, 404s included. Skipped: the API proxy (JSON, its headers forwarded as they
      // are) and Next.js's own static files and images.
      source: '/((?!api/|_next/static|_next/image|favicon.ico).*)',
      // App Router prefetches carry this header; a browser's own prefetch of a document does not
      // skip the policy (it may become the page).
      missing: [{ type: 'header', key: 'next-router-prefetch' }],
    },
  ],
};

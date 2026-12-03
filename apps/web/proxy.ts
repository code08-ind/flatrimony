/**
 * Runs before every page (Next.js 16 "proxy", formerly middleware): gives the request a fresh
 * nonce and sets the Content Security Policy that uses it (lib/server/csp.ts). Next.js reads the
 * policy from the request headers and puts the nonce on its scripts, so pages render per request.
 * API routes, static files and prefetches skip it (they are not documents).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { webConfig } from './lib/server/config';
import { contentSecurityPolicy, newNonce } from './lib/server/csp';

export function proxy(request: NextRequest) {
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
  matcher: [
    {
      source:
        '/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|svg|webp|ico|txt|xml)$).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};

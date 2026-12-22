import type { NextConfig } from 'next';

// Security headers (docs/03 §14). The Content Security Policy is per request, with a nonce
// (proxy.ts, lib/server/csp.ts). Cross-origin isolation (COEP) is not set: signed photo URLs from
// Storage would need CORP headers we do not control.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Location only for this site itself: live location sharing and SOS (FR-SAFE-02, 03).
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
];

const config: NextConfig = {
  output: 'standalone',
  // The legal pages read their reviewed text from content/legal/policies (lib/legal.ts).
  outputFileTracingIncludes: { '/[locale]/**': ['./content/legal/policies/**'] },
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // The selfie check page (T16.3, FR-VER-04): the one page that uses the camera; never cached,
      // no referrer. Listed after the rule above so its Permissions-Policy wins.
      {
        source: '/:locale(en|hi)/liveness/:sessionId',
        headers: [
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      // The trusted contacts' page (T5.6): someone's live location; never cached, no referrer.
      {
        source: '/:locale(en|hi)/s',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
    ];
  },
};

export default config;

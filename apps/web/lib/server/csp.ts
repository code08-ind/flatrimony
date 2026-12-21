/**
 * The web app's Content Security Policy (spec §7.4; docs/03 §14), nonce-based: every page gets a
 * fresh nonce, and only scripts carrying it (Next.js's own, which it marks from the request's
 * policy) or loaded by them run. The browser talks to this site, the API (OTP guard) and Supabase
 * (Auth for the OTP, Storage for signed photo uploads and views); nothing else.
 */
import type { WebConfig } from './config';

/** A random nonce, base64 (128 bits). */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

const origin = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

export function contentSecurityPolicy(
  nonce: string,
  config: Pick<WebConfig, 'apiUrl' | 'supabaseUrl' | 'secureCookies'> & { webMapKey?: string },
  { dev = false }: { dev?: boolean } = {},
): string {
  const api = origin(config.apiUrl);
  const supabase = origin(config.supabaseUrl);
  const remote = [api, supabase].filter((o): o is string => !!o && o !== 'null');
  // Google Maps JavaScript API (Discover's map, only when the founder turned it on): its tiles and
  // glyphs, its requests, and its stylesheet and font. Nothing else is opened up.
  const map = config.webMapKey
    ? {
        img: ['https://maps.googleapis.com', 'https://maps.gstatic.com', 'https://*.ggpht.com'],
        connect: ['https://maps.googleapis.com'],
        style: ['https://fonts.googleapis.com'],
        font: ['https://fonts.gstatic.com'],
      }
    : { img: [], connect: [], style: [], font: [] };
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    // 'strict-dynamic': scripts the nonced ones load are trusted too; hosts are then ignored.
    // Development only: React's dev build needs eval for its tooling.
    [
      'script-src',
      ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    ],
    // Next.js and React set inline style attributes; styles cannot run code.
    ['style-src', ["'self'", "'unsafe-inline'", ...map.style]],
    // Signed photo URLs from Storage; blob: and data: for previews of photos being added.
    ['img-src', ["'self'", 'blob:', 'data:', ...remote, ...map.img]],
    ['font-src', ["'self'", ...map.font]],
    ['connect-src', ["'self'", ...remote, ...map.connect]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
    ['manifest-src', ["'self'"]],
    ['worker-src', ["'self'", 'blob:']],
  ];
  const policy = directives.map(([k, v]) => `${k} ${[...new Set(v)].join(' ')}`);
  // Plain http only locally.
  if (config.secureCookies) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

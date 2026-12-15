/**
 * The admin app's Content Security Policy (spec §7.4; docs/03 §14), nonce-based as the web app's:
 * every page gets a fresh nonce, and only scripts carrying it (Next.js's own) or loaded by them run.
 * The browser talks to this site and to Supabase Auth (the sign-in code); nothing else, and it
 * shows images only from Supabase Storage (signed links to photos in reported chats).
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
  config: Pick<WebConfig, 'supabaseUrl' | 'secureCookies'>,
  { dev = false }: { dev?: boolean } = {},
): string {
  const supabase = origin(config.supabaseUrl);
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    // 'strict-dynamic': scripts the nonced ones load are trusted too; hosts are then ignored.
    // Development only: React's dev build needs eval for its tooling.
    [
      'script-src',
      ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(dev ? ["'unsafe-eval'"] : [])],
    ],
    // Next.js and React set inline style attributes; styles cannot run code.
    ['style-src', ["'self'", "'unsafe-inline'"]],
    // Photos sent in a reported chat (FR-CHAT-02): 1-hour signed URLs from Supabase Storage.
    // No images from anywhere else.
    ['img-src', ["'self'", 'data:', ...(supabase && supabase !== 'null' ? [supabase] : [])]],
    ['font-src', ["'self'"]],
    // Supabase Auth for the sign-in code; everything else goes through this site.
    ['connect-src', ["'self'", ...(supabase && supabase !== 'null' ? [supabase] : [])]],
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

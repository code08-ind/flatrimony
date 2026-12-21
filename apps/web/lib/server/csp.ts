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
  config: Pick<WebConfig, 'apiUrl' | 'supabaseUrl' | 'secureCookies'>,
  {
    dev = false,
    liveness,
  }: {
    dev?: boolean;
    /** The selfie check page only (T16.3): what AWS's Face Liveness detector talks to. */
    liveness?: { region: string };
  } = {},
): string {
  const api = origin(config.apiUrl);
  const supabase = origin(config.supabaseUrl);
  const remote = [api, supabase].filter((o): o is string => !!o && o !== 'null');
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    // 'strict-dynamic': scripts the nonced ones load are trusted too; hosts are then ignored.
    // Development only: React's dev build needs eval for its tooling.
    [
      'script-src',
      [
        "'self'",
        `'nonce-${nonce}'`,
        "'strict-dynamic'",
        ...(dev ? ["'unsafe-eval'"] : []),
        // The face-detection model runs as WebAssembly (selfie check page only).
        ...(liveness ? ["'wasm-unsafe-eval'"] : []),
      ],
    ],
    // Next.js and React set inline style attributes; styles cannot run code.
    ['style-src', ["'self'", "'unsafe-inline'"]],
    // Signed photo URLs from Storage; blob: and data: for previews of photos being added.
    ['img-src', ["'self'", 'blob:', 'data:', ...remote]],
    ['font-src', ["'self'"]],
    // The selfie check page also reaches Cognito (credentials), Rekognition (the liveness stream)
    // and AWS's CDN (face-detection model and WebAssembly).
    [
      'connect-src',
      [
        "'self'",
        ...remote,
        ...(liveness
          ? [
              `https://cognito-identity.${liveness.region}.amazonaws.com`,
              `https://rekognition.${liveness.region}.amazonaws.com`,
              `wss://streaming-rekognition.${liveness.region}.amazonaws.com`,
              'https://cdn.liveness.rekognition.amazonaws.com',
            ]
          : []),
      ],
    ],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
    ['manifest-src', ["'self'"]],
    ['worker-src', ["'self'", 'blob:']],
    // The camera's video and recorded chunks (selfie check page only).
    ...(liveness ? ([['media-src', ["'self'", 'blob:']]] as [string, string[]][]) : []),
  ];
  const policy = directives.map(([k, v]) => `${k} ${[...new Set(v)].join(' ')}`);
  // Plain http only locally.
  if (config.secureCookies) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

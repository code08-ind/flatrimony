/**
 * The web app's Content Security Policy (spec §7.4; docs/03 §14), nonce-based: every page gets a
 * fresh nonce, and only scripts carrying it (Next.js's own, which it marks from the request's
 * policy) or loaded by them run. The browser talks to this site, the API (OTP guard) and Supabase
 * (Auth for the OTP, Storage for signed photo uploads and views), and walkthrough videos come from
 * Cloudflare R2; nothing else.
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

/**
 * What Razorpay Checkout (checkout.js and its payment frame) needs, only on the Move Pass page
 * (T16.7). From Razorpay's Checkout CSP guidance (hosts not re-confirmed against the live docs).
 */
const RAZORPAY = {
  frame: ['https://api.razorpay.com', 'https://checkout.razorpay.com'],
  connect: ['https://api.razorpay.com', 'https://lumberjack.razorpay.com'],
  img: ['https://*.razorpay.com'],
};

export function contentSecurityPolicy(
  nonce: string,
  config: Pick<WebConfig, 'apiUrl' | 'supabaseUrl' | 'secureCookies'> & { webMapKey?: string },
  {
    dev = false,
    razorpay = false,
    liveness,
  }: {
    dev?: boolean;
    razorpay?: boolean;
    /** The selfie check page only (T16.3): what AWS's Face Liveness detector talks to. */
    liveness?: { region: string };
  } = {},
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
    ['style-src', ["'self'", "'unsafe-inline'", ...map.style]],
    // Signed photo URLs from Storage; blob: and data: for previews of photos being added.
    [
      'img-src',
      ["'self'", 'blob:', 'data:', ...remote, ...map.img, ...(razorpay ? RAZORPAY.img : [])],
    ],
    ['font-src', ["'self'", ...map.font]],
    // The selfie check page also reaches Cognito (credentials), Rekognition (the liveness stream)
    // and AWS's CDN (face-detection model and WebAssembly).
    [
      'connect-src',
      [
        "'self'",
        ...remote,
        ...map.connect,
        ...(razorpay ? RAZORPAY.connect : []),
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
    ...(razorpay ? ([['frame-src', ["'self'", ...RAZORPAY.frame]]] as [string, string[]][]) : []),
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'", ...(razorpay ? RAZORPAY.frame.slice(0, 1) : [])]],
    ['frame-ancestors', ["'none'"]],
    ['manifest-src', ["'self'"]],
    ['worker-src', ["'self'", 'blob:']],
    // Walkthrough videos through signed links: Cloudflare R2, or Supabase Storage. blob: is the
    // camera's own video on the selfie check page.
    [
      'media-src',
      [
        "'self'",
        'blob:',
        ...(supabase && supabase !== 'null' ? [supabase] : []),
        'https://*.r2.cloudflarestorage.com',
      ],
    ],
  ];
  const policy = directives.map(([k, v]) => `${k} ${[...new Set(v)].join(' ')}`);
  // Plain http only locally.
  if (config.secureCookies) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

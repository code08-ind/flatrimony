import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, newNonce } from '../lib/server/csp';
import { publicConfig, webConfig } from '../lib/server/config';

const config = {
  apiUrl: 'https://api.flatrimony.test',
  supabaseUrl: 'https://abc.supabase.co',
  secureCookies: true,
};

describe('content security policy', () => {
  it('allows only nonced scripts, and talks to this site, the API and Supabase', () => {
    const csp = contentSecurityPolicy('n0nce', config);
    const d = Object.fromEntries(
      csp.split('; ').map((x) => [x.split(' ')[0], x.split(' ').slice(1)]),
    );
    expect(d['script-src']).toEqual(["'self'", "'nonce-n0nce'", "'strict-dynamic'"]);
    expect(d['connect-src']).toEqual([
      "'self'",
      'https://api.flatrimony.test',
      'https://abc.supabase.co',
    ]);
    // Walkthrough videos: signed links to R2 (or Storage), and no other host.
    expect(d['media-src']).toEqual([
      "'self'",
      'blob:',
      'https://abc.supabase.co',
      'https://*.r2.cloudflarestorage.com',
    ]);
    expect(d['frame-ancestors']).toEqual(["'none'"]);
    expect(d['object-src']).toEqual(["'none'"]);
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('allows eval only in development, and plain http only locally', () => {
    const local = contentSecurityPolicy('n', { ...config, secureCookies: false }, { dev: true });
    expect(local).toContain("'unsafe-eval'");
    expect(local).not.toContain('upgrade-insecure-requests');
  });

  it('lets Razorpay Checkout in only when asked (the Move Pass page)', () => {
    const d = (csp: string) =>
      Object.fromEntries(csp.split('; ').map((x) => [x.split(' ')[0], x.split(' ').slice(1)]));
    const off = d(contentSecurityPolicy('n', config));
    expect(off['frame-src']).toBeUndefined();
    expect(JSON.stringify(off)).not.toContain('razorpay');
    const on = d(contentSecurityPolicy('n', config, { razorpay: true }));
    expect(on['frame-src']).toContain('https://api.razorpay.com');
    expect(on['connect-src']).toContain('https://lumberjack.razorpay.com');
    expect(on['script-src']).toEqual(["'self'", "'nonce-n'", "'strict-dynamic'"]);
  });

  it('skips a missing or malformed origin', () => {
    const csp = contentSecurityPolicy('n', { ...config, supabaseUrl: '' });
    expect(csp).toContain("connect-src 'self' https://api.flatrimony.test;");
  });

  it('makes a new 128-bit nonce each time', () => {
    const a = newNonce();
    expect(atob(a)).toHaveLength(16);
    expect(newNonce()).not.toBe(a);
  });

  it('opens up Google Maps only when the website map is on', () => {
    expect(contentSecurityPolicy('n', config)).not.toContain('google');
    const csp = contentSecurityPolicy('n', { ...config, webMapKey: 'k' });
    expect(csp).toContain('https://maps.googleapis.com');
    expect(csp).toContain('https://maps.gstatic.com');
    // Scripts stay nonce-only: the map's loader is added by our own nonced script.
    expect(csp).toContain("script-src 'self' 'nonce-n' 'strict-dynamic';");
  });
});

describe('the website map switch (T16.5)', () => {
  it('is off by default, and needs both the flag and a key', () => {
    expect(webConfig({}).webMapKey).toBe('');
    expect(webConfig({ GOOGLE_MAPS_WEB_API_KEY: 'k' }).webMapKey).toBe('');
    expect(webConfig({ WEB_MAP_ENABLED: 'true' }).webMapKey).toBe('');
    expect(webConfig({ WEB_MAP_ENABLED: 'true', GOOGLE_MAPS_WEB_API_KEY: '  ' }).webMapKey).toBe(
      '',
    );
    expect(webConfig({ WEB_MAP_ENABLED: 'false', GOOGLE_MAPS_WEB_API_KEY: 'k' }).webMapKey).toBe(
      '',
    );
  });
  it('is on with both, and the key then reaches the browser', () => {
    const c = webConfig({ WEB_MAP_ENABLED: 'true', GOOGLE_MAPS_WEB_API_KEY: ' k ' });
    expect(c.webMapKey).toBe('k');
    expect(publicConfig(c).webMapKey).toBe('k');
  });
});

describe('content security policy of the selfie check page (T16.3)', () => {
  const parse = (csp: string) =>
    Object.fromEntries(csp.split('; ').map((x) => [x.split(' ')[0], x.split(' ').slice(1)]));

  it('adds AWS, WebAssembly and the camera stream there, and nowhere else', () => {
    const d = parse(contentSecurityPolicy('n', config, { liveness: { region: 'ap-south-1' } }));
    expect(d['script-src']).toContain("'wasm-unsafe-eval'");
    expect(d['connect-src']).toEqual(
      expect.arrayContaining([
        'https://cognito-identity.ap-south-1.amazonaws.com',
        'wss://streaming-rekognition.ap-south-1.amazonaws.com',
      ]),
    );
    const plain = parse(contentSecurityPolicy('n', config));
    expect(plain['script-src']).not.toContain("'wasm-unsafe-eval'");
    expect(plain['connect-src'].join(' ')).not.toContain('amazonaws');
  });
});

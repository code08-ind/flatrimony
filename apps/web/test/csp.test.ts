import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, newNonce } from '../lib/server/csp';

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
    expect(d['media-src']).toEqual(["'self'", 'blob:']);
    const plain = parse(contentSecurityPolicy('n', config));
    expect(plain['script-src']).not.toContain("'wasm-unsafe-eval'");
    expect(plain['media-src']).toBeUndefined();
    expect(plain['connect-src'].join(' ')).not.toContain('amazonaws');
  });
});

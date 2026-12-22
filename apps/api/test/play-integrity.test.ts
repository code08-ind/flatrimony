/**
 * Play Integrity (T3.6): Google's verifier with a mocked fetch (the Play Console project does not
 * exist yet, so no real token has been decoded), and its settings, including a complete
 * production configuration.
 */
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env.js';
import { googleIntegrityVerifier, IntegrityUnavailable } from '../src/lib/integrity.js';

const PACKAGE = 'in.flatrimony.app';
const HASH = 'a'.repeat(64);
const NOW = Date.parse('2026-12-22T10:00:00Z');
const TOKEN = 'secret-integrity-token';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const SERVICE_ACCOUNT = JSON.stringify({
  client_email: 'play@x.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
});

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Google's documented answer for a genuine app on a genuine device, with parts replaced. */
const payload = (over: Record<string, unknown> = {}) => ({
  tokenPayloadExternal: {
    requestDetails: {
      requestPackageName: PACKAGE,
      requestHash: HASH,
      timestampMillis: String(NOW - 5_000),
    },
    appIntegrity: {
      appRecognitionVerdict: 'PLAY_RECOGNIZED',
      packageName: PACKAGE,
      certificateSha256Digest: ['x'],
      versionCode: '42',
    },
    deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
    accountDetails: { appLicensingVerdict: 'LICENSED' },
    ...over,
  },
});
const request = (over: Record<string, unknown>) =>
  payload({
    requestDetails: { ...payload().tokenPayloadExternal.requestDetails, ...over },
  });

function verifier(
  answer: () => Response | Promise<Response>,
  opts: { serviceAccountJson?: string; allowTestResponses?: boolean } = {
    serviceAccountJson: SERVICE_ACCOUNT,
  },
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const v = googleIntegrityVerifier({
    packageName: PACKAGE,
    now: () => NOW,
    ...opts,
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return /oauth2|metadata/.test(String(url))
        ? reply({ access_token: 'access', expires_in: 3600 })
        : answer();
    }) as typeof fetch,
  });
  return { calls, verify: () => v.verify(TOKEN, HASH) };
}
const verdictOf = (body: unknown) => verifier(() => reply(body)).verify();

describe('Play Integrity (Google)', () => {
  it('decodes a good token with the service account', async () => {
    const { calls, verify } = verifier(() => reply(payload()));
    expect(await verify()).toBe('meets_device_integrity');
    const [auth, decode] = calls;
    const assertion = new URLSearchParams(String(auth!.init.body)).get('assertion')!;
    expect(JSON.parse(Buffer.from(assertion.split('.')[1]!, 'base64url').toString())).toMatchObject(
      { scope: 'https://www.googleapis.com/auth/playintegrity' },
    );
    expect(decode!.url).toBe(
      'https://playintegrity.googleapis.com/v1/in.flatrimony.app:decodeIntegrityToken',
    );
    expect(decode!.init.method).toBe('POST');
    expect((decode!.init.headers as Record<string, string>).authorization).toBe('Bearer access');
    expect(JSON.parse(String(decode!.init.body))).toEqual({ integrityToken: TOKEN });
  });

  it('uses the runtime service account without a key', async () => {
    const { calls, verify } = verifier(() => reply(payload()), {});
    expect(await verify()).toBe('meets_device_integrity');
    expect(calls[0]!.url).toContain('metadata.google.internal');
    expect(new URL(calls[0]!.url).searchParams.get('scopes')).toBe(
      'https://www.googleapis.com/auth/playintegrity',
    );
  });

  it('a token for another request hash is no token', async () => {
    expect(await verdictOf(request({ requestHash: 'b'.repeat(64) }))).toBeNull();
    // A classic request carries a nonce instead of our hash.
    expect(await verdictOf(request({ requestHash: undefined, nonce: HASH }))).toBeNull();
  });

  it('a token of another package is no token', async () => {
    expect(await verdictOf(request({ requestPackageName: 'com.evil.app' }))).toBeNull();
    const app = { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: 'com.evil.app' };
    expect(await verdictOf(payload({ appIntegrity: app }))).toBeNull();
  });

  it('an expired, future or undated token is no token', async () => {
    const at = (ms: number) => verdictOf(request({ timestampMillis: String(NOW + ms) }));
    expect(await at(-10 * 60_000)).toBe('meets_device_integrity');
    expect(await at(-10 * 60_000 - 1)).toBeNull();
    expect(await at(60_001)).toBeNull();
    expect(await verdictOf(request({ timestampMillis: undefined }))).toBeNull();
  });

  it('maps what Google says about the app and the device', async () => {
    const device = (labels?: string[]) =>
      verdictOf(payload({ deviceIntegrity: labels ? { deviceRecognitionVerdict: labels } : {} }));
    expect(
      await device(['MEETS_BASIC_INTEGRITY', 'MEETS_DEVICE_INTEGRITY', 'MEETS_STRONG_INTEGRITY']),
    ).toBe('meets_device_integrity');
    expect(await device(['MEETS_BASIC_INTEGRITY'])).toBe('meets_basic_integrity');
    expect(await device(['MEETS_VIRTUAL_INTEGRITY'])).toBe('failed');
    expect(await device([])).toBe('failed');
    expect(await device()).toBe('failed'); // Google leaves the list out when nothing passed
    for (const appRecognitionVerdict of ['UNRECOGNIZED_VERSION', 'UNEVALUATED', 'UNKNOWN'])
      expect(await verdictOf(payload({ appIntegrity: { appRecognitionVerdict } }))).toBe('failed');
  });

  it("refuses Play Console's fixed test answers unless allowed", async () => {
    const testing = payload({ testingDetails: { isTestingResponse: true } });
    expect(await verdictOf(testing)).toBeNull();
    expect(
      await verifier(() => reply(testing), {
        serviceAccountJson: SERVICE_ACCOUNT,
        allowTestResponses: true,
      }).verify(),
    ).toBe('meets_device_integrity');
  });

  it('a token Google cannot decode is null; Google failing is IntegrityUnavailable', async () => {
    expect(await verifier(() => reply({}, 400)).verify()).toBeNull();
    for (const status of [401, 403, 404, 429, 500, 503])
      await expect(verifier(() => reply({}, status)).verify()).rejects.toBeInstanceOf(
        IntegrityUnavailable,
      );
    await expect(verdictOf({ nothing: 1 })).rejects.toBeInstanceOf(IntegrityUnavailable);
    await expect(verifier(() => new Response('<html>')).verify()).rejects.toBeInstanceOf(
      IntegrityUnavailable,
    );
  });

  it('Google unreachable is IntegrityUnavailable, without the token in the message', async () => {
    const err = await verifier(() => {
      throw new TypeError(`could not send ${TOKEN}`);
    })
      .verify()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IntegrityUnavailable);
    expect((err as Error).message).toBe('google unreachable: TypeError');
  });

  it('signs in again after a 401', async () => {
    let status = 401;
    const { calls, verify } = verifier(() => reply(payload(), status));
    await expect(verify()).rejects.toBeInstanceOf(IntegrityUnavailable);
    status = 200;
    expect(await verify()).toBe('meets_device_integrity');
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(2);
  });
});

describe('Play Integrity env', () => {
  const webhookSecret = `v1,whsec_${Buffer.alloc(32).toString('base64')}`;
  /** Everything the API needs to start in production (made-up values). */
  const production = {
    NODE_ENV: 'production',
    APP_ENV: 'production',
    DATABASE_URL: 'postgres://x',
    SUPABASE_URL: 'https://x.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'k'.repeat(40),
    SUPABASE_JWT_ISSUER: 'https://x.supabase.co/auth/v1',
    SUPABASE_JWKS_URL: 'https://x.supabase.co/auth/v1/.well-known/jwks.json',
    SEND_SMS_HOOK_SECRETS: webhookSecret,
    HASH_PEPPER: 'p'.repeat(40),
    FIELD_ENCRYPTION_KEY: `v1:${Buffer.alloc(32, 1).toString('base64')}`,
    CORS_ALLOWED_ORIGINS: 'https://app.example.com',
    PUBLIC_API_URL: 'https://api.example.com',
    WEB_APP_URL: 'https://app.example.com',
    PLACES_PROVIDER: 'google',
    GOOGLE_PLACES_API_KEY: 'places',
    DIGILOCKER_PROVIDER: 'messagecentral',
    MESSAGE_CENTRAL_EKYC_API_KEY: 'ekyc',
    MESSAGE_CENTRAL_EKYC_CUSTOMER_ID: 'C-1',
    PAYMENTS_PROVIDER: 'razorpay',
    RAZORPAY_KEY_ID: 'rzp',
    RAZORPAY_KEY_SECRET: 'rzp-secret',
    RAZORPAY_WEBHOOK_SECRET: 'w'.repeat(32),
    R2_ENDPOINT: 'https://x.r2.cloudflarestorage.com',
    R2_ACCESS_KEY_ID: 'r2',
    R2_SECRET_ACCESS_KEY: 'r2-secret',
    EMAIL_PROVIDER: 'resend',
    RESEND_API_KEY: 're',
    EMAIL_FROM: 'Flatrimony <no-reply@example.com>',
    SMS_PROVIDER: 'message_central',
    MESSAGE_CENTRAL_CUSTOMER_ID: 'C-2',
    MESSAGE_CENTRAL_KEY: 'a2V5',
    MESSAGE_CENTRAL_SENDER_ID: 'FLTRMY',
    MESSAGE_CENTRAL_OTP_MESSAGE: 'Your code is {otp}',
    PLAY_INTEGRITY_PROVIDER: 'google',
    GOOGLE_PLAY_PACKAGE_NAME: PACKAGE,
  };

  it('a complete production configuration loads with google', () => {
    const env = loadEnv(production);
    expect(env.APP_ENV).toBe('production');
    expect(env.PLAY_INTEGRITY_PROVIDER).toBe('google');
    // The same package setting does not put Play Billing on sale.
    expect(env.PLAY_BILLING_PROVIDER).toBeUndefined();
  });

  it('production still refuses the mock, set or by default', () => {
    for (const PLAY_INTEGRITY_PROVIDER of ['mock', undefined])
      expect(() => loadEnv({ ...production, PLAY_INTEGRITY_PROVIDER })).toThrow(
        'PLAY_INTEGRITY_PROVIDER=mock is not allowed in production',
      );
  });

  it('google needs the package name; errors name settings, never values', () => {
    expect(() => loadEnv({ ...production, GOOGLE_PLAY_PACKAGE_NAME: undefined })).toThrow(
      'PLAY_INTEGRITY_PROVIDER=google needs GOOGLE_PLAY_PACKAGE_NAME',
    );
    expect(() =>
      loadEnv({ ...production, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: 'not-json-secret' }),
    ).toThrow(/^Invalid environment configuration: GOOGLE_PLAY_SERVICE_ACCOUNT_JSON$/);
    expect(() => loadEnv({ ...production, PLAY_INTEGRITY_PROVIDER: 'off' })).toThrow(
      /^Invalid environment configuration: PLAY_INTEGRITY_PROVIDER$/,
    );
  });
});

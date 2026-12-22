/**
 * Play Integrity (FR-LST-05; docs/03 §14 Mobile): the Android app asks Google for a token bound to
 * a request hash (here the walkthrough video's SHA-256), and the API decodes it to learn whether
 * the app and device are genuine. Only the verdict is stored, never the token.
 *
 * `google` asks Google's Play Integrity API to decode the token (it needs the Play Console project,
 * docs/07 T3.6). `mock` decodes `mock.<base64url JSON>` tokens that tests and local runs make with
 * `mockIntegrityToken`; production refuses the mock (env.ts).
 */
import { createHash } from 'node:crypto';
import { walkthroughRequestHashInput } from '@flatrimony/shared';
import { googleApi } from '@flatrimony/google-api';

/**
 * The request hash a walkthrough's integrity token must be issued for: SHA-256 (lower-case hex) of
 * `<storageKey>:<file SHA-256 hex>`. The storage key names the listing and this one upload, so a
 * token cannot be replayed for the same file on another listing or another upload (the Android
 * app computes the same value before asking Google for the token; T3.7).
 */
export function walkthroughRequestHash(storageKey: string, fileSha256Hex: string): string {
  return createHash('sha256')
    .update(walkthroughRequestHashInput(storageKey, fileSha256Hex))
    .digest('hex');
}

export type IntegrityVerdict =
  | 'meets_device_integrity'
  | 'meets_basic_integrity'
  /** The token was valid but the app or the device did not pass. */
  | 'failed';

export class IntegrityUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrityUnavailable';
  }
}

export interface IntegrityVerifier {
  readonly name: string;
  /**
   * The verdict of a token issued for `requestHash` (lower-case hex), or null when the token is not
   * a valid token for that request (forged, expired, another file, another app).
   */
  verify(token: string, requestHash: string): Promise<IntegrityVerdict | null>;
}

interface MockClaims {
  verdict: IntegrityVerdict;
  requestHash: string;
  /** Seconds since epoch. */
  issuedAt: number;
}

/**
 * Google asks servers to check a token's age but names no limit. The app asks for the token right
 * before the confirm (after the upload), so 10 minutes is ample; 60 s allows for clock differences.
 */
const MAX_AGE_S = 10 * 60;
const isFresh = (issuedAtMs: number, nowMs: number) => {
  const age = (nowMs - issuedAtMs) / 1000;
  return Number.isFinite(age) && age >= -60 && age <= MAX_AGE_S;
};

/** What we use of Google's `TokenPayloadExternal`; labels and objects it cannot judge are left out. */
interface GoogleTokenPayload {
  requestDetails?: { requestPackageName?: string; requestHash?: string; timestampMillis?: string };
  appIntegrity?: { appRecognitionVerdict?: string; packageName?: string };
  deviceIntegrity?: { deviceRecognitionVerdict?: string[] };
  testingDetails?: { isTestingResponse?: boolean };
}

export interface GoogleIntegrityOptions {
  /** Our Android package id: tokens of any other app are refused. */
  packageName: string;
  /** The service account key JSON; unset: the runtime's service account. */
  serviceAccountJson?: string | undefined;
  /**
   * Accept the fixed answers Play Console can give chosen testers. They say nothing about the
   * device, so production leaves this off.
   */
  allowTestResponses?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: (() => number) | undefined;
}

/**
 * Google's verifier: POST https://playintegrity.googleapis.com/v1/{package}:decodeIntegrityToken
 * (wire format: https://playintegrity.googleapis.com/$discovery/rest?version=v1; verdicts:
 * https://developer.android.com/google/play/integrity/verdicts). Google clears the verdicts of a
 * token that is decoded repeatedly, so a replayed token comes back as `failed`.
 */
export function googleIntegrityVerifier(opts: GoogleIntegrityOptions): IntegrityVerifier {
  const now = opts.now ?? Date.now;
  const google = googleApi({
    scope: 'https://www.googleapis.com/auth/playintegrity',
    serviceAccountJson: opts.serviceAccountJson,
    unavailable: (message) => new IntegrityUnavailable(message),
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
    now: opts.now,
  });
  const url = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(opts.packageName)}:decodeIntegrityToken`;
  return {
    name: 'google',
    async verify(token, requestHash) {
      const res = await google(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ integrityToken: token }),
      });
      // A token Google cannot decode is the caller's fault; auth, set-up and quota are not.
      if (res.status === 400) return null;
      if (!res.ok) throw new IntegrityUnavailable(`google answered ${res.status}`);
      const body = (await res.json().catch(() => null)) as {
        tokenPayloadExternal?: GoogleTokenPayload;
      } | null;
      const payload = body?.tokenPayloadExternal;
      const request = payload?.requestDetails;
      if (!payload || !request)
        throw new IntegrityUnavailable('google answered with an unexpected payload');

      if (request.requestPackageName !== opts.packageName) return null;
      if (request.requestHash !== requestHash) return null;
      if (!isFresh(Number(request.timestampMillis), now())) return null;
      if (payload.testingDetails?.isTestingResponse && !opts.allowTestResponses) return null;

      // The app first: a genuine phone running a changed or sideloaded copy proves nothing.
      const app = payload.appIntegrity;
      if (app?.appRecognitionVerdict !== 'PLAY_RECOGNIZED') return 'failed';
      if (app.packageName !== opts.packageName) return null;
      const labels = payload.deviceIntegrity?.deviceRecognitionVerdict;
      if (!Array.isArray(labels)) return 'failed';
      if (labels.includes('MEETS_DEVICE_INTEGRITY')) return 'meets_device_integrity';
      // Only sent when opted in to in Play Console.
      if (labels.includes('MEETS_BASIC_INTEGRITY')) return 'meets_basic_integrity';
      return 'failed';
    },
  };
}

export function mockIntegrityVerifier(now: () => number = Date.now): IntegrityVerifier {
  return {
    name: 'mock',
    async verify(token, requestHash) {
      if (!token.startsWith('mock.')) return null;
      let claims: Partial<MockClaims>;
      try {
        claims = JSON.parse(Buffer.from(token.slice(5), 'base64url').toString('utf8'));
      } catch {
        return null;
      }
      const verdicts: IntegrityVerdict[] = [
        'meets_device_integrity',
        'meets_basic_integrity',
        'failed',
      ];
      if (!claims.verdict || !verdicts.includes(claims.verdict)) return null;
      if (claims.requestHash !== requestHash) return null;
      if (!isFresh(Number(claims.issuedAt) * 1000, now())) return null;
      return claims.verdict;
    },
  };
}

/** A token the mock accepts (tests, local QA; the Android app makes real ones). */
export function mockIntegrityToken(
  requestHash: string,
  verdict: IntegrityVerdict = 'meets_device_integrity',
  issuedAt = Math.floor(Date.now() / 1000),
): string {
  const claims: MockClaims = { verdict, requestHash, issuedAt };
  return `mock.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
}

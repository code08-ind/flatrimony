/**
 * Google Play Developer API client for one-time in-app products (T16.8; docs/05 §8.19):
 *   GET  .../applications/{package}/purchases/products/{productId}/tokens/{token}
 *   POST .../applications/{package}/purchases/products/{productId}/tokens/{token}:acknowledge
 * https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.products/get
 * https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.products/acknowledge
 * Scope https://www.googleapis.com/auth/androidpublisher. Auth is a service account key JSON
 * (the OAuth 2.0 JWT bearer flow, https://developers.google.com/identity/protocols/oauth2/service-account)
 * or, without a key, the runtime's own service account from the metadata server (Cloud Run).
 * Neither the purchase token nor the member's ids are logged.
 */
import { importPKCS8, SignJWT } from 'jose';

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
// Cloud Run / GCE metadata server (Google Cloud docs: "Authenticate using the metadata server").
const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-account/default/token';

/** What we use of Google's `ProductPurchase`. States: purchaseState 0 purchased, 1 canceled, 2 pending. */
export interface PlayPurchase {
  productId: string;
  /**
   * Google's order id (GPA.xxxx-xxxx-xxxx-xxxxx): unique per purchase. Null while the payment is
   * pending (Purchase.getOrderId: Google gives one only once it is purchased).
   */
  orderId: string | null;
  purchaseState: 0 | 1 | 2;
  /** 0 not yet acknowledged, 1 acknowledged. */
  acknowledgementState: 0 | 1;
  quantity: number;
  obfuscatedAccountId: string | null;
  obfuscatedProfileId: string | null;
  /** Absent for a normal purchase; 0 test, 1 promo, 2 rewarded. */
  purchaseType: number | null;
}

export interface PlayBillingClient {
  readonly name: 'mock' | 'google';
  /** The purchase, or null when Google does not know the token (404/410/400 invalid token). */
  get(sku: string, token: string, signal?: AbortSignal): Promise<PlayPurchase | null>;
  acknowledge(sku: string, token: string, signal?: AbortSignal): Promise<void>;
}

/** Google could not be reached or answered with something unusable (never "the token is wrong"). */
export class PlayUnavailable extends Error {
  override name = 'PlayUnavailable';
}

export interface GooglePlayOptions {
  packageName: string;
  /** The service account key JSON; unset: the runtime's service account. */
  serviceAccountJson?: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

export function googlePlayClient(opts: GooglePlayOptions): PlayBillingClient {
  const doFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const timeout = (signal?: AbortSignal) => {
    const t = AbortSignal.timeout(opts.timeoutMs ?? 5_000);
    return signal ? AbortSignal.any([signal, t]) : t;
  };
  const key = opts.serviceAccountJson
    ? (JSON.parse(opts.serviceAccountJson) as { client_email: string; private_key: string })
    : null;
  let cached: { token: string; expiresAt: number } | null = null;

  const send = async (url: string, init: RequestInit, signal?: AbortSignal) => {
    try {
      return await doFetch(url, { ...init, signal: timeout(signal) });
    } catch (err) {
      throw new PlayUnavailable(`google unreachable: ${(err as Error).name}`);
    }
  };

  async function accessToken(signal?: AbortSignal): Promise<string> {
    if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
    let res: Response;
    if (key) {
      const iat = Math.floor(now() / 1000);
      const assertion = await new SignJWT({ scope: SCOPE })
        .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
        .setIssuer(key.client_email)
        .setAudience(TOKEN_URL)
        .setIssuedAt(iat)
        .setExpirationTime(iat + 3600)
        .sign(await importPKCS8(key.private_key, 'RS256'));
      res = await send(
        TOKEN_URL,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
          }).toString(),
        },
        signal,
      );
    } else {
      res = await send(
        `${METADATA_TOKEN_URL}?${new URLSearchParams({ scopes: SCOPE }).toString()}`,
        { headers: { 'Metadata-Flavor': 'Google' } },
        signal,
      );
    }
    if (!res.ok) throw new PlayUnavailable(`google auth answered ${res.status}`);
    const body = (await res.json().catch(() => null)) as {
      access_token?: unknown;
      expires_in?: unknown;
    } | null;
    if (typeof body?.access_token !== 'string')
      throw new PlayUnavailable('google auth answered without a token');
    const ttl = typeof body.expires_in === 'number' ? body.expires_in : 300;
    cached = { token: body.access_token, expiresAt: now() + ttl * 1000 };
    return body.access_token;
  }

  const url = (sku: string, token: string, suffix = '') =>
    `${API}/${encodeURIComponent(opts.packageName)}/purchases/products/${encodeURIComponent(sku)}/tokens/${encodeURIComponent(token)}${suffix}`;

  return {
    name: 'google',
    async get(sku, token, signal) {
      const res = await send(
        url(sku, token),
        { headers: { authorization: `Bearer ${await accessToken(signal)}` } },
        signal,
      );
      // An unknown or invalid token is "no such purchase"; auth and quota problems are Google's.
      if (res.status === 404 || res.status === 410 || res.status === 400) return null;
      if (res.status === 401) cached = null;
      if (!res.ok) throw new PlayUnavailable(`google answered ${res.status}`);
      const b = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const state = b?.purchaseState;
      const orderId = typeof b?.orderId === 'string' && b.orderId ? b.orderId : null;
      // Only a purchased one must have an order id: it is what stops a purchase paying twice.
      if (!b || (state !== 0 && state !== 1 && state !== 2) || (state === 0 && !orderId))
        throw new PlayUnavailable('google answered with an unexpected purchase');
      return {
        productId: typeof b.productId === 'string' ? b.productId : sku,
        orderId,
        purchaseState: state,
        acknowledgementState: b.acknowledgementState === 1 ? 1 : 0,
        quantity: typeof b.quantity === 'number' ? b.quantity : 1,
        obfuscatedAccountId:
          typeof b.obfuscatedExternalAccountId === 'string' ? b.obfuscatedExternalAccountId : null,
        obfuscatedProfileId:
          typeof b.obfuscatedExternalProfileId === 'string' ? b.obfuscatedExternalProfileId : null,
        purchaseType: typeof b.purchaseType === 'number' ? b.purchaseType : null,
      };
    },
    async acknowledge(sku, token, signal) {
      const res = await send(
        url(sku, token, ':acknowledge'),
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${await accessToken(signal)}`,
            'content-type': 'application/json',
          },
          body: '{}',
        },
        signal,
      );
      if (res.status === 401) cached = null;
      if (!res.ok) throw new PlayUnavailable(`google acknowledge answered ${res.status}`);
    },
  };
}

/**
 * For local development and tests (never in production; env refuses it). The "token" the app
 * makes up is `mock|sku|accountId|profileId|nonce`; a nonce starting `pending` is a payment still
 * waiting, `canceled` a canceled one. Acknowledging does nothing.
 */
export function mockPlayClient(): PlayBillingClient {
  return {
    name: 'mock',
    async get(_sku, token) {
      const [tag, sku, account, profile, nonce] = token.split('|');
      if (tag !== 'mock' || !sku || !account || !profile || !nonce) return null;
      return {
        productId: sku,
        orderId: nonce.startsWith('pending') ? null : `GPA.mock-${nonce}`,
        purchaseState: nonce.startsWith('pending') ? 2 : nonce.startsWith('canceled') ? 1 : 0,
        acknowledgementState: 0,
        quantity: 1,
        obfuscatedAccountId: account,
        obfuscatedProfileId: profile,
        purchaseType: 0,
      };
    },
    async acknowledge() {},
  };
}

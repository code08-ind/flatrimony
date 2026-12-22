/**
 * Google Play Developer API client for one-time in-app products (T16.8; docs/05 §8.19):
 *   GET  .../applications/{package}/purchases/products/{productId}/tokens/{token}
 *   POST .../applications/{package}/purchases/products/{productId}/tokens/{token}:acknowledge
 * https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.products/get
 * https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.products/acknowledge
 * Scope https://www.googleapis.com/auth/androidpublisher; signing in is @flatrimony/google-api.
 * Neither the purchase token nor the member's ids are logged.
 */
import { googleApi } from '@flatrimony/google-api';

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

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
  const google = googleApi({
    scope: SCOPE,
    serviceAccountJson: opts.serviceAccountJson,
    unavailable: (message) => new PlayUnavailable(message),
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
    now: opts.now,
  });

  const url = (sku: string, token: string, suffix = '') =>
    `${API}/${encodeURIComponent(opts.packageName)}/purchases/products/${encodeURIComponent(sku)}/tokens/${encodeURIComponent(token)}${suffix}`;

  return {
    name: 'google',
    async get(sku, token, signal) {
      const res = await google(url(sku, token), {}, signal);
      // An unknown or invalid token is "no such purchase"; auth and quota problems are Google's.
      if (res.status === 404 || res.status === 410 || res.status === 400) return null;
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
      const res = await google(
        url(sku, token, ':acknowledge'),
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
        signal,
      );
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

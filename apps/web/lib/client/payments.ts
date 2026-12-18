'use client';

/**
 * Move Pass and listing boosts on the website (v1.1; FR-PAY-01..04; docs/05 §8.19): the same calls
 * as the Android app (apps/mobile/src/payments/api.ts), through this site's /api/v1. The
 * entitlement starts only when the provider's webhook reaches the API; the page then reads
 * `/me/entitlements`. With the mock provider (until the Razorpay account exists) a test checkout
 * pays through `/dev/payments/pay`.
 */
import {
  Entitlements,
  LikesReceived,
  LikesReceivedCount,
  OrderCreated,
  ProductList,
  PurchaseList,
  type CreateOrderRequest,
  type LikeReceived,
} from '@flatrimony/shared';
import { api, NetworkError } from './api';

export type PayResult<T> = { ok: true; data: T } | { ok: false; code: string };

async function call<T>(
  path: string,
  init: Parameters<typeof api>[1],
  parse: (b: unknown) => T | undefined,
): Promise<PayResult<T>> {
  try {
    const res = await api(path, init);
    if (res.status >= 200 && res.status < 300) {
      const data = parse(res.body);
      if (data !== undefined) return { ok: true, data };
    }
    const code = (res.body as { code?: unknown } | null)?.code;
    return { ok: false, code: typeof code === 'string' ? code : 'unknown' };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, code: 'network' };
    throw err;
  }
}

const parsed =
  <T>(schema: { safeParse: (b: unknown) => { success: boolean; data?: T } }) =>
  (b: unknown) => {
    const p = schema.safeParse(b);
    return p.success ? p.data : undefined;
  };

export const fetchProducts = (locale: 'en' | 'hi') =>
  call('/products', { locale }, (b) => ProductList.safeParse(b).data?.data);
export const fetchEntitlements = () => call('/me/entitlements', {}, parsed(Entitlements));
export const fetchPurchases = () =>
  call('/payments/purchases', {}, (b) => PurchaseList.safeParse(b).data?.data);
/** One order per click: a retry with the same key gets the same order. */
export const createOrder = (body: CreateOrderRequest, key = crypto.randomUUID()) =>
  call('/payments/orders', { method: 'POST', body, idempotencyKey: key }, parsed(OrderCreated));
/** The mock provider's test checkout (local development only). */
export const mockPay = (orderId: string, outcome: 'paid' | 'failed') =>
  call('/dev/payments/pay', { method: 'POST', body: { orderId, outcome } }, () => true as const);

/** Who liked the member and is not answered yet (Move Pass), newest first; null on failure. */
export async function fetchLikesReceived(locale: 'en' | 'hi'): Promise<LikeReceived[] | null> {
  const res = await call('/likes/received', { locale }, (b) => LikesReceived.safeParse(b).data);
  return res.ok ? res.data.data : null;
}

/** How many people liked the member and are not answered yet; null on failure. */
export async function fetchLikesCount(): Promise<number | null> {
  const res = await call('/likes/received/count', {}, (b) => LikesReceivedCount.safeParse(b).data);
  return res.ok ? res.data.count : null;
}

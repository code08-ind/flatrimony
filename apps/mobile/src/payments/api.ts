/**
 * Payments (v1.1; FR-PAY-01..04; docs/05 §8.19). The entitlement starts only when the provider's
 * webhook reaches the API; the app then reads `/me/entitlements`. With the mock provider (local
 * development) a test checkout pays through `/dev/payments/pay`.
 */
import { randomUUID } from 'expo-crypto';
import {
  Entitlements,
  OrderCreated,
  PlayOrderCreated,
  PlayVerifyResult,
  ProductList,
  PurchaseList,
  type CreateOrderRequest,
} from '@flatrimony/shared';
import { api, NetworkError } from '../api';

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
/** One order per tap: a retry with the same key gets the same order. */
export const createOrder = (body: CreateOrderRequest, key = randomUUID()) =>
  call('/payments/orders', { method: 'POST', body, idempotencyKey: key }, parsed(OrderCreated));
/** The mock provider's test checkout (local development only). */
export const mockPay = (orderId: string, outcome: 'paid' | 'failed') =>
  call('/dev/payments/pay', { method: 'POST', body: { orderId, outcome } }, () => true as const);

/** Android: our pending order for a Play purchase (T16.8). One order per tap, like `createOrder`. */
export const createPlayOrder = (body: CreateOrderRequest, key = randomUUID()) =>
  call(
    '/payments/play/orders',
    { method: 'POST', body, idempotencyKey: key },
    parsed(PlayOrderCreated),
  );
/** Android: the API checks the purchase token with Google and only then starts the entitlement. */
export const verifyPlayPurchase = (orderId: string, purchaseToken: string) =>
  call(
    '/payments/play/verify',
    { method: 'POST', body: { orderId, purchaseToken } },
    parsed(PlayVerifyResult),
  );

/**
 * Google Play Billing for Move Pass and listing boosts (T16.8; docs/05 §8.19). The API makes our
 * order (it names the Play product id and the opaque ids for Play); Play's own checkout takes the
 * payment and shows its own localised price; the purchase token goes back to the API, which checks
 * it with Google and only then starts the entitlement; then the purchase is consumed so it can be
 * bought again. The app never links to the website's checkout.
 *
 * With the API's mock provider (local development, CI) there is no Google: the app makes up the
 * token the mock accepts (`mock|sku|account|profile|nonce`).
 */
import { randomUUID } from 'expo-crypto';
import type * as ExpoIap from 'expo-iap';
import type { PlayOrderCreated } from '@flatrimony/shared';
import { verifyPlayPurchase, type PayResult } from './api';

export type PlayOutcome = 'paid' | 'pending' | 'cancelled' | 'failed';

type Iap = typeof ExpoIap;
export interface PlayDeps {
  /** The billing library; loaded on first use so non-Android builds never touch it. */
  iap?: () => Promise<Iap>;
  verify?: (orderId: string, token: string) => Promise<PayResult<{ status: 'paid' | 'pending' }>>;
}
const loadIap = () => import('expo-iap');

type PlayPurchaseLike = {
  productId: string;
  purchaseToken?: string | null;
  obfuscatedProfileIdAndroid?: string | null;
};
const asPlay = (p: unknown) => p as PlayPurchaseLike;

/**
 * Play's connection is shared by the whole app: a recovery ending it in the middle of a purchase
 * would lose the purchase's answer, so the two take turns.
 */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

/** Buys the order's Play product. Resolves once the outcome is known; never throws. */
export const buyOnPlay = (order: PlayOrderCreated, deps: PlayDeps = {}): Promise<PlayOutcome> =>
  inTurn(() => buy(order, deps));

async function buy(order: PlayOrderCreated, deps: PlayDeps): Promise<PlayOutcome> {
  const verify = deps.verify ?? verifyPlayPurchase;
  if (order.provider === 'mock') {
    const token = [
      'mock',
      order.sku,
      order.obfuscatedAccountId,
      order.obfuscatedProfileId,
      randomUUID(),
    ].join('|');
    const res = await verify(order.orderId, token);
    return res.ok ? res.data.status : 'failed';
  }

  let iap: Iap;
  try {
    iap = await (deps.iap ?? loadIap)();
    await iap.initConnection();
  } catch {
    return 'failed';
  }
  const subs: { remove: () => void }[] = [];
  try {
    const found = await iap.fetchProducts({ skus: [order.sku], type: 'in-app' });
    if (!found?.length) return 'failed';
    const outcome = new Promise<{ purchase: unknown } | 'cancelled' | 'failed'>((resolve) => {
      subs.push(
        iap.purchaseUpdatedListener((purchase) => {
          if (purchase.productId === order.sku) resolve({ purchase });
        }),
        iap.purchaseErrorListener((err) => {
          resolve(err.code === iap.ErrorCode.UserCancelled ? 'cancelled' : 'failed');
        }),
      );
    });
    await iap.requestPurchase({
      type: 'in-app',
      request: {
        google: {
          skus: [order.sku],
          obfuscatedAccountId: order.obfuscatedAccountId,
          obfuscatedProfileId: order.obfuscatedProfileId,
        },
      },
    });
    const got = await outcome;
    if (typeof got === 'string') return got;
    const token = asPlay(got.purchase).purchaseToken;
    if (!token) return 'failed';
    const res = await verify(order.orderId, token);
    if (!res.ok) return 'failed';
    if (res.data.status === 'paid')
      await iap.finishTransaction({ purchase: got.purchase as never, isConsumable: true });
    return res.data.status;
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    return code === iap.ErrorCode.UserCancelled ? 'cancelled' : 'failed';
  } finally {
    for (const s of subs) s.remove();
    await iap.endConnection().catch(() => undefined);
  }
}

/**
 * Purchases Play still holds unconsumed (a payment that cleared later, the app closed after paying,
 * or the network dropped):
 * each carries our purchase id as its profile id, so the API can finish them. Returns how many
 * started an entitlement now. Never throws.
 */
export const recoverPlayPurchases = (deps: PlayDeps = {}): Promise<number> =>
  inTurn(() => recover(deps));

async function recover(deps: PlayDeps): Promise<number> {
  const verify = deps.verify ?? verifyPlayPurchase;
  let iap: Iap;
  try {
    iap = await (deps.iap ?? loadIap)();
    await iap.initConnection();
  } catch {
    return 0;
  }
  let granted = 0;
  try {
    for (const purchase of await iap.getAvailablePurchases()) {
      const { purchaseToken, obfuscatedProfileIdAndroid } = asPlay(purchase);
      if (!purchaseToken || !obfuscatedProfileIdAndroid) continue;
      const res = await verify(obfuscatedProfileIdAndroid, purchaseToken);
      if (res.ok && res.data.status === 'paid') {
        await iap.finishTransaction({ purchase, isConsumable: true });
        granted += 1;
      }
    }
  } catch {
    // Play or the network failed; the next visit tries again.
  } finally {
    await iap.endConnection().catch(() => undefined);
  }
  return granted;
}

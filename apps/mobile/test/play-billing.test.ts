import { describe, expect, it, vi } from 'vitest';
import type { PlayOrderCreated } from '@flatrimony/shared';

vi.mock('expo-crypto', () => ({ randomUUID: () => 'nonce-1' }));
vi.mock('../src/payments/api', () => ({ verifyPlayPurchase: vi.fn() }));

const { buyOnPlay, recoverPlayPurchases } = await import('../src/payments/play');

const order = (provider: 'mock' | 'google'): PlayOrderCreated => ({
  purchaseId: '11111111-1111-4111-8111-111111111111',
  orderId: 'play_abc',
  provider,
  sku: 'move_pass_30d',
  obfuscatedAccountId: 'acct',
  obfuscatedProfileId: '11111111-1111-4111-8111-111111111111',
});

type Listener<T> = (e: T) => void;
/** A stand-in for expo-iap: the test decides what Play does after `requestPurchase`. */
function fakeIap(opts: {
  products?: unknown[];
  onRequest?: (emit: { purchase: Listener<unknown>; error: Listener<unknown> }) => void;
  requestThrows?: unknown;
  available?: unknown[];
  initThrows?: boolean;
}) {
  let updated: Listener<unknown> = () => undefined;
  let errored: Listener<unknown> = () => undefined;
  const removed: string[] = [];
  const iap = {
    ErrorCode: { UserCancelled: 'user-cancelled' },
    initConnection: vi.fn(async () => {
      if (opts.initThrows) throw new Error('no play');
      return true;
    }),
    endConnection: vi.fn(async () => true),
    fetchProducts: vi.fn(async () => opts.products ?? [{ id: 'move_pass_30d' }]),
    purchaseUpdatedListener: vi.fn((l: Listener<unknown>) => {
      updated = l;
      return { remove: () => removed.push('updated') };
    }),
    purchaseErrorListener: vi.fn((l: Listener<unknown>) => {
      errored = l;
      return { remove: () => removed.push('error') };
    }),
    requestPurchase: vi.fn(async () => {
      if (opts.requestThrows) throw opts.requestThrows;
      opts.onRequest?.({ purchase: updated, error: errored });
    }),
    finishTransaction: vi.fn(async () => undefined),
    getAvailablePurchases: vi.fn(async () => opts.available ?? []),
  };
  return {
    iap,
    removed,
    deps: (verify: unknown) => ({ iap: async () => iap as never, verify: verify as never }),
  };
}
const bought = { productId: 'move_pass_30d', purchaseToken: 'tok' };

describe('buyOnPlay', () => {
  it('mock provider: posts the token the API mock accepts, no Google', async () => {
    const verify = vi.fn(async () => ({ ok: true as const, data: { status: 'paid' as const } }));
    expect(await buyOnPlay(order('mock'), { verify })).toBe('paid');
    expect(verify).toHaveBeenCalledWith(
      'play_abc',
      'mock|move_pass_30d|acct|11111111-1111-4111-8111-111111111111|nonce-1',
    );
    expect(await buyOnPlay(order('mock'), { verify: async () => ({ ok: false, code: 'x' }) })).toBe(
      'failed',
    );
  });

  it('buys with our ids, verifies on the API, then consumes the purchase', async () => {
    const f = fakeIap({ onRequest: (e) => e.purchase(bought) });
    const verify = vi.fn(async () => ({ ok: true as const, data: { status: 'paid' as const } }));
    expect(await buyOnPlay(order('google'), f.deps(verify))).toBe('paid');
    expect(f.iap.requestPurchase).toHaveBeenCalledWith({
      type: 'in-app',
      request: {
        google: {
          skus: ['move_pass_30d'],
          obfuscatedAccountId: 'acct',
          obfuscatedProfileId: '11111111-1111-4111-8111-111111111111',
        },
      },
    });
    expect(verify).toHaveBeenCalledWith('play_abc', 'tok');
    expect(f.iap.finishTransaction).toHaveBeenCalledWith({ purchase: bought, isConsumable: true });
    expect(f.removed.sort()).toEqual(['error', 'updated']);
    expect(f.iap.endConnection).toHaveBeenCalled();
  });

  it('a pending payment is not consumed', async () => {
    const f = fakeIap({ onRequest: (e) => e.purchase(bought) });
    const verify = async () => ({ ok: true as const, data: { status: 'pending' as const } });
    expect(await buyOnPlay(order('google'), f.deps(verify))).toBe('pending');
    expect(f.iap.finishTransaction).not.toHaveBeenCalled();
  });

  it('a rejected token is not consumed and fails', async () => {
    const f = fakeIap({ onRequest: (e) => e.purchase(bought) });
    const verify = async () => ({ ok: false as const, code: 'payment.purchase_invalid' });
    expect(await buyOnPlay(order('google'), f.deps(verify))).toBe('failed');
    expect(f.iap.finishTransaction).not.toHaveBeenCalled();
  });

  it('cancelling is not an error; other store errors fail', async () => {
    const verify = vi.fn();
    const cancelled = fakeIap({ onRequest: (e) => e.error({ code: 'user-cancelled' }) });
    expect(await buyOnPlay(order('google'), cancelled.deps(verify))).toBe('cancelled');
    const failed = fakeIap({ onRequest: (e) => e.error({ code: 'network-error' }) });
    expect(await buyOnPlay(order('google'), failed.deps(verify))).toBe('failed');
    const thrown = fakeIap({ requestThrows: { code: 'user-cancelled' } });
    expect(await buyOnPlay(order('google'), thrown.deps(verify))).toBe('cancelled');
    const broke = fakeIap({ requestThrows: new Error('x') });
    expect(await buyOnPlay(order('google'), broke.deps(verify))).toBe('failed');
    expect(verify).not.toHaveBeenCalled();
  });

  it('fails when Play is unavailable, the product is unknown or the purchase has no token', async () => {
    const verify = vi.fn();
    expect(await buyOnPlay(order('google'), fakeIap({ initThrows: true }).deps(verify))).toBe(
      'failed',
    );
    expect(await buyOnPlay(order('google'), fakeIap({ products: [] }).deps(verify))).toBe('failed');
    const noToken = fakeIap({ onRequest: (e) => e.purchase({ productId: 'move_pass_30d' }) });
    expect(await buyOnPlay(order('google'), noToken.deps(verify))).toBe('failed');
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('recoverPlayPurchases', () => {
  const held = {
    productId: 'move_pass_30d',
    purchaseToken: 'tok',
    obfuscatedProfileIdAndroid: 'pid',
  };

  it('finishes held purchases through the API using the profile id as the order', async () => {
    const f = fakeIap({
      available: [held, { productId: 'x', purchaseToken: 't' }, { productId: 'y' }],
    });
    const verify = vi.fn(async () => ({ ok: true as const, data: { status: 'paid' as const } }));
    expect(await recoverPlayPurchases(f.deps(verify))).toBe(1);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith('pid', 'tok');
    expect(f.iap.finishTransaction).toHaveBeenCalledWith({ purchase: held, isConsumable: true });
  });

  it('waits for a purchase in progress: they share one Play connection', async () => {
    let answer: () => void = () => undefined;
    const buying = fakeIap({ onRequest: (e) => (answer = () => e.purchase(bought)) });
    const paid = async () => ({ ok: true as const, data: { status: 'paid' as const } });
    const purchase = buyOnPlay(order('google'), buying.deps(paid));
    const other = fakeIap({ available: [held] });
    const recovery = recoverPlayPurchases(other.deps(paid));
    await vi.waitFor(() => expect(buying.iap.requestPurchase).toHaveBeenCalled());
    expect(other.iap.initConnection).not.toHaveBeenCalled();
    answer();
    expect(await purchase).toBe('paid');
    expect(await recovery).toBe(1);
  });

  it('leaves pending and rejected ones, and never throws', async () => {
    const f = fakeIap({ available: [held] });
    const pending = async () => ({ ok: true as const, data: { status: 'pending' as const } });
    expect(await recoverPlayPurchases(f.deps(pending))).toBe(0);
    expect(f.iap.finishTransaction).not.toHaveBeenCalled();
    expect(await recoverPlayPurchases(fakeIap({ initThrows: true }).deps(pending))).toBe(0);
    const boom = fakeIap({ available: [held] });
    boom.iap.getAvailablePurchases.mockRejectedValue(new Error('x'));
    expect(await recoverPlayPurchases(boom.deps(pending))).toBe(0);
  });
});

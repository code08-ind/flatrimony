import { describe, expect, it } from 'vitest';
import { AdminProductUpdate, CreateOrderRequest } from './index.js';

const id = '00000000-0000-4000-8000-000000000001';

describe('payments (FR-PAY)', () => {
  it('a boost names its listing; Move Pass does not', () => {
    expect(CreateOrderRequest.safeParse({ product: 'move_pass_30d' }).success).toBe(true);
    expect(
      CreateOrderRequest.safeParse({ product: 'listing_boost_7d', listingId: id }).success,
    ).toBe(true);
    expect(CreateOrderRequest.safeParse({ product: 'listing_boost_7d' }).success).toBe(false);
    expect(CreateOrderRequest.safeParse({ product: 'move_pass_30d', listingId: id }).success).toBe(
      false,
    );
  });

  it('a price is whole paise of at least ₹1, with a reason', () => {
    expect(
      AdminProductUpdate.safeParse({ pricePaise: 9900, isActive: true, reason: 'Launch' }).success,
    ).toBe(true);
    expect(
      AdminProductUpdate.safeParse({ pricePaise: 50, isActive: true, reason: 'Launch' }).success,
    ).toBe(false);
    expect(
      AdminProductUpdate.safeParse({ pricePaise: 9900, isActive: true, reason: ' ' }).success,
    ).toBe(false);
  });
});

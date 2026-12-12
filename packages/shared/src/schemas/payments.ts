/**
 * Payments (v1.1; docs/05 §8.19; FR-PAY-01..04): Move Pass and listing boosts. Entitlements come
 * only from a server-verified payment webhook, never from the app. Prices are the founder's
 * (remote-configurable in admin); nothing is priced until an admin sets it.
 */
import { z } from 'zod';
import { ProductCode } from '../enums.js';
import { IsoDateTime, Uuid } from '../primitives.js';
import { Product } from './system.js';

/** `GET /products`: the same products as `GET /reference` (priced and active ones only). */
export const ProductList = z.object({ data: z.array(Product) }).strict();

/** `POST /payments/orders` (`Idempotency-Key` required). A boost names the caller's live listing. */
export const CreateOrderRequest = z
  .object({ product: ProductCode, listingId: Uuid.optional() })
  .strict()
  .refine((o) => (o.product === 'listing_boost_7d') === (o.listingId !== undefined), {
    message: 'A boost names its listing; Move Pass does not',
    path: ['listingId'],
  });
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;

export const OrderCreated = z
  .object({
    purchaseId: Uuid,
    /** Razorpay's order id (or the mock's), for Checkout. */
    providerOrderId: z.string(),
    provider: z.enum(['razorpay', 'mock']),
    amountPaise: z.number().int().positive(),
    currency: z.literal('INR'),
    /** Razorpay's public key id for Checkout (the mock's is "mock"). */
    keyId: z.string(),
  })
  .strict();
export type OrderCreated = z.infer<typeof OrderCreated>;

export const PurchaseStatus = z.enum(['created', 'paid', 'failed', 'refunded']);

export const Purchase = z
  .object({
    id: Uuid,
    product: ProductCode,
    listingId: Uuid.nullable(),
    amountPaise: z.number().int(),
    currency: z.literal('INR'),
    status: PurchaseStatus,
    validFrom: IsoDateTime.nullable(),
    validUntil: IsoDateTime.nullable(),
    refundedAt: IsoDateTime.nullable(),
    createdAt: IsoDateTime,
  })
  .strict();
export type Purchase = z.infer<typeof Purchase>;
export const PurchaseList = z.object({ data: z.array(Purchase) }).strict();

export const Entitlements = z
  .object({
    movePass: z.object({ active: z.boolean(), validUntil: IsoDateTime.optional() }).strict(),
    boosts: z.array(z.object({ listingId: Uuid, validUntil: IsoDateTime }).strict()),
  })
  .strict();
export type Entitlements = z.infer<typeof Entitlements>;

/** Admin (FR-PAY-01, 04): a product's price and availability; a refund with a reason. */
export const AdminProduct = z
  .object({
    code: ProductCode,
    nameEn: z.string(),
    nameHi: z.string(),
    pricePaise: z.number().int().positive().nullable(),
    durationDays: z.number().int().positive(),
    isActive: z.boolean(),
  })
  .strict();
export const AdminProductList = z.object({ data: z.array(AdminProduct) }).strict();
export const AdminProductUpdate = z
  .object({
    pricePaise: z.number().int().min(100).max(10_000_000),
    isActive: z.boolean(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export const AdminRefundRequest = z.object({ reason: z.string().trim().min(3).max(500) }).strict();

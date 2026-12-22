/**
 * Google Play Billing for the Android app (T16.8; docs/05 §8.19). The app asks for an order, buys
 * the Play product with Play's own checkout, and posts the purchase token back; only the API's
 * check of that token with Google starts an entitlement.
 */
import { z } from 'zod';
import { Uuid } from '../primitives.js';

/** `POST /payments/play/orders` takes `CreateOrderRequest` (and an `Idempotency-Key`). */
export const PlayOrderCreated = z
  .object({
    purchaseId: Uuid,
    /** Our order id; the app sends it back with the purchase token. */
    orderId: z.string(),
    /** `mock` in local development and CI (no Google), `google` otherwise. */
    provider: z.enum(['mock', 'google']),
    /** The Play product id to buy (from API config, not hard-coded in the app). */
    sku: z.string().min(1).max(100),
    /** Opaque, no personal data: passed to Play as `obfuscatedAccountId`. */
    obfuscatedAccountId: z.string().min(1).max(64),
    /** Passed to Play as `obfuscatedProfileId`: ties the Play purchase to this order. */
    obfuscatedProfileId: z.string().min(1).max(64),
  })
  .strict();
export type PlayOrderCreated = z.infer<typeof PlayOrderCreated>;

/** `POST /payments/play/verify`. */
export const PlayVerifyRequest = z
  .object({ orderId: z.string().min(1).max(100), purchaseToken: z.string().min(1).max(4096) })
  .strict();
export type PlayVerifyRequest = z.infer<typeof PlayVerifyRequest>;

/** `paid`: the entitlement is on, consume the purchase. `pending`: Play is still waiting for the payment. */
export const PlayVerifyResult = z
  .object({ status: z.enum(['paid', 'pending']), purchaseId: Uuid })
  .strict();
export type PlayVerifyResult = z.infer<typeof PlayVerifyResult>;

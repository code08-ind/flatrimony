/**
 * Google Play Billing for the Android app (T16.8; docs/05 §8.19):
 *   POST /v1/payments/play/orders  { product, listingId? } + Idempotency-Key → our pending order,
 *                                  the Play product id to buy and the ids to hand to Play
 *   POST /v1/payments/play/verify  { orderId, purchaseToken } → checks the token with Google and,
 *                                  only then, starts the entitlement (through the same purchase
 *                                  code as a Razorpay payment); then acknowledges the purchase
 *
 * What is checked: Google knows the token; it is for our product's Play id; it is purchased (a
 * pending payment answers `pending` and waits); the obfuscated account id is this member's and
 * the obfuscated profile id is this order's; not a rewarded purchase; one unit; and Google's order
 * id has not paid another purchase (replay). A boost's listing comes from our own pending order,
 * never from the app. A retry of a paid order returns `paid` again.
 * Voided purchases (refunds made in Play Console) are not synced yet (docs/launch).
 * Logs carry ids and outcomes, never purchase tokens.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CreateOrderRequest,
  PlayOrderCreated,
  PlayVerifyRequest,
  PlayVerifyResult,
} from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import type { PlayBillingClient } from './play-client.js';
import type { PaymentsRepository, ProductCode } from './repository.js';

export interface PlayRoutesOptions {
  repo: PaymentsRepository;
  client: PlayBillingClient;
  /** Play Console product id for each of our products. */
  skus: Record<ProductCode, string>;
}

/** Opaque and stable per member; no personal data (Play allows up to 64 characters). */
export const obfuscatedAccountId = (userId: string): string =>
  createHash('sha256').update(`flatrimony:play:${userId}`).digest('hex');

const invalid = () =>
  new ApiError('payment.purchase_invalid', { title: 'This purchase could not be confirmed' });

export const playBillingRoutes: FastifyPluginAsyncZod<PlayRoutesOptions> = async (app, opts) => {
  const { repo, client, skus } = opts;

  app.post(
    '/payments/play/orders',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'payment_orders', limit: 20, windowMs: 60 * 60_000 } },
      schema: {
        body: CreateOrderRequest,
        response: { 200: PlayOrderCreated, 201: PlayOrderCreated },
      },
    },
    async (req, reply) => {
      const userId = req.user!.id;
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || !z.uuid().safeParse(key).success)
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            {
              path: 'headers.idempotency-key',
              code: 'required',
              message: 'Send a UUID Idempotency-Key',
            },
          ],
        });
      const shown = (p: { id: string; product: ProductCode; providerOrderId: string }) => ({
        purchaseId: p.id,
        orderId: p.providerOrderId,
        provider: client.name,
        sku: skus[p.product],
        obfuscatedAccountId: obfuscatedAccountId(userId),
        obfuscatedProfileId: p.id,
      });
      const again = await repo.byIdempotencyKey(userId, key);
      if (again && again.provider === 'play_billing') return shown(again);
      if (again)
        throw new ApiError('idempotency.key_reused', {
          title: 'That key was used for another order',
        });
      const { product } = req.body;
      const listingId = req.body.listingId ?? null;
      const ready = await repo.prepare(userId, product, listingId);
      if (ready.status === 'not_available')
        throw new ApiError('payment.not_available', { title: 'This is not on sale yet' });
      if (ready.status === 'listing')
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            {
              path: 'body.listingId',
              code: 'not_live',
              message: 'Boost one of your own live listings',
            },
          ],
        });
      const purchase = await repo.createPurchase({
        userId,
        product,
        listingId,
        amountPaise: ready.amountPaise,
        provider: 'play_billing',
        providerOrderId: `play_${randomBytes(12).toString('base64url')}`,
        idempotencyKey: key,
      });
      req.log.info({ purchaseId: purchase.id, product }, 'play order created');
      reply.code(201);
      return shown(purchase);
    },
  );

  app.post(
    '/payments/play/verify',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'payment_verify', limit: 60, windowMs: 60 * 60_000 } },
      schema: { body: PlayVerifyRequest, response: { 200: PlayVerifyResult } },
    },
    async (req, reply) => {
      const userId = req.user!.id;
      // A caller that hangs up stops the calls to Google.
      const abort = new AbortController();
      req.raw.once('close', () => {
        if (!reply.sent) abort.abort();
      });
      const { orderId, purchaseToken } = req.body;
      const order = await repo.playOrder(userId, orderId);
      if (!order) throw new ApiError('not_found', { title: 'No such order' });
      if (order.status === 'failed' || order.status === 'refunded') throw invalid();
      const sku = skus[order.product];

      let purchase;
      try {
        purchase = await client.get(sku, purchaseToken, abort.signal);
      } catch (err) {
        req.log.error({ err: (err as Error).name }, 'play verify unavailable');
        throw new ApiError('payment.provider_error', {
          title: 'Payments are not reachable right now',
        });
      }
      if (
        !purchase ||
        purchase.productId !== sku ||
        purchase.purchaseState === 1 ||
        purchase.obfuscatedAccountId !== obfuscatedAccountId(userId) ||
        purchase.obfuscatedProfileId !== order.id ||
        purchase.purchaseType === 2 ||
        purchase.quantity !== 1
      ) {
        req.log.warn({ purchaseId: order.id }, 'play purchase rejected');
        throw invalid();
      }
      if (purchase.purchaseState === 2) return { status: 'pending' as const, purchaseId: order.id };
      const paymentId = purchase.orderId;
      if (!paymentId) throw invalid(); // a purchased one always has it (play-client.ts)

      if (order.status === 'paid') {
        // A retry: it must be the very purchase that paid.
        if (order.providerPaymentId !== paymentId) throw invalid();
      } else {
        if (await repo.paymentIdTaken(paymentId, order.id)) {
          req.log.warn({ purchaseId: order.id }, 'play purchase replayed');
          throw invalid();
        }
        let outcome: string;
        try {
          outcome = await repo.applyPayment({
            orderId: order.providerOrderId,
            paymentId,
            amountPaise: order.amountPaise,
            captured: true,
          });
        } catch (err) {
          // The unique provider payment id: another purchase won a race for the same Google order.
          if ((err as { code?: string }).code === '23505') throw invalid();
          throw err;
        }
        if (outcome !== 'paid') {
          // Lost a race with a retry of the same order: fine if it is paid by this purchase.
          const now = await repo.playOrder(userId, order.providerOrderId);
          if (now?.status !== 'paid' || now.providerPaymentId !== paymentId) throw invalid();
        }
        const eventId = `play:${paymentId}`;
        if (
          await repo.recordEvent('play_billing', eventId, 'purchase.verified', {
            productId: purchase.productId,
            orderId: paymentId,
            purchaseType: purchase.purchaseType,
          })
        )
          await repo.markProcessed(eventId);
        req.log.info({ purchaseId: order.id, product: order.product }, 'play purchase verified');
      }

      // Acknowledge within 3 days or Google refunds it. A failure here does not undo the grant:
      // the app consumes the purchase too, and a retry acknowledges again.
      if (purchase.acknowledgementState === 0) {
        try {
          await client.acknowledge(sku, purchaseToken, abort.signal);
        } catch (err) {
          req.log.error({ err: (err as Error).name }, 'play acknowledge failed');
        }
      }
      return { status: 'paid' as const, purchaseId: order.id };
    },
  );
};

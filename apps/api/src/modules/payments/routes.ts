/**
 * Payments (v1.1; FR-PAY-01..04; docs/05 §8.19):
 *   GET  /v1/products              priced, active products (localised)
 *   POST /v1/payments/orders       { product, listingId? } + Idempotency-Key → an order for Checkout
 *   GET  /v1/payments/purchases    the caller's purchase history
 *   GET  /v1/me/entitlements       Move Pass and boosts still running
 *   POST /v1/webhooks/razorpay     the provider's signed webhook: the only way an entitlement starts
 *
 * Mock provider only (PAYMENTS_PROVIDER=mock, refused in production): `POST /v1/dev/payments/pay`
 * plays Razorpay Checkout for the caller's own waiting order and delivers a signed webhook.
 * Logs carry ids, products and outcomes, never amounts or payment details.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CreateOrderRequest,
  Entitlements,
  OrderCreated,
  ProductList,
  PurchaseList,
} from '@flatrimony/shared';
import { localeOf } from '../../lib/locale.js';
import { ApiError } from '../../plugins/errors.js';
import { paymentEvent, signRazorpay, verifyRazorpay, type PaymentProvider } from './provider.js';
import type { PaymentsRepository, PurchaseRow } from './repository.js';

export interface PaymentsRoutesOptions {
  repo: PaymentsRepository;
  /** Null while nothing is sold here (PAYMENTS_PROVIDER=none): no orders, no webhook. */
  provider: PaymentProvider | null;
  /** Whether anything can be bought at all, here or on Google Play. */
  onSale: boolean;
  webhookSecret: string;
  /** Serve the mock checkout (local development, mock provider). */
  mockCheckout?: boolean;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const shown = (p: PurchaseRow) => ({
  id: p.id,
  product: p.product,
  listingId: p.listingId,
  amountPaise: p.amountPaise,
  currency: 'INR' as const,
  status: p.status,
  validFrom: iso(p.validFrom),
  validUntil: iso(p.validUntil),
  refundedAt: iso(p.refundedAt),
  createdAt: p.createdAt.toISOString(),
});

const WebhookBody = z
  .object({
    event: z.string(),
    payload: z
      .object({
        payment: z
          .object({
            entity: z
              .object({
                id: z.string(),
                order_id: z.string().nullish(),
                amount: z.number().int(),
                currency: z.string(),
                status: z.string().nullish(),
              })
              .loose(),
          })
          .loose()
          .optional(),
        refund: z
          .object({
            entity: z
              .object({
                id: z.string(),
                payment_id: z.string(),
                amount: z.number().int(),
                status: z.string().nullish(),
              })
              .loose(),
          })
          .loose()
          .optional(),
      })
      .loose(),
  })
  .loose();

/**
 * What is saved of a webhook: references, amounts and statuses. Razorpay also sends the payer's
 * email, phone and part of their card number or UPI ID; the Privacy Policy says we do not keep
 * them, so a field is saved only when it is named here.
 */
export function savedEvent(body: z.infer<typeof WebhookBody>) {
  const payment = body.payload.payment?.entity;
  const refund = body.payload.refund?.entity;
  return {
    event: body.event,
    ...(payment && {
      payment: {
        id: payment.id,
        orderId: payment.order_id ?? null,
        amount: payment.amount,
        currency: payment.currency,
        status: payment.status ?? null,
      },
    }),
    ...(refund && {
      refund: {
        id: refund.id,
        paymentId: refund.payment_id,
        amount: refund.amount,
        status: refund.status ?? null,
      },
    }),
  };
}

export const paymentsRoutes: FastifyPluginAsyncZod<PaymentsRoutesOptions> = async (app, opts) => {
  const { repo, provider } = opts;

  app.get(
    '/products',
    { onRequest: app.requireUser, schema: { response: { 200: ProductList } } },
    async (req) => ({
      data: opts.onSale ? await repo.products(localeOf(req.headers['accept-language'])) : [],
    }),
  );

  app.get(
    '/me/entitlements',
    { onRequest: app.requireUser, schema: { response: { 200: Entitlements } } },
    async (req) => {
      const e = await repo.entitlements(req.user!.id);
      return {
        movePass: e.movePassUntil
          ? { active: true, validUntil: e.movePassUntil.toISOString() }
          : { active: false },
        boosts: e.boosts.map((b) => ({
          listingId: b.listingId,
          validUntil: b.validUntil.toISOString(),
        })),
      };
    },
  );

  app.get(
    '/payments/purchases',
    { onRequest: app.requireUser, schema: { response: { 200: PurchaseList } } },
    async (req) => ({ data: (await repo.purchases(req.user!.id)).map(shown) }),
  );

  app.post(
    '/payments/orders',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'payment_orders', limit: 20, windowMs: 60 * 60_000 } },
      schema: { body: CreateOrderRequest, response: { 200: OrderCreated, 201: OrderCreated } },
    },
    async (req, reply) => {
      if (!provider)
        throw new ApiError('payment.not_available', { title: 'This is not on sale yet' });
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
      const order = (p: PurchaseRow) => ({
        purchaseId: p.id,
        providerOrderId: p.providerOrderId,
        provider: provider.name,
        amountPaise: p.amountPaise,
        currency: 'INR' as const,
        keyId: provider.keyId,
      });
      // A retry with the same key gets the same order.
      const again = await repo.byIdempotencyKey(userId, key);
      if (again) return order(again);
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
      let providerOrderId: string;
      try {
        providerOrderId = (await provider.createOrder(ready.amountPaise, key)).orderId;
      } catch {
        throw new ApiError('payment.provider_error', {
          title: 'Payments are not reachable right now',
        });
      }
      const purchase = await repo.createPurchase({
        userId,
        product,
        listingId,
        amountPaise: ready.amountPaise,
        provider: provider.name,
        providerOrderId,
        idempotencyKey: key,
      });
      req.log.info({ purchaseId: purchase.id, product }, 'payment order created');
      reply.code(201);
      return order(purchase);
    },
  );

  if (!provider) return;
  // The provider's webhook: the exact bytes for the signature.
  await app.register(async (hook) => {
    hook.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: 64 * 1024 },
      (_req, body, done) => done(null, body),
    );
    hook.post('/webhooks/razorpay', { config: { rateLimit: false } }, async (req, reply) => {
      const raw = req.body as Buffer;
      const signature = req.headers['x-razorpay-signature'];
      if (
        !verifyRazorpay(
          opts.webhookSecret,
          raw,
          typeof signature === 'string' ? signature : undefined,
        )
      ) {
        req.log.warn('payment webhook rejected');
        return reply.code(401).send({ error: 'invalid signature' });
      }
      let body: z.infer<typeof WebhookBody>;
      try {
        body = WebhookBody.parse(JSON.parse(raw.toString('utf8')));
      } catch {
        return reply.code(400).send({ error: 'invalid body' });
      }
      const headerId = req.headers['x-razorpay-event-id'];
      const eventId =
        typeof headerId === 'string' && headerId
          ? headerId
          : `${body.event}:${body.payload.payment?.entity.id ?? randomUUID()}`;
      const fresh = await repo.recordEvent('razorpay', eventId, body.event, savedEvent(body));
      if (!fresh) return reply.code(200).send({ ok: true });
      const payment = body.payload.payment?.entity;
      const refund = body.payload.refund?.entity;
      const grants = body.event === 'payment.captured' || body.event === 'order.paid';
      let outcome = 'ignored';
      // Events for payments not made through one of our orders carry no order id: nothing to do
      // (unless a capture, which is logged below).
      if (
        payment?.order_id &&
        (grants || body.event === 'payment.failed') &&
        (!grants || payment.currency === 'INR')
      )
        outcome = await repo.applyPayment({
          orderId: payment.order_id,
          paymentId: payment.id,
          amountPaise: payment.amount,
          captured: body.event !== 'payment.failed',
        });
      // A refund made outside the app (Razorpay dashboard): a full one ends the entitlement.
      else if (body.event === 'refund.processed' && refund)
        outcome = await repo.applyProviderRefund({
          paymentId: refund.payment_id,
          amountPaise: refund.amount,
        });
      // Money taken but nothing granted must be seen: ids and reasons only, no personal data.
      if (grants && outcome !== 'paid' && outcome !== 'duplicate')
        req.log.error(
          {
            event: body.event,
            outcome: payment?.order_id ? outcome : 'no_order',
            orderId: payment?.order_id ?? null,
          },
          'captured payment did not grant',
        );
      else if (body.event === 'refund.processed' && outcome === 'partial')
        req.log.warn({ event: body.event, outcome }, 'partial refund at the provider not applied');
      await repo.markProcessed(eventId);
      req.log.info({ event: body.event, outcome }, 'payment webhook');
      return reply.code(200).send({ ok: true });
    });
  });

  if (opts.mockCheckout) {
    // Plays Razorpay Checkout for the mock: pay (or fail) the caller's own waiting order, then
    // deliver the webhook a provider would, signed, through the app itself.
    app.post(
      '/dev/payments/pay',
      {
        onRequest: app.requireUser,
        schema: {
          body: z
            .object({ orderId: z.string(), outcome: z.enum(['paid', 'failed']).default('paid') })
            .strict(),
        },
      },
      async (req, reply) => {
        const order = await repo.pendingOrder(req.user!.id, req.body.orderId);
        if (!order) throw new ApiError('not_found', { title: 'No such waiting order' });
        const event = paymentEvent(
          req.body.outcome === 'paid' ? 'payment.captured' : 'payment.failed',
          req.body.orderId,
          order.amountPaise,
        );
        const raw = JSON.stringify(event);
        const res = await app.inject({
          method: 'POST',
          url: `${app.prefix}/webhooks/razorpay`,
          headers: {
            'content-type': 'application/json',
            'x-razorpay-signature': signRazorpay(opts.webhookSecret, raw),
            'x-razorpay-event-id': `evt_mock${randomUUID().replace(/-/g, '')}`,
          },
          payload: raw,
        });
        return reply.code(res.statusCode === 200 ? 204 : 502).send();
      },
    );
  }
};

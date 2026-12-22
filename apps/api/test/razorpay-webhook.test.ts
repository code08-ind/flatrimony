import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { paymentsRoutes } from '../src/modules/payments/routes.js';
import { mockPaymentProvider, signRazorpay } from '../src/modules/payments/provider.js';
import type { PaymentsRepository } from '../src/modules/payments/repository.js';

const SECRET = randomBytes(16).toString('hex');

async function setup(apply: string, refund = 'refunded') {
  const repo = {
    recordEvent: vi.fn(async () => true),
    markProcessed: vi.fn(async () => undefined),
    applyPayment: vi.fn(async () => apply),
    applyProviderRefund: vi.fn(async () => refund),
  } as unknown as PaymentsRepository;
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('requireUser', async () => undefined);
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  app.addHook('onRequest', async (req) => {
    Object.assign(req.log, log);
  });
  await app.register(paymentsRoutes, {
    repo,
    provider: mockPaymentProvider(),
    onSale: true,
    webhookSecret: SECRET,
  });
  const send = (body: unknown) => {
    const raw = JSON.stringify(body);
    return app.inject({
      method: 'POST',
      url: '/webhooks/razorpay',
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': signRazorpay(SECRET, raw),
        'x-razorpay-event-id': `evt_${Math.random()}`,
      },
      payload: raw,
    });
  };
  return { repo, log, send };
}
const pay = (event: string, extra: Record<string, unknown> = {}) => ({
  event,
  payload: {
    payment: {
      entity: { id: 'pay_1', order_id: 'order_1', amount: 9900, currency: 'INR', ...extra },
    },
  },
});

describe('razorpay webhook outcomes', () => {
  it('saves references, amounts and statuses only, never who paid or with what', async () => {
    const t = await setup('paid');
    const body = pay('refund.processed', {
      status: 'refunded',
      email: 'payer@example.com',
      contact: '+919800000000',
      vpa: 'payer@upi',
      card: { last4: '1111', name: 'Payer Name' },
      notes: { anything: 'secret' },
    });
    await t.send({
      ...body,
      account_id: 'acc_1',
      payload: {
        ...body.payload,
        refund: {
          entity: {
            id: 'rfnd_1',
            payment_id: 'pay_1',
            amount: 9900,
            status: 'processed',
            notes: {},
          },
        },
        dispute: { entity: { id: 'disp_1', comments: 'secret' } },
      },
    });
    expect(t.repo.recordEvent).toHaveBeenCalledWith(
      'razorpay',
      expect.any(String),
      'refund.processed',
      {
        event: 'refund.processed',
        payment: {
          id: 'pay_1',
          orderId: 'order_1',
          amount: 9900,
          currency: 'INR',
          status: 'refunded',
        },
        refund: { id: 'rfnd_1', paymentId: 'pay_1', amount: 9900, status: 'processed' },
      },
    );
  });

  it('logs a capture that grants nothing, with ids only', async () => {
    const t = await setup('amount_mismatch');
    expect((await t.send(pay('payment.captured'))).statusCode).toBe(200);
    expect(t.log.error).toHaveBeenCalledWith(
      { event: 'payment.captured', outcome: 'amount_mismatch', orderId: 'order_1' },
      'captured payment did not grant',
    );
  });

  it('logs a capture with no order id or a non-INR currency, and applies neither', async () => {
    const t = await setup('paid');
    await t.send(pay('payment.captured', { order_id: null }));
    await t.send(pay('payment.captured', { currency: 'USD' }));
    expect(t.repo.applyPayment).not.toHaveBeenCalled();
    expect(t.log.error).toHaveBeenCalledTimes(2);
  });

  it('is quiet for a granted payment and for order.paid after payment.captured', async () => {
    const t = await setup('paid');
    await t.send(pay('payment.captured'));
    const d = await setup('duplicate');
    await d.send(pay('order.paid'));
    expect(t.log.error).not.toHaveBeenCalled();
    expect(d.log.error).not.toHaveBeenCalled();
  });

  it('ends a paid purchase on a processed refund; warns on a partial one', async () => {
    const full = await setup('paid', 'refunded');
    const body = {
      event: 'refund.processed',
      payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', amount: 9900 } } },
    };
    await full.send(body);
    expect(full.repo.applyProviderRefund).toHaveBeenCalledWith({
      paymentId: 'pay_1',
      amountPaise: 9900,
    });
    const part = await setup('paid', 'partial');
    await part.send(body);
    expect(part.log.warn).toHaveBeenCalled();
  });
});

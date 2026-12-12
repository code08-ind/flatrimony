/**
 * The payment provider (FR-PAY-02). Razorpay's webhook signature is HMAC-SHA256 of the raw body
 * with the webhook secret, hex, in `X-Razorpay-Signature`; that check is real and shared with the
 * mock. Orders and refunds are mocked until the founder's Razorpay account exists (T0.9): the mock
 * makes order ids and "pays" through a test checkout that sends a signed webhook like Razorpay's.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface PaymentProvider {
  readonly name: 'mock';
  readonly keyId: string;
  createOrder(amountPaise: number, receipt: string): Promise<{ orderId: string }>;
  refund(paymentId: string, amountPaise: number): Promise<{ refundId: string }>;
}

/** Razorpay's signature: hex HMAC-SHA256 of the raw body. */
export function signRazorpay(secret: string, raw: Buffer | string): string {
  return createHmac('sha256', secret).update(raw).digest('hex');
}

export function verifyRazorpay(
  secret: string,
  raw: Buffer,
  signature: string | undefined,
): boolean {
  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = Buffer.from(signRazorpay(secret, raw), 'hex');
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

/** For local development and tests; never in production (env refuses it). */
export function mockPaymentProvider(): PaymentProvider {
  return {
    name: 'mock',
    keyId: 'mock',
    async createOrder() {
      return { orderId: `order_mock${randomBytes(9).toString('base64url')}` };
    },
    async refund() {
      return { refundId: `rfnd_mock${randomBytes(9).toString('base64url')}` };
    },
  };
}

/** The webhook body Razorpay sends for a captured (or failed) payment, as the mock builds it. */
export function paymentEvent(
  event: 'payment.captured' | 'payment.failed',
  orderId: string,
  amountPaise: number,
) {
  return {
    entity: 'event',
    event,
    payload: {
      payment: {
        entity: {
          id: `pay_mock${randomBytes(9).toString('base64url')}`,
          order_id: orderId,
          amount: amountPaise,
          currency: 'INR',
          status: event === 'payment.captured' ? 'captured' : 'failed',
        },
      },
    },
    created_at: Math.floor(Date.now() / 1000),
  };
}

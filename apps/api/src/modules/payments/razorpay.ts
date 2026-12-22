/**
 * The real Razorpay provider (T16.7; FR-PAY-02, 04). Docs used:
 *   Orders:  POST https://api.razorpay.com/v1/orders  (basic auth key_id:key_secret; amount in paise,
 *            currency, receipt <= 40 chars, notes)  https://razorpay.com/docs/api/orders/create/
 *   Refunds: POST https://api.razorpay.com/v1/payments/:id/refund  { amount, speed, notes }, with
 *            the optional X-Refund-Idempotency header  https://razorpay.com/docs/api/refunds/create-normal.md
 *   Webhooks (signature, event id) are handled in routes.ts and provider.ts.
 * Nothing personal goes to Razorpay: the receipt is our idempotency key, notes carry no member data.
 * Errors carry only a name or status code; request and response bodies are never logged.
 */
import type { PaymentProvider } from './provider.js';

const BASE = 'https://api.razorpay.com/v1';

export class RazorpayError extends Error {
  constructor(
    readonly status: number | null,
    reason: string,
  ) {
    super(`razorpay ${reason}`);
    this.name = 'RazorpayError';
  }
}

export interface RazorpayOptions {
  keyId: string;
  keySecret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function razorpayPaymentProvider(opts: RazorpayOptions): PaymentProvider {
  const doFetch = opts.fetch ?? fetch;
  const auth = `Basic ${Buffer.from(`${opts.keyId}:${opts.keySecret}`).toString('base64')}`;

  async function post(path: string, body: unknown, extra: Record<string, string> = {}) {
    let res: Response;
    try {
      res = await doFetch(`${BASE}${path}`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json', ...extra },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      });
    } catch (err) {
      throw new RazorpayError(null, (err as Error).name || 'network');
    }
    if (!res.ok) throw new RazorpayError(res.status, `http ${res.status}`);
    try {
      return (await res.json()) as { id?: unknown };
    } catch {
      throw new RazorpayError(res.status, 'bad json');
    }
  }

  return {
    name: 'razorpay',
    keyId: opts.keyId,
    async createOrder(amountPaise, receipt) {
      const out = await post('/orders', {
        amount: amountPaise,
        currency: 'INR',
        receipt: receipt.slice(0, 40),
        notes: { app: 'flatrimony' },
      });
      if (typeof out.id !== 'string' || !out.id) throw new RazorpayError(null, 'no order id');
      return { orderId: out.id };
    },
    async refund(paymentId, amountPaise) {
      const out = await post(
        `/payments/${encodeURIComponent(paymentId)}/refund`,
        { amount: amountPaise, speed: 'normal', notes: { app: 'flatrimony' } },
        // A retry of the same refund is the same refund (the key is 10+ chars of [A-Za-z0-9_-]).
        { 'x-refund-idempotency': `fm_${paymentId.replace(/[^A-Za-z0-9_-]/g, '')}_${amountPaise}` },
      );
      if (typeof out.id !== 'string' || !out.id) throw new RazorpayError(null, 'no refund id');
      return { refundId: out.id };
    },
  };
}

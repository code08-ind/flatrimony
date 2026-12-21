import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/env.js';
import { signRazorpay, verifyRazorpay } from '../src/modules/payments/provider.js';
import { razorpayPaymentProvider, RazorpayError } from '../src/modules/payments/razorpay.js';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  APP_ENV: 'local',
  PAYMENTS_PROVIDER: 'razorpay',
};

describe('razorpay provider (mocked fetch)', () => {
  it('creates an order in paise with basic auth, our receipt and no personal data', async () => {
    const f = vi.fn(async () => json(200, { id: 'order_ABC', amount: 9900 }));
    const p = razorpayPaymentProvider({ keyId: 'rzp_test_1', keySecret: 'sec', fetch: f });
    expect(p.name).toBe('razorpay');
    expect(p.keyId).toBe('rzp_test_1');
    const receipt = '3f2b8a8e-1c1d-4f55-9a52-0c3d5f6a7b8c';
    await expect(p.createOrder(9900, receipt)).resolves.toEqual({ orderId: 'order_ABC' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.razorpay.com/v1/orders');
    expect((init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from('rzp_test_1:sec').toString('base64')}`,
    );
    expect(JSON.parse(init.body as string)).toEqual({
      amount: 9900,
      currency: 'INR',
      receipt,
      notes: { app: 'flatrimony' },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('refunds a payment with an idempotency header', async () => {
    const f = vi.fn(async () => json(200, { id: 'rfnd_1', status: 'processed' }));
    const p = razorpayPaymentProvider({ keyId: 'k', keySecret: 's', fetch: f });
    await expect(p.refund('pay_XYZ', 9900)).resolves.toEqual({ refundId: 'rfnd_1' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.razorpay.com/v1/payments/pay_XYZ/refund');
    const h = init.headers as Record<string, string>;
    expect(h['x-refund-idempotency']).toBe('fm_pay_XYZ_9900');
    expect(JSON.parse(init.body as string)).toMatchObject({ amount: 9900, speed: 'normal' });
  });

  it('maps vendor, network and shape failures to RazorpayError without bodies', async () => {
    const mk = (f: typeof fetch) =>
      razorpayPaymentProvider({ keyId: 'k', keySecret: 's', fetch: f });
    const bad = await mk(async () => json(400, { error: { description: 'secret detail' } }))
      .createOrder(100, 'r')
      .catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(RazorpayError);
    expect((bad as Error).message).not.toContain('secret detail');
    expect((bad as RazorpayError).status).toBe(400);
    await expect(
      mk(async () => {
        throw new DOMException('t', 'TimeoutError');
      }).refund('pay_1', 100),
    ).rejects.toMatchObject({ status: null, message: 'razorpay TimeoutError' });
    await expect(mk(async () => json(200, {})).createOrder(100, 'r')).rejects.toThrow(
      'no order id',
    );
    await expect(mk(async () => json(200, {})).refund('pay_1', 100)).rejects.toThrow(
      'no refund id',
    );
    await expect(
      mk(async () => new Response('<html>', { status: 200 })).createOrder(100, 'r'),
    ).rejects.toThrow('bad json');
  });
});

describe('webhook signature', () => {
  it('accepts only the HMAC-SHA256 hex of the raw body', () => {
    const raw = Buffer.from('{"event":"payment.captured"}');
    const sig = signRazorpay('whsec_0123456789abcdef', raw);
    expect(verifyRazorpay('whsec_0123456789abcdef', raw, sig)).toBe(true);
    expect(verifyRazorpay('other_secret_0123456789', raw, sig)).toBe(false);
    expect(verifyRazorpay('whsec_0123456789abcdef', Buffer.from('{}'), sig)).toBe(false);
    expect(verifyRazorpay('whsec_0123456789abcdef', raw, undefined)).toBe(false);
  });
});

describe('payments env', () => {
  it('needs all three Razorpay values when razorpay is chosen', () => {
    expect(() => loadEnv(base)).toThrow('RAZORPAY_KEY_ID');
    expect(() => loadEnv({ ...base, RAZORPAY_KEY_ID: 'k', RAZORPAY_KEY_SECRET: 's' })).toThrow(
      'RAZORPAY_WEBHOOK_SECRET',
    );
    const env = loadEnv({
      ...base,
      RAZORPAY_KEY_ID: 'k',
      RAZORPAY_KEY_SECRET: 's',
      RAZORPAY_WEBHOOK_SECRET: 'w'.repeat(20),
    });
    expect(env.PAYMENTS_PROVIDER).toBe('razorpay');
  });
});

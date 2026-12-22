'use client';

/**
 * Razorpay Checkout on the website (T16.7; FR-PAY-02). checkout.js is loaded from Razorpay's CDN
 * only when a member starts paying, so no other page runs it (its hosts are allowed in the
 * Content-Security-Policy only on the Move Pass page, lib/server/csp.ts). Nothing about the member
 * is prefilled: Checkout asks for what it needs. The success callback is not trusted for
 * anything: the entitlement starts only when Razorpay's signed webhook reaches the API.
 * https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/build-integration/
 */
export const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayInstance {
  open(): void;
  on(event: 'payment.failed', cb: () => void): void;
}
type RazorpayCtor = new (options: Record<string, unknown>) => RazorpayInstance;
declare global {
  interface Window {
    Razorpay?: RazorpayCtor;
  }
}

let loading: Promise<RazorpayCtor> | null = null;

export function loadCheckout(): Promise<RazorpayCtor> {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  loading ??= new Promise<RazorpayCtor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = () =>
      window.Razorpay ? resolve(window.Razorpay) : reject(new Error('checkout missing'));
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error('checkout failed to load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export type CheckoutResult = 'paid' | 'dismissed' | 'failed';

/** Opens Checkout for an order; resolves when the member pays, closes it, or the payment fails. */
export async function openCheckout(order: {
  keyId: string;
  providerOrderId: string;
  amountPaise: number;
  name: string;
  /** Called when an attempt fails but the member may retry inside Checkout. */
  onAttemptFailed?: () => void;
}): Promise<CheckoutResult> {
  const Razorpay = await loadCheckout();
  return new Promise<CheckoutResult>((resolve) => {
    let failed = false;
    const rzp = new Razorpay({
      key: order.keyId,
      order_id: order.providerOrderId,
      amount: order.amountPaise,
      currency: 'INR',
      name: order.name,
      handler: () => resolve('paid'),
      modal: { ondismiss: () => resolve(failed ? 'failed' : 'dismissed') },
    });
    rzp.on('payment.failed', () => {
      failed = true;
      order.onAttemptFailed?.();
    });
    rzp.open();
  });
}

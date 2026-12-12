'use client';
import { useState } from 'react';
import type { z } from 'zod';
import type { AdminProductList, PurchaseList } from '@flatrimony/shared';
import { act, Loaded, ReasonForm, useLoad, when } from './ui';

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;
const PRODUCT: Record<string, string> = {
  move_pass_30d: 'Move Pass (30 days)',
  listing_boost_7d: 'Listing boost (7 days)',
};

/**
 * Products and prices (FR-PAY-01; admins): nothing is on sale until a price is set here, with a
 * reason (audited). The apps show the change within five minutes. Payments are mocked until the
 * Razorpay account exists.
 */
export function Products() {
  const { state, reload } = useLoad<z.infer<typeof AdminProductList>>('/products');
  return (
    <section className="card" aria-labelledby="products-title" data-testid="products">
      <h2 id="products-title">Products and prices</h2>
      <p className="muted small">
        Move Pass and listing boosts. Nothing is sold until it has a price and is on sale.
      </p>
      <Loaded state={state}>
        {(d) => (
          <ul className="stack">
            {d.data.map((p) => (
              <ProductRow key={p.code} p={p} done={reload} />
            ))}
          </ul>
        )}
      </Loaded>
    </section>
  );
}

function ProductRow({
  p,
  done,
}: {
  p: z.infer<typeof AdminProductList>['data'][number];
  done: () => void;
}) {
  const [rupeesText, setRupees] = useState(p.pricePaise ? String(p.pricePaise / 100) : '');
  const [active, setActive] = useState(p.isActive);
  return (
    <li data-testid={`product-${p.code}`}>
      <p>
        <strong>{PRODUCT[p.code] ?? p.code}</strong>{' '}
        <span className="muted small">
          {p.pricePaise ? rupees(p.pricePaise) : 'No price yet'} ·{' '}
          {p.isActive ? 'on sale' : 'not on sale'}
        </span>
      </p>
      <ReasonForm
        label="Save price"
        testId={`product-${p.code}-form`}
        submit={async (reason) => {
          const amount = Math.round(Number(rupeesText) * 100);
          if (!Number.isFinite(amount) || amount < 100) return 'Enter a price of at least ₹1.';
          const err = await act(
            `/products/${p.code}`,
            { pricePaise: amount, isActive: active, reason },
            'PUT',
          );
          if (!err) done();
          return err;
        }}
      >
        <div className="option-row">
          <label>
            Price (₹)
            <input
              inputMode="decimal"
              value={rupeesText}
              onChange={(e) => setRupees(e.target.value)}
              data-testid={`product-${p.code}-price`}
            />
          </label>
          <label className="check-row">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            On sale
          </label>
        </div>
      </ReasonForm>
    </li>
  );
}

/** A member's purchases (FR-PAY-03, 04; admins), with a refund (provider first, with a reason). */
export function MemberPurchases({ userId }: { userId: string }) {
  const { state, reload } = useLoad<z.infer<typeof PurchaseList>>(`/users/${userId}/purchases`);
  return (
    <section className="card" data-testid="purchases">
      <h2>Purchases</h2>
      <Loaded state={state}>
        {(d) =>
          d.data.length ? (
            <ul className="stack">
              {d.data.map((p) => (
                <li key={p.id} data-testid={`purchase-${p.id}`}>
                  <p>
                    <strong>{PRODUCT[p.product] ?? p.product}</strong> {rupees(p.amountPaise)}{' '}
                    <span className="muted small">
                      {p.status} · {when(p.createdAt)}
                      {p.validUntil ? ` · until ${when(p.validUntil)}` : ''}
                    </span>
                  </p>
                  {p.status === 'paid' && (
                    <ReasonForm
                      label="Refund"
                      danger
                      testId={`refund-${p.id}`}
                      submit={async (reason) => {
                        const err = await act(`/purchases/${p.id}/refund`, { reason });
                        if (!err) reload();
                        return err;
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">None.</p>
          )
        }
      </Loaded>
    </section>
  );
}

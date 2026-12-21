'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDate, formatINR, type MessageKey } from '@flatrimony/i18n';
import type {
  Entitlements,
  LikeReceived,
  OrderCreated,
  Purchase,
  ReferenceData,
} from '@flatrimony/shared';
import { useT } from '../lib/client/app-context';
import { useMe } from '../lib/client/me';
import {
  createOrder,
  fetchEntitlements,
  fetchLikesReceived,
  fetchProducts,
  fetchPurchases,
  mockPay,
} from '../lib/client/payments';
import { openCheckout } from '../lib/client/razorpay-checkout';
import { MemberShell } from './member/MemberShell';
import { Button, Notice } from './ui';

type Product = ReferenceData['products'][number];

const BENEFITS = [
  'movePass.benefitLikes',
  'movePass.benefitSuper',
  'movePass.benefitWho',
  'movePass.benefitRewind',
  'movePass.benefitPriority',
] as const;

export function MovePassScreen({ listingId }: { listingId?: string }) {
  return <MemberShell>{() => <MovePass listingId={listingId} />}</MemberShell>;
}

/**
 * Move Pass and listing boosts on the website (v1.1; FR-PAY-01..04; docs/05 §8.19), as on
 * Android. With `?listing=` it offers a boost for that listing; otherwise Move Pass. The
 * entitlement starts only once the payment provider confirms the payment to the API (the page
 * waits for it). With the razorpay provider the page opens Razorpay Checkout (UPI, cards); with
 * the mock provider (local and CI) a test checkout stands in for it.
 */
function MovePass({ listingId }: { listingId?: string }) {
  const { t, locale } = useT();
  const { refresh } = useMe();
  const boost = !!listingId;
  const code = boost ? 'listing_boost_7d' : 'move_pass_30d';
  const [product, setProduct] = useState<Product | null | undefined>(undefined);
  const [ent, setEnt] = useState<Entitlements | null>(null);
  const [history, setHistory] = useState<Purchase[]>([]);
  const [order, setOrder] = useState<OrderCreated | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [p, e, h] = await Promise.all([
      fetchProducts(locale),
      fetchEntitlements(),
      fetchPurchases(),
    ]);
    if (p.ok) setProduct(p.data.find((x) => x.code === code) ?? null);
    if (e.ok) setEnt(e.data);
    if (h.ok) setHistory(h.data);
    setError(!p.ok || !e.ok ? 'movePass.error' : null);
  }, [locale, code]);
  useEffect(() => {
    void load();
  }, [load]);
  // Polling after a payment stops once the member leaves the page.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const activeUntil = boost
    ? ent?.boosts.find((b) => b.listingId === listingId)?.validUntil
    : ent?.movePass.active
      ? ent.movePass.validUntil
      : undefined;

  const buy = async () => {
    setBusy(true);
    setError(null);
    setTimedOut(false);
    setPending(false);
    try {
      // What is active now must be known first: only a change to it shows a payment arrived.
      if (!ent) {
        const e = await fetchEntitlements();
        if (!e.ok) return setError('movePass.error');
        setEnt(e.data);
      }
      const res = await createOrder(
        boost ? { product: code, listingId: listingId! } : { product: code },
      );
      if (!res.ok) return setError('movePass.error');
      if (res.data.provider === 'mock') return setOrder(res.data);
      // Razorpay Checkout; the entitlement still starts only from its webhook.
      const before = activeUntil;
      let result;
      try {
        result = await openCheckout({
          keyId: res.data.keyId,
          providerOrderId: res.data.providerOrderId,
          amountPaise: res.data.amountPaise,
          name: 'Flatrimony',
        });
      } catch {
        return setError('movePass.error');
      }
      if (result === 'failed') return setError('movePass.failed');
      if (result === 'paid') await waitForEntitlement(before);
      // Closed without a result: a UPI payment can still be pending. Look once more, then say so.
      if (result === 'dismissed' && !(await waitForEntitlement(before, 2))) setPending(true);
    } finally {
      setBusy(false);
    }
  };

  /** The webhook arrives on its own; the page checks a few times for the entitlement. */
  const waitForEntitlement = async (before: string | undefined, tries = 10): Promise<boolean> => {
    setWaiting(true);
    try {
      let arrived = false;
      for (let i = 0; i < tries && !arrived && alive.current; i += 1) {
        const e = await fetchEntitlements();
        if (e.ok) {
          setEnt(e.data);
          const now = boost
            ? e.data.boosts.find((b) => b.listingId === listingId)?.validUntil
            : e.data.movePass.active
              ? e.data.movePass.validUntil
              : undefined;
          arrived = !!now && now !== before;
        }
        if (!arrived) await new Promise((r) => setTimeout(r, 1000));
      }
      if (!alive.current) return arrived;
      setTimedOut(!arrived && tries === 10);
      const h = await fetchPurchases();
      if (h.ok) setHistory(h.data);
      // The profile carries the entitlements (Discover's undo and super like, who liked you).
      void refresh();
      return arrived;
    } finally {
      setWaiting(false);
    }
  };

  const confirm = async (outcome: 'paid' | 'failed') => {
    if (!order) return;
    setBusy(true);
    setTimedOut(false);
    // Already active (or boosted)? Then only a new expiry shows the payment arrived.
    const before = activeUntil;
    try {
      const res = await mockPay(order.providerOrderId, outcome);
      setOrder(null);
      if (!res.ok) return setError('movePass.error');
      if (outcome === 'failed') return setError('movePass.failed');
      await waitForEntitlement(before);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack move-pass">
      <Link className="back-link" href={`/${locale}/${boost ? 'my-flat' : 'home'}`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{boost ? t('movePass.boostTitle') : t('movePass.title')}</h1>
      <p className="muted">{boost ? t('movePass.boostIntro') : t('movePass.intro')}</p>
      {error ? <Notice tone="error">{t(error)}</Notice> : null}
      {product === undefined && !error ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {!boost ? (
        <section className="panel" aria-labelledby="benefits-title">
          <h2 id="benefits-title" className="h3">
            {t('movePass.benefits')}
          </h2>
          <ul className="ticks">
            {BENEFITS.map((k) => (
              <li key={k}>{t(k)}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {activeUntil ? (
        <p className="panel label done" data-testid="move-pass-active">
          {boost
            ? t('movePass.boostActive', { date: formatDate(activeUntil, locale) })
            : t('movePass.activeUntil', { date: formatDate(activeUntil, locale) })}
        </p>
      ) : null}
      {product === null ? (
        <p data-testid="move-pass-not-on-sale">
          {boost ? t('movePass.boostNotOnSale') : t('movePass.notOnSale')}
        </p>
      ) : null}
      {product && !order ? (
        <section className="panel stack" data-testid="move-pass-offer">
          <p className="h3">
            {t('movePass.price', {
              price: formatINR(product.pricePaise / 100, locale),
              days: product.durationDays,
            })}
          </p>
          <p className="muted small">{t('movePass.refund')}</p>
          <Button busy={busy || waiting} onClick={() => void buy()} testId="move-pass-buy">
            {boost ? t('movePass.boostBuy') : t('movePass.buy')}
          </Button>
        </section>
      ) : null}
      {order && order.provider === 'mock' ? (
        <section
          className="panel stack"
          data-testid="test-checkout"
          aria-labelledby="checkout-title"
        >
          <h2 id="checkout-title" className="h3">
            {t('movePass.testCheckout')}
          </h2>
          <p className="muted">{t('movePass.testCheckoutBody')}</p>
          <p className="h3">{formatINR(order.amountPaise / 100, locale)}</p>
          <div className="actions">
            <Button busy={busy} onClick={() => void confirm('paid')} testId="test-checkout-pay">
              {t('movePass.testPay')}
            </Button>
            <Button
              variant="secondary"
              busy={busy}
              onClick={() => void confirm('failed')}
              testId="test-checkout-fail"
            >
              {t('movePass.testFail')}
            </Button>
          </div>
        </section>
      ) : null}
      {pending ? <Notice tone="info">{t('movePass.pending')}</Notice> : null}
      {waiting || timedOut ? (
        <p className="muted" role="status">
          {t('movePass.waiting')}
        </p>
      ) : null}
      <section className="stack" aria-labelledby="history-title">
        <h2 id="history-title" className="h3">
          {t('movePass.history')}
        </h2>
        {history.length === 0 ? <p className="muted">{t('movePass.none')}</p> : null}
        <ul className="plain" data-testid="move-pass-history">
          {history.map((p) => (
            <li key={p.id} className="panel">
              <p className="label">
                {t(`movePass.product.${p.product}`)} · {formatINR(p.amountPaise / 100, locale)}
              </p>
              <p className="muted small">
                {t(`movePass.status.${p.status}`)}
                {p.validUntil && p.status === 'paid'
                  ? ` · ${t('movePass.until', { date: formatDate(p.validUntil, locale) })}`
                  : ''}
              </p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function LikesScreen() {
  return (
    <MemberShell>{(me) => (me.entitlements.movePass.active ? <Likes /> : <NoPass />)}</MemberShell>
  );
}

/** Without Move Pass, who liked you stays hidden: the page offers Move Pass instead. */
function NoPass() {
  const { t, locale } = useT();
  return (
    <div className="stack">
      <h1>{t('rishtas.likes.title')}</h1>
      <p>{t('rishtas.likes.movePass')}</p>
      <Link
        className="btn btn-primary"
        href={`/${locale}/profile/move-pass`}
        data-testid="likes-move-pass"
      >
        {t('movePass.buy')}
      </Link>
    </div>
  );
}

/**
 * Who liked you on the website (Move Pass; FR-PAY-01; docs/06 §5.1 Rishtas), as on Android: who
 * liked the member and is not answered yet, newest first, super likes with their note. Opening one
 * shows their profile, where the member likes back (a Rishta) or passes.
 */
function Likes() {
  const { t, locale } = useT();
  const [likes, setLikes] = useState<LikeReceived[] | null | undefined>(undefined);
  useEffect(() => {
    void fetchLikesReceived(locale).then(setLikes);
  }, [locale]);
  return (
    <div className="stack likes">
      <Link className="back-link" href={`/${locale}/rishtas`}>
        <span aria-hidden="true">←</span>
        {t('common.back')}
      </Link>
      <h1>{t('rishtas.likes.title')}</h1>
      {likes === undefined ? (
        <p className="muted" role="status">
          {t('state.loading')}
        </p>
      ) : null}
      {likes === null ? <Notice tone="error">{t('rishtas.likes.error')}</Notice> : null}
      {likes?.length === 0 ? <p data-testid="likes-none">{t('rishtas.likes.none')}</p> : null}
      {likes?.length ? (
        <ul className="rows" data-testid="likes-list">
          {likes.map((l) => {
            const photo = l.person.photos[0];
            return (
              <li key={l.person.id}>
                <Link
                  className="row"
                  href={`/${locale}/profiles/${l.person.id}`}
                  data-testid={`like-${l.person.id}`}
                >
                  <span className="avatar" style={{ width: 56, height: 56 }} aria-hidden="true">
                    {photo ? <img src={photo.url} alt="" /> : l.person.displayName.slice(0, 1)}
                  </span>
                  <span className="row-text">
                    <strong>
                      {l.person.age
                        ? `${l.person.displayName}, ${l.person.age}`
                        : l.person.displayName}
                      {l.superLike ? (
                        <span className="super">
                          {' '}
                          <span aria-hidden="true">★</span>
                          <span className="visually-hidden">{t('web.member.superLiked')}</span>
                        </span>
                      ) : null}
                    </strong>
                    {l.note ? <span className="note-quote">“{l.note}”</span> : null}
                    <span className="muted small">
                      {t('rishtas.likes.when', { date: formatDate(l.likedAt, locale) })}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

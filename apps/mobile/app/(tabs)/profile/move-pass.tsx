import { useCallback, useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { formatDate, formatINR, type MessageKey } from '@flatrimony/i18n';
import type { Entitlements, OrderCreated, ReferenceData, Purchase } from '@flatrimony/shared';

type Product = ReferenceData['products'][number];
import {
  createOrder,
  createPlayOrder,
  fetchEntitlements,
  fetchProducts,
  fetchPurchases,
  mockPay,
} from '../../../src/payments/api';
import { buyOnPlay, recoverPlayPurchases } from '../../../src/payments/play';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

/**
 * Move Pass and listing boosts (v1.1; FR-PAY-01..04; docs/05 §8.19). With `?listingId=` it offers a
 * boost for that listing; otherwise Move Pass. The entitlement starts only once the payment
 * provider confirms the payment to the API (the app waits for it). On Android the purchase is
 * Google Play Billing (T16.8: Play's checkout and price, the API checks the token with Google);
 * the website's checkout is never linked from here. Elsewhere (the browser preview) payments are
 * mocked until the Razorpay account exists: a test checkout stands in for Razorpay Checkout.
 */
const PLAY = Platform.OS === 'android';

export default function MovePassScreen() {
  const { t, locale } = useT();
  const params = useLocalSearchParams<{ listingId?: string }>();
  const boost = !!params.listingId;
  const code = boost ? 'listing_boost_7d' : 'move_pass_30d';
  const [product, setProduct] = useState<Product | null | undefined>(undefined);
  const [ent, setEnt] = useState<Entitlements | null>(null);
  const [history, setHistory] = useState<Purchase[]>([]);
  const [order, setOrder] = useState<OrderCreated | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [playPending, setPlayPending] = useState(false);

  const load = useCallback(async () => {
    const [p, e, h] = await Promise.all([
      fetchProducts(locale),
      fetchEntitlements(),
      fetchPurchases(),
    ]);
    if (p.ok) setProduct(p.data.find((x) => x.code === code) ?? null);
    if (e.ok) setEnt(e.data);
    if (h.ok) setHistory(h.data);
    if (!p.ok || !e.ok) setError('movePass.error');
  }, [locale, code]);
  /** A purchase Play still holds (paid, but the app closed first) is finished on the next visit. */
  const recover = useCallback(async () => {
    if (!PLAY) return;
    if ((await recoverPlayPurchases()) > 0) {
      const [e, h] = await Promise.all([fetchEntitlements(), fetchPurchases()]);
      if (e.ok) setEnt(e.data);
      if (h.ok) setHistory(h.data);
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load().then(recover);
    }, [load, recover]),
  );

  const activeUntil = boost
    ? ent?.boosts.find((b) => b.listingId === params.listingId)?.validUntil
    : ent?.movePass.active
      ? ent.movePass.validUntil
      : undefined;

  /** Android: our order, then Play's checkout; the API starts the entitlement once Google confirms. */
  const buyOnAndroid = async () => {
    setBusy(true);
    setError(null);
    setPlayPending(false);
    try {
      const res = await createPlayOrder(
        boost ? { product: code, listingId: params.listingId! } : { product: code },
      );
      if (!res.ok) return setError('movePass.error');
      const out = await buyOnPlay(res.data);
      if (out === 'failed') return setError('movePass.playUnavailable');
      if (out === 'pending') return setPlayPending(true);
      if (out === 'cancelled') return;
      const [e, h] = await Promise.all([fetchEntitlements(), fetchPurchases()]);
      if (e.ok) setEnt(e.data);
      if (h.ok) setHistory(h.data);
    } finally {
      setBusy(false);
    }
  };

  const buy = async () => {
    if (PLAY) return buyOnAndroid();
    setBusy(true);
    setError(null);
    try {
      const res = await createOrder(
        boost ? { product: code, listingId: params.listingId! } : { product: code },
      );
      if (res.ok) setOrder(res.data);
      else setError('movePass.error');
    } finally {
      setBusy(false);
    }
  };

  /** The webhook arrives on its own; the app checks a few times for the entitlement. */
  const confirm = async (outcome: 'paid' | 'failed') => {
    if (!order) return;
    setBusy(true);
    try {
      const res = await mockPay(order.providerOrderId, outcome);
      setOrder(null);
      if (!res.ok) return setError('movePass.error');
      if (outcome === 'failed') return setError('movePass.failed');
      setWaiting(true);
      for (let i = 0; i < 10; i += 1) {
        const e = await fetchEntitlements();
        if (e.ok) {
          setEnt(e.data);
          const done = boost
            ? e.data.boosts.some((b) => b.listingId === params.listingId)
            : e.data.movePass.active;
          if (done) break;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      const h = await fetchPurchases();
      if (h.ok) setHistory(h.data);
    } finally {
      setWaiting(false);
      setBusy(false);
    }
  };

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {boost ? t('movePass.boostTitle') : t('movePass.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>
        {boost ? t('movePass.boostIntro') : t('movePass.intro')}
      </Text>
      {error ? <Notice tone="error" message={t(error)} locale={locale} /> : null}
      {product === undefined && !error ? (
        <ActivityIndicator color={theme.color.brand.primary} />
      ) : null}

      {!boost ? (
        <View style={styles.card}>
          <Text style={[textStyle('label', locale), styles.secondary]}>
            {t('movePass.benefits')}
          </Text>
          {(
            [
              'movePass.benefitLikes',
              'movePass.benefitSuper',
              'movePass.benefitWho',
              'movePass.benefitRewind',
              'movePass.benefitPriority',
            ] as const
          ).map((k) => (
            <Text key={k} style={[textStyle('body', locale), styles.primary]}>
              • {t(k)}
            </Text>
          ))}
        </View>
      ) : null}

      {activeUntil ? (
        <View style={styles.card} testID="move-pass-active">
          <Text style={[textStyle('h3', locale), styles.primary]}>
            {boost
              ? t('movePass.boostActive', { date: formatDate(activeUntil, locale) })
              : t('movePass.activeUntil', { date: formatDate(activeUntil, locale) })}
          </Text>
        </View>
      ) : null}

      {product === null ? (
        <Text style={[textStyle('body', locale), styles.secondary]} testID="move-pass-not-on-sale">
          {boost ? t('movePass.boostNotOnSale') : t('movePass.notOnSale')}
        </Text>
      ) : null}

      {product && !order ? (
        <View style={styles.card} testID="move-pass-offer">
          <Text style={[textStyle('h2', locale), styles.primary]}>
            {PLAY
              ? t('movePass.playPrice', { days: product.durationDays })
              : t('movePass.price', {
                  price: formatINR(product.pricePaise / 100, locale),
                  days: product.durationDays,
                })}
          </Text>
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {t('movePass.refund')}
          </Text>
          <PrimaryButton
            label={boost ? t('movePass.boostBuy') : t('movePass.buy')}
            onPress={() => void buy()}
            disabled={busy || waiting}
            locale={locale}
            trailingArrow={false}
            testID="move-pass-buy"
          />
        </View>
      ) : null}

      {order && order.provider === 'mock' ? (
        <View style={[styles.card, styles.test]} testID="test-checkout">
          <Text style={[textStyle('h3', locale), styles.primary]}>
            {t('movePass.testCheckout')}
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('movePass.testCheckoutBody')}
          </Text>
          <Text style={[textStyle('h2', locale), styles.primary]}>
            {formatINR(order.amountPaise / 100, locale)}
          </Text>
          <PrimaryButton
            label={t('movePass.testPay')}
            onPress={() => void confirm('paid')}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="test-checkout-pay"
          />
          <SecondaryButton
            label={t('movePass.testFail')}
            onPress={() => void confirm('failed')}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="test-checkout-fail"
          />
        </View>
      ) : null}
      {playPending ? (
        <Text style={[textStyle('body', locale), styles.secondary]} testID="play-pending">
          {t('movePass.playPending')}
        </Text>
      ) : null}
      {waiting ? (
        <Text style={[textStyle('body', locale), styles.secondary]}>{t('movePass.waiting')}</Text>
      ) : null}

      <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
        {t('movePass.history')}
      </Text>
      {history.length === 0 ? (
        <Text style={[textStyle('body', locale), styles.secondary]}>{t('movePass.none')}</Text>
      ) : null}
      {history.map((p) => (
        <View key={p.id} style={styles.row} testID={`purchase-${p.id}`}>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t(`movePass.product.${p.product}`)} · {formatINR(p.amountPaise / 100, locale)}
          </Text>
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {t(`movePass.status.${p.status}`)}
            {p.validUntil && p.status === 'paid'
              ? ` · ${t('movePass.until', { date: formatDate(p.validUntil, locale) })}`
              : ''}
          </Text>
        </View>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  card: {
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  test: { borderWidth: 1, borderColor: theme.color.border.default, borderStyle: 'dashed' },
  row: {
    gap: theme.space['1'],
    paddingVertical: theme.space['2'],
    borderBottomWidth: 1,
    borderBottomColor: theme.color.border.default,
  },
});

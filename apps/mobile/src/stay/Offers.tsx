import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import type { ReplacementOffer } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton, SecondaryButton } from '../ui/buttons';
import { confirmAction } from '../ui/confirm';
import { Notice } from '../ui/Notice';
import { answerReplacementOffer, fetchReplacementOffers } from './api';
import { dayAsDate } from './dates';

const ERRORS: Record<string, MessageKey> = {
  'stay.already_in_stay': 'stay.offer.busy',
  'verification.required': 'stay.offer.verify',
  not_found: 'stay.offer.gone',
  network: 'stay.error.network',
};

/**
 * Homes that chose the caller for a room (FR-REPL-03; docs/06 §8.12): nobody joins a home without
 * saying yes, and everyone in one is verified.
 */
export function Offers({ onMoved }: { onMoved: () => void }) {
  const { t, locale } = useT();
  const [offers, setOffers] = useState<ReplacementOffer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetchReplacementOffers();
    if (r.ok) setOffers(r.data);
  }, []);
  useFocusEffect(
    useCallback(() => {
      // Back from DigiLocker, the refusal no longer holds.
      setError(null);
      void load();
    }, [load]),
  );

  const answer = async (o: ReplacementOffer, accept: boolean) => {
    const yes = await confirmAction({
      title: t(accept ? 'stay.offer.acceptTitle' : 'stay.offer.declineTitle'),
      message: t(accept ? 'stay.offer.acceptBody' : 'stay.offer.declineBody'),
      confirmLabel: t(accept ? 'stay.offer.accept' : 'stay.offer.decline'),
      cancelLabel: t('common.cancel'),
    });
    if (!yes) return;
    setBusy(true);
    const r = await answerReplacementOffer(o.requestId, accept);
    setBusy(false);
    setError(r.ok ? null : r.code);
    if (r.ok && accept) {
      setMoved(o.moveInOn);
      onMoved();
    }
    // Not on a refusal the member can fix: the room is still theirs to take.
    if (r.ok || r.code === 'not_found') void load();
  };

  return (
    <>
      {moved ? (
        <View testID="offer-done">
          <Notice
            tone="info"
            locale={locale}
            message={t('stay.offer.done', { date: formatDate(dayAsDate(moved), locale) })}
          />
        </View>
      ) : null}
      {error ? (
        <Notice tone="error" locale={locale} message={t(ERRORS[error] ?? 'stay.error.generic')} />
      ) : null}
      {error === 'verification.required' ? (
        <PrimaryButton
          label={t('stay.offer.verifyAction')}
          onPress={() => router.push('/profile/verify')}
          locale={locale}
          trailingArrow={false}
          testID="offer-verify"
        />
      ) : null}
      {offers.map((o) => (
        <View key={o.requestId} style={styles.card} testID="stay-offer">
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('stay.offer.title')}
          </Text>
          <Text style={[textStyle('body', locale), styles.primary]}>
            {t('stay.offer.body', {
              room: o.listingTitle,
              area: o.area,
              names: o.flatmates.join(', '),
              date: formatDate(dayAsDate(o.moveInOn), locale),
            })}
          </Text>
          <PrimaryButton
            label={t('stay.offer.accept')}
            onPress={() => void answer(o, true)}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="offer-accept"
          />
          <SecondaryButton
            label={t('stay.offer.decline')}
            onPress={() => void answer(o, false)}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="offer-decline"
          />
        </View>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  card: {
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
});

import { useCallback, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { MessageKey } from '@flatrimony/i18n';
import { fetchBiodataCard, shareBiodataCard } from '../../../src/profile/biodataCard';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

/**
 * The shareable Flat Biodata card (FR-BIO-10): a preview of the image and the share sheet. The card
 * shows only what other members see; the note under it says so, and what it never shows.
 */
export default function BiodataCardScreen() {
  const { t, locale } = useT();
  const [card, setCard] = useState<{ dataUri: string; bytes: Uint8Array } | null>(null);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      setProblem(null);
      void fetchBiodataCard(locale).then((r) => {
        if (!live) return;
        if (r.ok) setCard(r);
        else setProblem(r.reason === 'incomplete' ? 'biodataCard.incomplete' : 'biodataCard.error');
      });
      return () => {
        live = false;
      };
    }, [locale]),
  );

  const share = async () => {
    if (!card || busy) return;
    setBusy(true);
    const ok = await shareBiodataCard(card);
    setBusy(false);
    if (!ok) setProblem('biodataCard.error');
  };

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('biodataCard.previewTitle')}
      </Text>
      {card ? (
        <Image
          source={{ uri: card.dataUri }}
          style={styles.card}
          resizeMode="contain"
          accessibilityLabel={t('biodataCard.previewTitle')}
          testID="biodata-card-image"
        />
      ) : problem ? null : (
        <View style={styles.loading}>
          <ActivityIndicator color={theme.color.brand.primary} />
        </View>
      )}
      <Text style={[textStyle('body', locale), styles.secondary]}>
        {t('biodataCard.previewNote')}
      </Text>
      {problem && <Notice tone="error" locale={locale} message={t(problem)} />}
      {problem === 'biodataCard.incomplete' ? (
        <SecondaryButton
          label={t('profile.tiles.biodata')}
          onPress={() => router.push('/profile/biodata')}
          locale={locale}
          testID="biodata-card-finish"
        />
      ) : (
        <PrimaryButton
          label={t('biodataCard.shareButton')}
          onPress={() => void share()}
          disabled={!card}
          busy={busy}
          locale={locale}
          trailingArrow={false}
          testID="biodata-card-share"
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  secondary: { color: theme.color.text.secondary },
  // The card is 1080 × 1350 (4:5).
  card: {
    width: '100%',
    aspectRatio: 4 / 5,
    borderRadius: theme.radius.lg,
    backgroundColor: theme.color.bg.surface,
  },
  loading: { width: '100%', aspectRatio: 4 / 5, alignItems: 'center', justifyContent: 'center' },
});

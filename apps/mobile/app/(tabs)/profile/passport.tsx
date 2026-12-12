import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate } from '@flatrimony/i18n';
import type { MyPassportItem } from '@flatrimony/shared';
import { fetchMyPassport, flagPassportItem } from '../../../src/stay/api';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { ChoiceChip } from '../../../src/ui/onboarding';
import { Screen } from '../../../src/ui/Screen';

/**
 * Your Flatmate Passport (v1.1; FR-PASS-05, 06; docs/06 §8.12): the habits past flatmates
 * confirmed and the references they wrote, as people the member matches with see them. Each can be
 * flagged as unfair or abusive; a moderator reviews it (the admin reports queue).
 */
export default function MyPassportScreen() {
  const { t, locale } = useT();
  const [items, setItems] = useState<MyPassportItem[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    const res = await fetchMyPassport(locale);
    setError(!res.ok);
    if (res.ok) setItems(res.data);
  }, [locale]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('passport.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('passport.intro')}</Text>
      {error ? <Notice tone="error" message={t('passport.error')} locale={locale} /> : null}
      {items === null && !error ? <ActivityIndicator color={theme.color.brand.primary} /> : null}
      {items?.length === 0 ? (
        <Text style={[textStyle('body', locale), styles.secondary]} testID="passport-empty">
          {t('passport.empty')}
        </Text>
      ) : null}
      {items?.map((item) => (
        <Item
          key={item.id}
          item={item}
          onFlagged={() =>
            setItems(
              (all) => all?.map((x) => (x.id === item.id ? { ...x, flagged: true } : x)) ?? all,
            )
          }
        />
      ))}
    </Screen>
  );
}

function Item({ item, onFlagged }: { item: MyPassportItem; onFlagged: () => void }) {
  const { t, locale } = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<'unfair' | 'abusive'>('unfair');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const res = await flagPassportItem(item.id, reason, details.trim() || undefined);
      setFailed(!res.ok);
      if (res.ok) {
        setOpen(false);
        onFlagged();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card} testID={`passport-item-${item.id}`}>
      <Text style={[textStyle('body', locale), styles.primary]}>
        {item.kind === 'confirmation'
          ? t('passport.confirmed', { habit: item.label ?? '' })
          : item.body}
      </Text>
      <Text style={[textStyle('caption', locale), styles.secondary]}>
        {t('passport.writtenOn', { date: formatDate(`${item.writtenOn}T06:30:00Z`, locale) })}
      </Text>
      {item.flagged ? (
        <Text style={[textStyle('caption', locale), styles.brand]} testID="passport-flagged">
          {t('passport.flagged')}
        </Text>
      ) : !open ? (
        <Pressable
          onPress={() => setOpen(true)}
          accessibilityRole="button"
          style={styles.link}
          testID="passport-flag"
        >
          <Text style={[textStyle('label', locale), styles.brand]}>{t('passport.flag')}</Text>
        </Pressable>
      ) : (
        <View style={styles.flagBox}>
          <View style={styles.chips} accessibilityRole="radiogroup">
            <ChoiceChip
              label={t('passport.reasonUnfair')}
              selected={reason === 'unfair'}
              onPress={() => setReason('unfair')}
              locale={locale}
            />
            <ChoiceChip
              label={t('passport.reasonAbusive')}
              selected={reason === 'abusive'}
              onPress={() => setReason('abusive')}
              locale={locale}
            />
          </View>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={details}
            onChangeText={setDetails}
            multiline
            maxLength={1000}
            accessibilityLabel={t('passport.detailsLabel')}
            placeholder={t('passport.detailsLabel')}
            placeholderTextColor={theme.color.text.secondary}
            testID="passport-flag-details"
          />
          {failed ? <Notice tone="error" message={t('passport.error')} locale={locale} /> : null}
          <PrimaryButton
            label={t('passport.send')}
            onPress={() => void send()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="passport-flag-send"
          />
          <SecondaryButton
            label={t('passport.cancel')}
            onPress={() => setOpen(false)}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  brand: { color: theme.color.brand.primary },
  card: {
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  link: { minHeight: 48, justifyContent: 'center' },
  flagBox: { gap: theme.space['3'] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space['2'] },
  input: {
    minHeight: 80,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    padding: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
    textAlignVertical: 'top',
  },
});

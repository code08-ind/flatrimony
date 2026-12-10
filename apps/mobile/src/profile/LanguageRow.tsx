import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Locale } from '@flatrimony/i18n';
import { setAppLocale } from '../i18n';
import { useMe } from '../me';
import { useProfileSave } from './save';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { Notice } from '../ui/Notice';
import { ChoiceChip } from '../ui/onboarding';

/**
 * Change the language later (FR-AUTH-05): the app switches at once and the profile keeps it
 * (PATCH /me { locale }), so notifications and emails follow. A failed save switches back.
 */
export function LanguageRow() {
  const { t, locale } = useT();
  const { me } = useMe();
  const saving = useProfileSave();
  const [failed, setFailed] = useState(false);
  if (!me) return null;

  const choose = async (next: Locale) => {
    if (next === locale || saving.busy) return;
    const previous = locale;
    setFailed(false);
    await setAppLocale(next);
    const ok = await saving.save('/me', 'PATCH', { locale: next }, { leave: false });
    if (!ok) {
      await setAppLocale(previous);
      setFailed(true);
    }
  };

  return (
    <View style={styles.card} testID="language-row">
      <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
        {t('language.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('language.sub')}</Text>
      <View
        style={styles.chips}
        accessibilityRole="radiogroup"
        accessibilityLabel={t('language.title')}
      >
        <ChoiceChip
          label={t('language.english')}
          locale="en"
          selected={locale === 'en'}
          onPress={() => void choose('en')}
        />
        <ChoiceChip
          label={t('language.hindi')}
          locale="hi"
          selected={locale === 'hi'}
          onPress={() => void choose('hi')}
        />
      </View>
      {failed && <Notice tone="error" locale={locale} message={t('language.error')} />}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.layout.cardPadding,
    gap: theme.space['2'],
    ...theme.elevation['1'],
  },
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.space['2'],
    marginTop: theme.space['1'],
  },
});

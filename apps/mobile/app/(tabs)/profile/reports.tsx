import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate } from '@flatrimony/i18n';
import { reportProgress, type MyReport } from '@flatrimony/shared';
import { fetchReports } from '../../../src/moderation/api';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, SecondaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

/**
 * The member's own reports (docs/05 §8.13): what kind of thing, why, when, and where it stands.
 * Never who, nor what was done to them.
 */
export default function ReportsScreen() {
  const { t, locale } = useT();
  const [list, setList] = useState<MyReport[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    const data = await fetchReports();
    setError(!data);
    // A failed first load stays "not loaded" (never shown as an empty list).
    setList((l) => data ?? l);
  }, []);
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
        {t('moderation.reports.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>
        {t('moderation.reports.intro')}
      </Text>
      {error && (
        <>
          <Notice tone="error" message={t('state.genericError')} locale={locale} />
          <SecondaryButton
            label={t('state.retry')}
            onPress={() => void load()}
            locale={locale}
            trailingArrow={false}
            testID="reports-retry"
          />
        </>
      )}
      {list === null && !error && <ActivityIndicator color={theme.color.brand.primary} />}
      {!error && list?.length === 0 && (
        <Text style={[textStyle('body', locale), styles.secondary]}>
          {t('moderation.reports.empty')}
        </Text>
      )}
      <View style={styles.list} testID="reports-list">
        {list?.map((r) => (
          <View key={r.id} style={styles.row} accessible testID={`report-${r.id}`}>
            <Text style={[textStyle('label', locale), styles.primary]}>
              {t(`moderation.reports.target.${r.targetType}`)} ·{' '}
              {t(`moderation.reasons.${r.reason}`)}
            </Text>
            <Text style={[textStyle('body', locale), styles.primary]}>
              {t(`moderation.reports.status.${reportProgress(r)}`)}
            </Text>
            <Text style={[textStyle('caption', locale), styles.secondary]}>
              {t('moderation.reports.sentOn', { date: formatDate(r.createdAt, locale) })}
            </Text>
          </View>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  list: { gap: theme.space['2'] },
  row: {
    gap: theme.space['1'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
});

import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate } from '@flatrimony/i18n';
import type { BlockedMember } from '@flatrimony/shared';
import { fetchBlocks, unblockMember } from '../../../src/moderation/api';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, SecondaryButton } from '../../../src/ui/buttons';
import { confirmAction } from '../../../src/ui/confirm';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

/**
 * Blocked members (T5.8; FR-CHAT-06; docs/06 §8.13 settings): who the member blocked and since
 * when, with Unblock (asks first; the old chat stays closed).
 */
export default function BlockedScreen() {
  const { t, locale } = useT();
  const [list, setList] = useState<BlockedMember[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    const data = await fetchBlocks();
    setError(!data);
    // A failed first load stays "not loaded" (never shown as an empty list).
    setList((l) => data ?? l);
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const unblock = async (m: BlockedMember) => {
    const yes = await confirmAction({
      title: t('moderation.blocked.unblockTitle', { name: m.displayName }),
      message: t('moderation.blocked.unblockBody'),
      confirmLabel: t('moderation.blocked.unblockConfirm'),
      cancelLabel: t('common.cancel'),
    });
    if (!yes) return;
    if (await unblockMember(m.userId))
      setList((l) => (l ?? []).filter((x) => x.userId !== m.userId));
    else setError(true);
  };

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('moderation.blocked.title')}
      </Text>
      {error && (
        <>
          <Notice tone="error" message={t('moderation.error')} locale={locale} />
          <SecondaryButton
            label={t('state.retry')}
            onPress={() => void load()}
            locale={locale}
            trailingArrow={false}
            testID="blocked-retry"
          />
        </>
      )}
      {list === null && !error && <ActivityIndicator color={theme.color.brand.primary} />}
      {!error && list?.length === 0 && (
        <Text style={[textStyle('body', locale), styles.secondary]}>
          {t('moderation.blocked.empty')}
        </Text>
      )}
      <View style={styles.list} testID="blocked-list">
        {list?.map((m) => (
          <View key={m.userId} style={styles.row}>
            <View style={{ flex: 1, gap: theme.space['1'] }}>
              <Text style={[textStyle('label', locale), styles.primary]}>{m.displayName}</Text>
              <Text style={[textStyle('caption', locale), styles.secondary]}>
                {t('moderation.blocked.since', { date: formatDate(m.blockedAt, locale) })}
              </Text>
            </View>
            <Pressable
              testID={`unblock-${m.userId}`}
              accessibilityRole="button"
              accessibilityLabel={t('moderation.blocked.unblock', { name: m.displayName })}
              onPress={() => void unblock(m)}
              style={styles.unblock}
            >
              <Text style={[textStyle('label', locale), styles.link]}>
                {t('moderation.blocked.unblockConfirm')}
              </Text>
            </Pressable>
          </View>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  link: { color: theme.color.brand.primary },
  list: { gap: theme.space['2'] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  unblock: { minHeight: 48, justifyContent: 'center', paddingHorizontal: theme.space['3'] },
});

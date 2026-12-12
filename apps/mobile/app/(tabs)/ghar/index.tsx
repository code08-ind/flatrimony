import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate } from '@flatrimony/i18n';
import type { DepositShares, MoveInLog } from '@flatrimony/shared';
import { fetchDeposits, fetchMoveInLog } from '../../../src/stay/api';
import { refreshStay, useCurrentStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { ArrowRight, Camera, House, Wallet } from '../../../src/ui/icons';
import { Screen } from '../../../src/ui/Screen';

/**
 * Ghar (v1.1; docs/06 §5.1, §8.14): the shared home while the member lives in an active stay —
 * who lives there and the move-in log's status. Deposits and (v1.2) chores and bills come here too.
 */
export default function GharScreen() {
  const { t, locale } = useT();
  const stay = useCurrentStay();
  const [log, setLog] = useState<MoveInLog | null | undefined>(undefined);
  const [deposits, setDeposits] = useState<DepositShares | null>(null);

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        const s = await refreshStay();
        if (!s) return;
        const [res, dep] = await Promise.all([fetchMoveInLog(s.id), fetchDeposits(s.id)]);
        if (res.ok) setLog(res.data);
        if (dep.ok) setDeposits(dep.data);
      })();
    }, []),
  );

  const living = stay?.members.filter((m) => !m.leftOn) ?? [];
  const status = !log
    ? t('ghar.moveInNone')
    : log.lockedAt
      ? t('ghar.moveInLocked', { date: formatDate(log.lockedAt, locale) })
      : log.waitingFor.length && log.signatures.length
        ? t('ghar.moveInWaiting', { names: log.waitingFor.map((w) => w.displayName).join(', ') })
        : t('ghar.moveInPhotos', { count: log.items.length });

  return (
    <Screen>
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('ghar.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('ghar.intro')}</Text>

      <Pressable
        style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
        onPress={() => router.push('/profile/stay')}
        accessibilityRole="button"
        testID="ghar-members"
      >
        <House size={24} color={theme.color.brand.primary} />
        <View style={styles.flex}>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('ghar.members')}</Text>
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {living.map((m) => m.displayName).join(', ')}
          </Text>
        </View>
        <ArrowRight size={18} color={theme.color.text.secondary} />
      </Pressable>

      <Pressable
        style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
        onPress={() => router.push('/ghar/move-in')}
        accessibilityRole="button"
        accessibilityLabel={`${t('ghar.moveIn')}. ${log === undefined ? '' : status}`}
        testID="ghar-move-in"
      >
        <Camera size={24} color={theme.color.brand.primary} />
        <View style={styles.flex}>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('ghar.moveIn')}</Text>
          {log !== undefined ? (
            <Text
              style={[textStyle('caption', locale), styles.secondary]}
              testID="ghar-move-in-status"
            >
              {status}
            </Text>
          ) : null}
        </View>
        <ArrowRight size={18} color={theme.color.text.secondary} />
      </Pressable>

      <Pressable
        style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
        onPress={() => router.push('/ghar/deposits')}
        accessibilityRole="button"
        testID="ghar-deposits"
      >
        <Wallet size={24} color={theme.color.brand.primary} />
        <View style={styles.flex}>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('deposits.tile')}</Text>
          {deposits ? (
            <Text
              style={[textStyle('caption', locale), styles.secondary]}
              testID="ghar-deposits-status"
            >
              {deposits.data.length === 0
                ? t('deposits.tileNone')
                : deposits.allAcknowledged
                  ? t('deposits.tileDone')
                  : t('deposits.tileWaiting')}
            </Text>
          ) : null}
        </View>
        <ArrowRight size={18} color={theme.color.text.secondary} />
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  flex: { flex: 1, gap: theme.space['1'] },
  tile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
    minHeight: 64,
  },
  pressed: { opacity: 0.85 },
});

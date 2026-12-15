import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, formatPaise } from '@flatrimony/i18n';
import type {
  Bills,
  Chore,
  DepositShares,
  HouseAgreement,
  MoveInLog,
  Nudges,
} from '@flatrimony/shared';
import {
  fetchAgreements,
  fetchBills,
  fetchChores,
  fetchDeposits,
  fetchMoveInLog,
  fetchNudges,
} from '../../../src/stay/api';
import { refreshStay, useCurrentStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import {
  ArrowRight,
  BellRinging,
  ChatsCircle,
  Broom,
  Camera,
  Handshake,
  House,
  Receipt,
  Wallet,
} from '../../../src/ui/icons';
import { useMe } from '../../../src/me';
import { Screen } from '../../../src/ui/Screen';

/**
 * Ghar (v1.1; docs/06 §5.1, §8.14): the shared home while the member lives in an active stay —
 * who lives there, chores, bills and nudges, the move-in log, deposits and the house agreement
 * (v1.2: FR-HOME-01..04).
 */
export default function GharScreen() {
  const { t, locale } = useT();
  const stay = useCurrentStay();
  const [log, setLog] = useState<MoveInLog | null | undefined>(undefined);
  const [deposits, setDeposits] = useState<DepositShares | null>(null);
  const [agreement, setAgreement] = useState<HouseAgreement | null | undefined>(undefined);
  const [chores, setChores] = useState<Chore[] | null>(null);
  const [bills, setBills] = useState<Bills | null>(null);
  const [nudges, setNudges] = useState<Nudges | null>(null);
  const { me } = useMe();

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        const s = await refreshStay();
        if (!s) return;
        const [res, dep, agr, ch, bl, nd] = await Promise.all([
          fetchMoveInLog(s.id),
          fetchDeposits(s.id),
          fetchAgreements(s.id),
          fetchChores(s.id),
          fetchBills(s.id),
          fetchNudges(s.id),
        ]);
        if (nd.ok) setNudges(nd.data);
        if (ch.ok) setChores(ch.data.data);
        if (bl.ok) setBills(bl.data);
        if (res.ok) setLog(res.data);
        if (dep.ok) setDeposits(dep.data);
        if (agr.ok) setAgreement(agr.data.data[0] ?? null);
      })();
    }, []),
  );

  const living = stay?.members.filter((m) => !m.leftOn) ?? [];
  const myChore = chores?.find((c) => c.assignee.userId === me?.id);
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
        onPress={() => router.push('/ghar/chores')}
        accessibilityRole="button"
        testID="ghar-chores"
      >
        <Broom size={24} color={theme.color.brand.primary} />
        <View style={styles.flex}>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('chores.tile')}</Text>
          {chores ? (
            <Text
              style={[textStyle('caption', locale), myChore ? styles.brand : styles.secondary]}
              testID="ghar-chores-status"
            >
              {chores.length === 0
                ? t('chores.tileNone')
                : myChore
                  ? t('chores.tileMine', { title: myChore.title })
                  : t('chores.tileOthers', { count: chores.length })}
            </Text>
          ) : null}
        </View>
        <ArrowRight size={18} color={theme.color.text.secondary} />
      </Pressable>

      <Pressable
        style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
        onPress={() => router.push('/ghar/bills')}
        accessibilityRole="button"
        testID="ghar-bills"
      >
        <Receipt size={24} color={theme.color.brand.primary} />
        <View style={styles.flex}>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('bills.tile')}</Text>
          {bills ? (
            <Text
              style={[
                textStyle('caption', locale),
                bills.youOwePaise > 0 ? styles.brand : styles.secondary,
              ]}
              testID="ghar-bills-status"
            >
              {bills.data.length === 0
                ? t('bills.tileNone')
                : bills.youOwePaise > 0
                  ? t('bills.tileOwe', { amount: formatPaise(bills.youOwePaise, locale) })
                  : bills.owedToYouPaise > 0
                    ? t('bills.tileOwed', { amount: formatPaise(bills.owedToYouPaise, locale) })
                    : t('bills.tileSettled')}
            </Text>
          ) : null}
        </View>
        <ArrowRight size={18} color={theme.color.text.secondary} />
      </Pressable>

      <Pressable
        style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
        onPress={() => router.push('/ghar/chat')}
        accessibilityRole="button"
        accessibilityLabel={`${t('homeChat.tile')}. ${t('homeChat.tileSub')}`}
        testID="ghar-chat"
      >
        <ChatsCircle size={24} color={theme.color.brand.primary} />
        <View style={styles.flex}>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('homeChat.tile')}</Text>
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {t('homeChat.tileSub')}
          </Text>
        </View>
        <ArrowRight size={18} color={theme.color.text.secondary} />
      </Pressable>

      <Pressable
        style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
        onPress={() => router.push('/ghar/nudge')}
        accessibilityRole="button"
        testID="ghar-nudge"
      >
        <BellRinging size={24} color={theme.color.brand.primary} />
        <View style={styles.flex}>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('nudges.tile')}</Text>
          {nudges ? (
            <Text
              style={[textStyle('caption', locale), styles.secondary]}
              testID="ghar-nudge-status"
            >
              {t('nudges.tileSub', { count: nudges.leftToday })}
            </Text>
          ) : null}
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

      <Pressable
        style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
        onPress={() => router.push('/ghar/agreement')}
        accessibilityRole="button"
        testID="ghar-agreement"
      >
        <Handshake size={24} color={theme.color.brand.primary} />
        <View style={styles.flex}>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('agreement.tile')}</Text>
          {agreement !== undefined ? (
            <Text
              style={[textStyle('caption', locale), styles.secondary]}
              testID="ghar-agreement-status"
            >
              {!agreement
                ? t('agreement.tileNone')
                : agreement.allSigned
                  ? t('agreement.tileDone')
                  : t('agreement.tileWaiting', {
                      names: agreement.waitingFor.map((w) => w.displayName).join(', '),
                    })}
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
  brand: { color: theme.color.brand.primary },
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

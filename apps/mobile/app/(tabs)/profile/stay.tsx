import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import type { ReviewRound, Stay, StayMember } from '@flatrimony/shared';
import { useMe } from '../../../src/me';
import {
  confirmStay,
  fetchCurrentStay,
  fetchReviewRound,
  leaveStay,
  startStay,
  stayOn,
  voteRemoval,
} from '../../../src/stay/api';
import { dayAsDate, dayWindow, istToday, stepDay } from '../../../src/stay/dates';
import { Offers } from '../../../src/stay/Offers';
import { refreshStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { confirmAction } from '../../../src/ui/confirm';
import { Minus, Plus } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

const ERRORS: Record<string, MessageKey> = {
  'stay.invalid_date': 'stay.error.invalidDate',
  'stay.already_in_stay': 'stay.error.alreadyInStay',
  'stay.not_moving_in': 'stay.error.notMovingIn',
  'replacement.closed': 'stay.error.replaced',
  'verification.required': 'stay.error.verify',
  'verification.other_party_pending': 'stay.error.otherVerify',
  network: 'stay.error.network',
};

/**
 * Your stay (v1.1; FR-PASS-02; docs/06 §8.12 Passport, §8.14 Ghar): start one from a Rishta pakka
 * chat (`?matchId=&name=`), confirm one a flatmate started, see who lives there, move out (or call
 * off a stay not yet confirmed). A later day is a plan: the home stays open until it is over, and
 * the plan can be taken back. Everyone else living there can agree to remove a housemate. A home
 * that chose the caller as a replacement shows here for their answer. Stays you moved out of count
 * on your Flatmate Passport.
 */
export default function StayScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const params = useLocalSearchParams<{ matchId?: string; name?: string }>();
  const [stay, setStay] = useState<Stay | null | undefined>(undefined);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const today = istToday();
  const [day, setDay] = useState(today);

  const [round, setRound] = useState<ReviewRound | null>(null);

  const load = useCallback(async () => {
    const r = await fetchReviewRound(locale);
    if (r.ok) setRound(r.data);
    const res = await fetchCurrentStay();
    if (res.ok) {
      setStay(res.data);
      setError(null);
    } else setError(ERRORS[res.code] ?? 'stay.error.generic');
  }, [locale]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (
    work: () => Promise<{ ok: true; data: Stay | null } | { ok: false; code: string }>,
  ) => {
    setBusy(true);
    try {
      const res = await work();
      if (res.ok) {
        setStay(res.data);
        setError(null);
        // The Ghar tab follows the stay (shown while it is active).
        void refreshStay();
      } else setError(ERRORS[res.code] ?? 'stay.error.generic');
    } finally {
      setBusy(false);
    }
  };

  const mine = stay?.members.find((m) => m.userId === me?.id);
  const others = stay?.members.filter((m) => m.userId !== me?.id) ?? [];
  const otherName = params.name ?? others[0]?.displayName ?? '';
  const window = stay ? dayWindow(today, mine?.joinedOn) : dayWindow(today);
  // The picked day, kept inside the window (moving out never before moving in).
  const picked = day < window.min ? window.min : day > window.max ? window.max : day;

  const moveOut = async () => {
    if (!stay) return;
    const yes = await confirmAction({
      title: t('stay.moveOutTitle', { date: formatDate(dayAsDate(picked), locale) }),
      message: t(picked > today ? 'stay.moveOutLaterBody' : 'stay.moveOutBody'),
      confirmLabel: t('stay.moveOut'),
      cancelLabel: t('common.cancel'),
    });
    if (!yes) return;
    await run(() => leaveStay(stay.id, picked));
    // Moving out opens a review round (FR-PASS-03).
    const r = await fetchReviewRound(locale);
    if (r.ok) setRound(r.data);
  };
  const takeBack = async () => {
    if (!stay) return;
    const yes = await confirmAction({
      title: t('stay.stayOnTitle'),
      message: t('stay.stayOnBody'),
      confirmLabel: t('stay.stayOn'),
      cancelLabel: t('common.cancel'),
    });
    if (yes) await run(() => stayOn(stay.id));
  };
  const voteOn = async (m: StayMember) => {
    if (!stay || !m.removal) return;
    if (m.removal.mine) return run(() => voteRemoval(stay.id, m.userId, false));
    const last = m.removal.votes + 1 >= m.removal.needed;
    const yes = await confirmAction({
      title: t('stay.remove.title', { name: m.displayName }),
      message: `${t('stay.remove.body', { name: m.displayName })}${
        last ? ` ${t('stay.remove.last', { name: m.displayName })}` : ''
      }`,
      confirmLabel: t('stay.remove.confirm'),
      cancelLabel: t('common.cancel'),
    });
    if (yes) await run(() => voteRemoval(stay.id, m.userId, true));
  };
  const callOff = async () => {
    if (!stay) return;
    const yes = await confirmAction({
      title: t('stay.callOffTitle'),
      message: t('stay.callOffBody'),
      confirmLabel: t('stay.callOff'),
      cancelLabel: t('common.cancel'),
    });
    if (yes) await run(() => leaveStay(stay.id, today));
  };

  const picker = (label: string) => (
    <View style={styles.pickerBlock}>
      <Text style={[textStyle('label', locale), styles.secondary]}>{label}</Text>
      <View style={styles.stepper}>
        <Pressable
          style={styles.stepButton}
          onPress={() => setDay(stepDay(picked, -1, window))}
          disabled={picked <= window.min}
          accessibilityState={{ disabled: picked <= window.min }}
          accessibilityRole="button"
          accessibilityLabel={t('stay.earlier')}
          testID="stay-earlier"
        >
          <Minus size={22} color={theme.color.text.primary} />
        </Pressable>
        <Text
          style={[textStyle('h2', locale), styles.primary]}
          accessibilityLiveRegion="polite"
          testID="stay-day"
        >
          {formatDate(dayAsDate(picked), locale)}
        </Text>
        <Pressable
          style={styles.stepButton}
          onPress={() => setDay(stepDay(picked, 1, window))}
          disabled={picked >= window.max}
          accessibilityState={{ disabled: picked >= window.max }}
          accessibilityRole="button"
          accessibilityLabel={t('stay.later')}
          testID="stay-later"
        >
          <Plus size={22} color={theme.color.text.primary} />
        </Pressable>
      </View>
    </View>
  );

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('stay.title')}
      </Text>
      {error ? (
        <Notice tone="error" message={t(error, { name: otherName })} locale={locale} />
      ) : null}
      <Offers onMoved={() => void load()} />
      {round && !round.submitted ? (
        <View style={styles.card} testID="stay-review">
          <Text style={[textStyle('h3', locale), styles.primary]}>{t('review.open')}</Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('review.openSub', { trigger: t(`review.trigger.${round.trigger}`) })}
          </Text>
          <PrimaryButton
            label={t('review.open')}
            onPress={() => router.push('/profile/review')}
            locale={locale}
            trailingArrow={false}
            testID="stay-review-open"
          />
        </View>
      ) : null}
      {stay === undefined && !error ? (
        <ActivityIndicator color={theme.color.brand.primary} />
      ) : null}

      {stay === null && params.matchId ? (
        <View style={styles.card} testID="stay-start">
          <Text style={[textStyle('h3', locale), styles.primary]}>
            {t('stay.startTitle', { name: otherName })}
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('stay.startBody', { name: otherName })}
          </Text>
          {picker(t('stay.startOn'))}
          <PrimaryButton
            label={t('stay.start')}
            onPress={() => void run(() => startStay(params.matchId!, picked))}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="stay-start-button"
          />
        </View>
      ) : null}
      {stay === null && !params.matchId ? (
        <Text style={[textStyle('body', locale), styles.secondary]} testID="stay-empty">
          {t('stay.empty')}
        </Text>
      ) : null}

      {stay ? (
        <View style={styles.card} testID="stay-card">
          <Text style={[textStyle('label', locale), styles.brand]} testID="stay-status">
            {t(`stay.status.${stay.status}`)}
          </Text>
          <Text style={[textStyle('h3', locale), styles.primary]}>
            {t('stay.since', { date: formatDate(dayAsDate(stay.startedOn), locale) })}
          </Text>
          <View style={styles.members}>
            {stay.members.map((m) => (
              <View key={m.userId} style={styles.member} testID={`stay-member-${m.userId}`}>
                <Text style={[textStyle('label', locale), styles.primary]}>
                  {m.userId === me?.id ? t('stay.you', { name: m.displayName }) : m.displayName}
                </Text>
                <Text style={[textStyle('caption', locale), styles.secondary]}>
                  {m.leftOn
                    ? t('stay.movedOut', { date: formatDate(dayAsDate(m.leftOn), locale) })
                    : m.leavingOn
                      ? t('stay.leavingOn', { date: formatDate(dayAsDate(m.leavingOn), locale) })
                      : m.confirmed
                        ? t('stay.confirmed')
                        : t('stay.notConfirmed')}
                </Text>
                {m.removal && !m.leftOn ? (
                  <>
                    {m.removal.votes > 0 ? (
                      <Text
                        style={[textStyle('body', locale), styles.primary]}
                        testID={`stay-removal-${m.userId}`}
                      >
                        {t('stay.remove.votes', {
                          votes: m.removal.votes,
                          needed: m.removal.needed,
                          name: m.displayName,
                        })}
                      </Text>
                    ) : null}
                    <Pressable
                      onPress={() => void voteOn(m)}
                      disabled={busy}
                      accessibilityRole="button"
                      style={styles.link}
                      testID={`stay-remove-${m.userId}`}
                    >
                      <Text style={[textStyle('label', locale), styles.brand]}>
                        {t(m.removal.mine ? 'stay.remove.undo' : 'stay.remove.action', {
                          name: m.displayName,
                        })}
                      </Text>
                    </Pressable>
                  </>
                ) : null}
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {stay?.status === 'pending_confirmation' && mine && !mine.confirmed ? (
        <View style={styles.card} testID="stay-confirm">
          <Text style={[textStyle('h3', locale), styles.primary]}>
            {t('stay.confirmTitle', {
              name: others.find((o) => o.userId === stay.createdBy)?.displayName ?? otherName,
              date: formatDate(dayAsDate(stay.startedOn), locale),
            })}
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>{t('stay.confirmBody')}</Text>
          <PrimaryButton
            label={t('stay.confirm')}
            onPress={() => void run(() => confirmStay(stay.id))}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="stay-confirm-button"
          />
        </View>
      ) : null}
      {stay?.status === 'pending_confirmation' && mine?.confirmed ? (
        <Text style={[textStyle('body', locale), styles.secondary]} testID="stay-waiting">
          {t('stay.waitingFor', { name: otherName })}
        </Text>
      ) : null}
      {stay?.status === 'pending_confirmation' ? (
        <SecondaryButton
          label={t('stay.callOff')}
          onPress={() => void callOff()}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="stay-call-off"
        />
      ) : null}

      {mine?.leavingOn ? (
        <View style={styles.card} testID="stay-leaving">
          <Text style={[textStyle('h3', locale), styles.primary]}>
            {t('stay.leavingTitle', { date: formatDate(dayAsDate(mine.leavingOn), locale) })}
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>{t('stay.leavingBody')}</Text>
          <SecondaryButton
            label={t('stay.stayOn')}
            onPress={() => void takeBack()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="stay-take-back"
          />
        </View>
      ) : null}
      {stay?.status === 'active' && stay.members.filter((m) => !m.leftOn).length > 1 ? (
        <SecondaryButton
          label={t('replacement.row')}
          onPress={() => router.push('/profile/replacement')}
          locale={locale}
          trailingArrow={false}
          testID="stay-replacement"
        />
      ) : null}
      {stay?.status === 'active' ? (
        <View style={styles.card} testID="stay-move-out">
          {picker(t('stay.moveOutOn'))}
          <SecondaryButton
            label={t(mine?.leavingOn ? 'stay.changeDay' : 'stay.moveOut')}
            onPress={() => void moveOut()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="stay-move-out-button"
          />
          <Text style={[textStyle('caption', locale), styles.secondary]}>{t('stay.pastNote')}</Text>
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  brand: { color: theme.color.brand.primary },
  card: {
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  members: { gap: theme.space['2'] },
  member: { gap: theme.space['1'] },
  link: { minHeight: 48, justifyContent: 'center' },
  pickerBlock: { gap: theme.space['2'] },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['4'],
    alignSelf: 'center',
  },
  stepButton: {
    width: 48,
    height: 48,
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

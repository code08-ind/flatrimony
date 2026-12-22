import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import type { ReplacementRequest, Stay } from '@flatrimony/shared';
import { useMe } from '../../../src/me';
import {
  cancelReplacement,
  decideCandidate,
  fetchReplacement,
  startReplacement,
} from '../../../src/stay/api';
import { addDays, dayAsDate, istToday, stepDay } from '../../../src/stay/dates';
import { refreshStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { confirmAction } from '../../../src/ui/confirm';
import { Minus, Plus } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

const ERRORS: Record<string, MessageKey> = {
  'replacement.candidate_busy': 'replacement.busy',
  'replacement.alone': 'replacement.alone',
};

/**
 * Find a replacement (v1.1; FR-REPL-01..03; docs/01 §12): the member moving out picks a date; the
 * stay's listing is copied as their draft to finish and publish; people who like it appear; every
 * member staying says yes or no to each; when all say yes, the person is asked, and joins on that
 * date once they (verified) agree.
 */
export default function ReplacementScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const [stay, setStay] = useState<Stay | null>(null);
  const [request, setRequest] = useState<ReplacementRequest | null | undefined>(undefined);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const today = istToday();
  const window = { min: today, max: addDays(today, 60) };
  const [day, setDay] = useState(addDays(today, 30));

  const load = useCallback(async () => {
    const s = await refreshStay();
    setStay(s);
    if (!s) return setRequest(null);
    const res = await fetchReplacement(s.id);
    if (res.ok) setRequest(res.data);
    else setError('replacement.error');
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (
    work: () => Promise<{ ok: true; data: ReplacementRequest } | { ok: false; code: string }>,
  ) => {
    setBusy(true);
    try {
      const res = await work();
      if (res.ok) {
        setRequest(res.data);
        setError(null);
      } else setError(ERRORS[res.code] ?? 'replacement.error');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!request) return;
    const yes = await confirmAction({
      title: t('replacement.cancelTitle'),
      message: t('replacement.cancelBody'),
      confirmLabel: t('replacement.cancel'),
      cancelLabel: t('common.cancel'),
    });
    if (!yes) return;
    setBusy(true);
    try {
      const res = await cancelReplacement(request.id);
      if (res.ok) setRequest(null);
      else setError('replacement.error');
    } finally {
      setBusy(false);
    }
  };

  const open = request?.status === 'open' ? request : null;
  const leaving = open && open.leavingUserId === me?.id;
  const staying = open && !leaving;

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile/stay'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('replacement.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('replacement.intro')}</Text>
      {error ? <Notice tone="error" message={t(error)} locale={locale} /> : null}
      {request === undefined && !error ? (
        <ActivityIndicator color={theme.color.brand.primary} />
      ) : null}

      {request?.status === 'filled' ? (
        <View style={styles.card} testID="replacement-filled">
          <Text style={[textStyle('h3', locale), styles.primary]}>
            {t('replacement.filled', {
              name: request.acceptedName ?? '',
              date: formatDate(dayAsDate(request.moveOutOn), locale),
            })}
          </Text>
        </View>
      ) : null}

      {!open &&
      request?.status !== 'filled' &&
      stay?.status === 'active' &&
      request !== undefined ? (
        <View style={styles.card} testID="replacement-start">
          <Text style={[textStyle('label', locale), styles.secondary]}>
            {t('replacement.moveOutOn')}
          </Text>
          <View style={styles.stepper}>
            <Pressable
              style={styles.stepButton}
              onPress={() => setDay((d) => stepDay(d, -1, window))}
              accessibilityRole="button"
              accessibilityLabel={t('stay.earlier')}
              testID="replacement-earlier"
            >
              <Minus size={22} color={theme.color.text.primary} />
            </Pressable>
            <Text style={[textStyle('h2', locale), styles.primary]} testID="replacement-day">
              {formatDate(dayAsDate(day), locale)}
            </Text>
            <Pressable
              style={styles.stepButton}
              onPress={() => setDay((d) => stepDay(d, 1, window))}
              accessibilityRole="button"
              accessibilityLabel={t('stay.later')}
              testID="replacement-later"
            >
              <Plus size={22} color={theme.color.text.primary} />
            </Pressable>
          </View>
          <PrimaryButton
            label={t('replacement.start')}
            onPress={() => stay && void run(() => startReplacement(stay.id, day))}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="replacement-start-button"
          />
        </View>
      ) : null}

      {staying ? (
        <Text style={[textStyle('body', locale), styles.primary]} testID="replacement-leaving">
          {t('replacement.leaving', {
            name: open.leavingName ?? '',
            date: formatDate(dayAsDate(open.moveOutOn), locale),
          })}
        </Text>
      ) : null}

      {leaving ? (
        <View style={styles.card} testID="replacement-listing">
          <Text style={[textStyle('body', locale), styles.primary]}>
            {!open.listingId
              ? t('replacement.listingNone')
              : open.listingStatus === 'active'
                ? t('replacement.listingLive')
                : t('replacement.listingDraft')}
          </Text>
          {!open.listingId ? (
            <SecondaryButton
              label={t('replacement.createListing')}
              onPress={() =>
                router.push({ pathname: '/listings/edit', params: { replacement: open.id } })
              }
              locale={locale}
              trailingArrow={false}
              testID="replacement-create-listing"
            />
          ) : null}
          {open.listingId && open.listingStatus !== 'active' ? (
            <SecondaryButton
              label={t('replacement.finishListing')}
              onPress={() =>
                router.push({
                  pathname: '/listings/edit',
                  params: { id: open.listingId!, replacement: '1' },
                })
              }
              locale={locale}
              trailingArrow={false}
              testID="replacement-finish-listing"
            />
          ) : null}
        </View>
      ) : null}

      {open ? (
        <>
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('replacement.candidates')}
          </Text>
          {open.candidates.length === 0 ? (
            <Text style={[textStyle('body', locale), styles.secondary]}>
              {t('replacement.noCandidates')}
            </Text>
          ) : null}
          {open.candidates.map((c) => {
            const mine = c.approvals.find((a) => a.approverId === me?.id)?.verdict;
            return (
              <View key={c.userId} style={styles.card} testID={`candidate-${c.userId}`}>
                <Text style={[textStyle('label', locale), styles.primary]}>{c.displayName}</Text>
                <Text style={[textStyle('caption', locale), styles.secondary]}>
                  {t(`replacement.${c.status}`)}
                </Text>
                {!c.verified && c.status !== 'declined' ? (
                  <Text style={[textStyle('caption', locale), styles.secondary]}>
                    {t('replacement.notVerified')}
                  </Text>
                ) : null}
                <Pressable
                  onPress={() =>
                    router.push({ pathname: '/profiles/[id]', params: { id: c.userId } })
                  }
                  accessibilityRole="link"
                  style={styles.link}
                >
                  <Text style={[textStyle('label', locale), styles.brand]}>
                    {t('replacement.profile')}
                  </Text>
                </Pressable>
                {staying && c.status !== 'declined' ? (
                  <View style={styles.row}>
                    <PrimaryButton
                      label={t('replacement.approve')}
                      onPress={() => void run(() => decideCandidate(open.id, c.userId, 'approved'))}
                      disabled={busy || mine === 'approved'}
                      locale={locale}
                      trailingArrow={false}
                      testID={`candidate-approve-${c.userId}`}
                    />
                    <SecondaryButton
                      label={t('replacement.reject')}
                      onPress={() => void run(() => decideCandidate(open.id, c.userId, 'rejected'))}
                      disabled={busy || mine === 'rejected'}
                      locale={locale}
                      trailingArrow={false}
                      testID={`candidate-reject-${c.userId}`}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
        </>
      ) : null}

      {leaving ? (
        <SecondaryButton
          label={t('replacement.cancel')}
          onPress={() => void cancel()}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="replacement-cancel"
        />
      ) : null}
    </Screen>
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
  row: { gap: theme.space['2'] },
  link: { minHeight: 48, justifyContent: 'center' },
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

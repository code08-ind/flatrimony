import { useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  defaultStart,
  meetupActions,
  onDay,
  plannerDays,
  sameIstDay,
  canCheckIn,
  canShareFor,
  startProblem,
  stepTime,
} from '@flatrimony/client';
import { formatDate, formatTime, type MessageKey } from '@flatrimony/i18n';
import type { Meetup } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { KeyboardSpace } from '../ui/KeyboardSpace';
import { useT } from '../useT';
import { PrimaryButton, SecondaryButton } from '../ui/buttons';
import {
  CalendarBlank,
  CheckCircle,
  Clock,
  House,
  MapPin,
  Minus,
  Plus,
  ShieldCheck,
} from '../ui/icons';
import { ChoiceChip } from '../ui/onboarding';
import { Notice } from '../ui/Notice';

/**
 * The Pehli Mulaqat planner (docs/06 §8.10; FR-MEET-01): a day (the next two weeks), a time in
 * 15-minute steps, and a public place, or in a room match a visit to the flat. The safety line is
 * always shown ("Never pay before visiting").
 */
export function MeetupPlanner({
  open,
  roomMatch,
  busy,
  problem,
  onClose,
  onPropose,
}: {
  open: boolean;
  roomMatch: boolean;
  busy: boolean;
  problem: MessageKey | null;
  onClose: () => void;
  onPropose: (plan: { startsAt: string; placeName: string; isFlatVisit: boolean }) => void;
}) {
  const { t, locale } = useT();
  const now = useMemo(() => new Date(), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [start, setStart] = useState(() => defaultStart(new Date()));
  const [place, setPlace] = useState('');
  const [flat, setFlat] = useState(false);
  const days = plannerDays(now);
  const timeProblem = startProblem(start, new Date());
  const placeName = flat ? t('meetup.theFlat') : place.trim();
  const shownProblem = timeProblem ?? problem;

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardSpace>
        <View style={styles.backdrop}>
          <View style={styles.sheet} testID="meetup-planner" accessibilityViewIsModal>
            <ScrollView
              contentContainerStyle={styles.sheetContent}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={[textStyle('h2', locale), styles.primary]} accessibilityRole="header">
                {t('meetup.planTitle')}
              </Text>

              <Text style={[textStyle('label', locale), styles.muted]}>{t('meetup.day')}</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.row}
              >
                {days.map((d) => (
                  <ChoiceChip
                    key={d.toISOString()}
                    label={formatDate(d, locale)}
                    selected={sameIstDay(d, start)}
                    onPress={() => setStart(onDay(d, start))}
                    locale={locale}
                  />
                ))}
              </ScrollView>

              <Text style={[textStyle('label', locale), styles.muted]}>{t('meetup.time')}</Text>
              <View style={styles.stepper}>
                <Pressable
                  style={styles.stepButton}
                  onPress={() => setStart(stepTime(start, -1))}
                  // At the day's edge the time does not move: say so to screen readers.
                  disabled={stepTime(start, -1) === start}
                  accessibilityState={{ disabled: stepTime(start, -1) === start }}
                  accessibilityRole="button"
                  accessibilityLabel={t('meetup.earlier')}
                  testID="meetup-earlier"
                >
                  <Minus size={22} color={theme.color.text.primary} />
                </Pressable>
                <Text
                  style={[textStyle('h2', locale), styles.primary]}
                  accessibilityLiveRegion="polite"
                  testID="meetup-time"
                >
                  {formatTime(start, locale)}
                </Text>
                <Pressable
                  style={styles.stepButton}
                  onPress={() => setStart(stepTime(start, 1))}
                  // At the day's edge the time does not move: say so to screen readers.
                  disabled={stepTime(start, 1) === start}
                  accessibilityState={{ disabled: stepTime(start, 1) === start }}
                  accessibilityRole="button"
                  accessibilityLabel={t('meetup.later')}
                  testID="meetup-later"
                >
                  <Plus size={22} color={theme.color.text.primary} />
                </Pressable>
              </View>

              {roomMatch ? (
                <View style={styles.toggle}>
                  <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
                    {t('meetup.flatToggle')}
                  </Text>
                  <Switch
                    value={flat}
                    onValueChange={setFlat}
                    trackColor={{
                      true: theme.color.brand.primary,
                      false: theme.color.border.strong,
                    }}
                    thumbColor={theme.color.white}
                    accessibilityLabel={t('meetup.flatToggle')}
                    testID="meetup-flat"
                  />
                </View>
              ) : null}
              {!flat ? (
                <>
                  <Text style={[textStyle('label', locale), styles.muted]}>
                    {t('meetup.place')}
                  </Text>
                  <TextInput
                    style={[textStyle('bodyLg', locale), styles.input]}
                    value={place}
                    onChangeText={setPlace}
                    placeholder={t('meetup.placePlaceholder')}
                    placeholderTextColor={theme.color.text.secondary}
                    maxLength={120}
                    accessibilityLabel={t('meetup.place')}
                    testID="meetup-place"
                  />
                </>
              ) : null}

              <View style={styles.safety}>
                <ShieldCheck size={18} color={theme.semantic.status.pending.fg} weight="fill" />
                <Text style={[textStyle('caption', locale), styles.safetyText]}>
                  {t('meetup.safety')}
                </Text>
              </View>
              {shownProblem ? (
                <Notice tone="error" locale={locale} message={t(shownProblem)} />
              ) : null}
              <PrimaryButton
                label={t('meetup.propose')}
                onPress={() =>
                  onPropose({ startsAt: start.toISOString(), placeName, isFlatVisit: flat })
                }
                disabled={busy || !!timeProblem || !placeName}
                busy={busy}
                locale={locale}
                testID="meetup-propose"
              />
              <SecondaryButton
                label={t('meetup.cancelPlan')}
                onPress={onClose}
                locale={locale}
                trailingArrow={false}
              />
            </ScrollView>
          </View>
        </View>
      </KeyboardSpace>
    </Modal>
  );
}

/** A meet-up in the chat (docs/06 §8.10): when, where, its status, and what the caller can do. */
export function MeetupCard({
  meetup,
  me,
  name,
  busy,
  onAnswer,
  onSuggest,
  onCancel,
  onShareLocation,
  sharing = false,
  onCheckIn,
}: {
  meetup: Meetup;
  me: string;
  name: string;
  busy: boolean;
  onAnswer: (accept: boolean) => void;
  onSuggest: () => void;
  onCancel: () => void;
  /** Starts safety sharing for this meet-up (T5.6; offered around its time). */
  onShareLocation?: () => void;
  /** Safety sharing is live already. */
  sharing?: boolean;
  /** "I'm here" at the meeting (FR-SAFE-05). */
  onCheckIn?: () => void;
}) {
  const { t, locale } = useT();
  const actions = meetupActions(meetup, me, new Date());
  const when = t('meetup.when', {
    date: formatDate(meetup.startsAt, locale),
    time: formatTime(meetup.startsAt, locale),
  });
  return (
    <View style={styles.card} testID={`meetup-${meetup.id}`}>
      <View style={styles.cardHead}>
        <Text style={[textStyle('h3', locale), styles.primary]}>
          {meetup.isFlatVisit ? t('meetup.flatVisit') : t('meetup.title')}
        </Text>
        <View style={[styles.status, meetup.status === 'accepted' && styles.statusOn]}>
          <Text style={[textStyle('caption', locale), styles.primary]}>
            {t(`meetup.status.${meetup.status}`)}
          </Text>
        </View>
      </View>
      <View style={styles.line}>
        <CalendarBlank size={18} color={theme.color.text.secondary} />
        <Text style={[textStyle('body', locale), styles.primary]}>{when}</Text>
      </View>
      <View style={styles.line}>
        {meetup.isFlatVisit ? (
          <House size={18} color={theme.color.text.secondary} />
        ) : (
          <MapPin size={18} color={theme.color.text.secondary} />
        )}
        <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
          {meetup.isFlatVisit ? t('meetup.theFlat') : meetup.placeName}
        </Text>
      </View>
      {actions.includes('answer') ? (
        <View style={styles.actions}>
          <PrimaryButton
            label={t('meetup.accept')}
            onPress={() => onAnswer(true)}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="meetup-accept"
          />
          <SecondaryButton
            label={t('meetup.decline')}
            onPress={() => onAnswer(false)}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="meetup-decline"
          />
          <SecondaryButton
            label={t('meetup.suggest')}
            onPress={onSuggest}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="meetup-suggest"
          />
        </View>
      ) : null}
      {actions.includes('waiting') ? (
        <View style={styles.line}>
          <Clock size={18} color={theme.color.text.secondary} />
          <Text style={[textStyle('caption', locale), styles.muted]}>
            {t('meetup.waiting', { name })}
          </Text>
        </View>
      ) : null}
      {meetup.checkedInBy.length ? (
        <View style={styles.line} testID="meetup-checked-in">
          <CheckCircle size={18} color={theme.semantic.status.verified.fg} weight="fill" />
          <Text style={[textStyle('caption', locale), styles.primary, styles.flex]}>
            {meetup.checkedInBy
              .map((u) =>
                u === me ? t('meetup.checkedInYou') : t('meetup.checkedInThem', { name }),
              )
              .join(' · ')}
          </Text>
        </View>
      ) : null}
      {onCheckIn && canCheckIn(meetup, me, new Date()) ? (
        <>
          <PrimaryButton
            label={t('meetup.checkIn')}
            onPress={onCheckIn}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="meetup-check-in"
          />
          <Text style={[textStyle('caption', locale), styles.muted]}>
            {t('meetup.checkInHint', { name })}
          </Text>
        </>
      ) : null}
      {onShareLocation && !sharing && canShareFor(meetup, Date.now()) ? (
        <SecondaryButton
          label={t('safety.share.start')}
          onPress={onShareLocation}
          disabled={busy}
          locale={locale}
          icon={<ShieldCheck size={22} color={theme.semantic.action.secondary.fg} />}
          trailingArrow={false}
          testID="meetup-share-location"
        />
      ) : null}
      {actions.includes('cancel') ? (
        <SecondaryButton
          label={t('meetup.cancel')}
          onPress={onCancel}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="meetup-cancel"
        />
      ) : null}
    </View>
  );
}

/** "Still interested?" (docs/06 §8.10; FR-MEET-03): private; the other member never sees it. */
export function DecisionCard({
  name,
  mine,
  pakka,
  busy,
  onAnswer,
  onStay,
}: {
  name: string;
  mine: boolean | null;
  pakka: boolean;
  busy: boolean;
  onAnswer: (yes: boolean) => void;
  /** Rishta pakka: start (or see) the stay together (v1.1; FR-PASS-02). */
  onStay?: () => void;
}) {
  const { t, locale } = useT();
  if (pakka)
    return (
      <View style={[styles.card, styles.pakka]} testID="decision-pakka">
        <Text style={[textStyle('h3', locale), styles.primary]}>{t('meetup.decision.pakka')}</Text>
        {onStay ? (
          <PrimaryButton
            label={t('stay.chatStart')}
            onPress={onStay}
            locale={locale}
            trailingArrow={false}
            testID="stay-open"
          />
        ) : null}
      </View>
    );
  if (mine !== null)
    return (
      <View style={styles.card} testID="decision-waiting">
        <Text style={[textStyle('body', locale), styles.primary]}>
          {t('meetup.decision.waiting', { name })}
        </Text>
      </View>
    );
  return (
    <View style={styles.card} testID="decision-card">
      <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
        {t('meetup.decision.question', { name })}
      </Text>
      <Text style={[textStyle('caption', locale), styles.muted]}>
        {t('meetup.decision.private', { name })}
      </Text>
      <View style={styles.actions}>
        <PrimaryButton
          label={t('meetup.decision.yes')}
          onPress={() => onAnswer(true)}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="decision-yes"
        />
        <SecondaryButton
          label={t('meetup.decision.no')}
          onPress={() => onAnswer(false)}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="decision-no"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(23,19,31,0.55)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: theme.color.bg.surface,
    borderTopLeftRadius: theme.radius.xl,
    borderTopRightRadius: theme.radius.xl,
    maxHeight: '92%',
  },
  sheetContent: { padding: theme.space['6'], gap: theme.space['3'] },
  row: { gap: theme.space['2'] },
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
  toggle: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'], minHeight: 48 },
  input: {
    minHeight: 48,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
  safety: {
    flexDirection: 'row',
    gap: theme.space['2'],
    alignItems: 'flex-start',
    padding: theme.space['3'],
    borderRadius: theme.radius.md,
    backgroundColor: theme.semantic.status.pending.bg,
  },
  safetyText: { color: theme.semantic.status.pending.fg, flexShrink: 1 },
  card: {
    alignSelf: 'stretch',
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
    gap: theme.space['2'],
    marginVertical: theme.space['2'],
    borderWidth: 1,
    borderColor: theme.color.border.default,
  },
  pakka: {
    backgroundColor: theme.semantic.status.verified.bg,
    borderColor: theme.semantic.status.verified.fg,
  },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  status: {
    paddingHorizontal: theme.space['2'],
    paddingVertical: theme.space['1'],
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.bg.app,
  },
  statusOn: { backgroundColor: theme.semantic.status.verified.bg },
  line: { flexDirection: 'row', gap: theme.space['2'], alignItems: 'center' },
  actions: { gap: theme.space['2'], marginTop: theme.space['1'] },
  flex: { flex: 1 },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
});

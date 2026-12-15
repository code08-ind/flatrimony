import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import {
  CHORE_LIMITS,
  ChoreRecurrence,
  type Chore,
  type ChoreRecurrence as Recurrence,
  type Stay,
} from '@flatrimony/shared';
import { useMe } from '../../../src/me';
import { addChore, choreTurn, fetchChores, removeChore, updateChore } from '../../../src/stay/api';
import { addDays, dayAsDate, istToday, stepDay } from '../../../src/stay/dates';
import { refreshStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { confirmAction } from '../../../src/ui/confirm';
import { Minus, Plus } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';
import { ChipGroup, ChoiceChip } from '../../../src/ui/onboarding';
import { Screen } from '../../../src/ui/Screen';

interface Draft {
  /** The chore being changed, or null for a new one. */
  id: string | null;
  title: string;
  recurrence: Recurrence;
  /** Every member living there, in turn order; `on` = in the rotation. */
  members: { userId: string; displayName: string; on: boolean }[];
  nextDueOn: string;
}

/**
 * Chores (v1.2; FR-HOME-01; docs/06 §8.14): each chore goes round the members in turn. Whoever's
 * turn it is marks it done (the next member is up, the day moves on) or skips (they move to the
 * end of the line). Anyone living there adds, changes or removes a chore.
 */
export default function ChoresScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const [stay, setStay] = useState<Stay | null>(null);
  const [chores, setChores] = useState<Chore[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);

  const today = istToday();
  const window = { min: addDays(today, -1), max: addDays(today, CHORE_LIMITS.maxAheadDays) };
  const living = stay?.members.filter((m) => !m.leftOn) ?? [];
  const canWrite = stay?.status === 'active' && living.some((m) => m.userId === me?.id);
  const day = (d: string) => formatDate(dayAsDate(d), locale);

  const load = useCallback(async () => {
    const s = await refreshStay();
    setStay(s);
    if (!s) return;
    const res = await fetchChores(s.id);
    if (res.ok) setChores(res.data.data);
    else setNotice({ tone: 'error', key: 'chores.error' });
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (work: () => Promise<{ ok: boolean; code?: string }>) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await work();
      if (res.ok) setNotice(null);
      else if (res.code === 'chore.not_due' || res.code === 'chore.not_your_turn')
        setNotice({ tone: 'info', key: 'chores.moved' });
      else if (res.code === 'chore.too_many') setNotice({ tone: 'error', key: 'chores.tooMany' });
      else setNotice({ tone: 'error', key: 'chores.error' });
      await load();
      return res.ok;
    } finally {
      setBusy(false);
    }
  };

  const startDraft = (c?: Chore) => {
    const inRotation = c ? c.rotation.map((p) => p.userId) : living.map((m) => m.userId);
    const order = [
      ...inRotation,
      ...living.map((m) => m.userId).filter((u) => !inRotation.includes(u)),
    ];
    setDraft({
      id: c?.id ?? null,
      title: c?.title ?? '',
      recurrence: c?.recurrence ?? 'daily',
      members: order.flatMap((userId) => {
        const m = living.find((x) => x.userId === userId);
        return m ? [{ userId, displayName: m.displayName, on: inRotation.includes(userId) }] : [];
      }),
      nextDueOn: c && c.nextDueOn >= window.min ? c.nextDueOn : today,
    });
  };

  const save = async () => {
    if (!stay || !draft) return;
    const rotation = draft.members.filter((m) => m.on).map((m) => m.userId);
    const title = draft.title.trim();
    if (!title || !rotation.length) return setNotice({ tone: 'error', key: 'chores.invalid' });
    const body = { title, recurrence: draft.recurrence, rotation, nextDueOn: draft.nextDueOn };
    const ok = await run(() => (draft.id ? updateChore(draft.id, body) : addChore(stay.id, body)));
    if (ok) setDraft(null);
  };

  const remove = async (c: Chore) => {
    const yes = await confirmAction({
      title: t('chores.removeTitle'),
      message: t('chores.removeBody'),
      confirmLabel: t('chores.remove'),
      cancelLabel: t('chores.cancel'),
    });
    if (yes) await run(() => removeChore(c.id));
  };

  const due = (c: Chore) =>
    c.nextDueOn < today
      ? t('chores.overdue', { date: day(c.nextDueOn) })
      : c.nextDueOn === today
        ? t('chores.dueToday')
        : t('chores.dueOn', { date: day(c.nextDueOn) });

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/ghar'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('chores.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('chores.intro')}</Text>
      {notice ? <Notice tone={notice.tone} message={t(notice.key)} locale={locale} /> : null}
      {chores === null && !notice ? <ActivityIndicator color={theme.color.brand.primary} /> : null}

      {chores && !draft && chores.length === 0 ? (
        <Text style={[textStyle('body', locale), styles.primary]} testID="chores-none">
          {t('chores.none')}
        </Text>
      ) : null}

      {chores && !draft
        ? chores.map((c) => {
            const mine = c.assignee.userId === me?.id;
            // One primary button a screen (docs/06 §3.3): the first chore that is yours.
            const DoneButton =
              chores.find((x) => x.assignee.userId === me?.id)?.id === c.id
                ? PrimaryButton
                : SecondaryButton;
            return (
              <View key={c.id} style={styles.card} testID={`chore-${c.title}`}>
                <View style={styles.row}>
                  <Text
                    style={[textStyle('h3', locale), styles.primary, styles.flex]}
                    accessibilityRole="header"
                  >
                    {c.title}
                  </Text>
                  <Text style={[textStyle('caption', locale), styles.secondary]}>
                    {t(`chores.recurrences.${c.recurrence}`)}
                  </Text>
                </View>
                <Text
                  style={[textStyle('label', locale), mine ? styles.brand : styles.primary]}
                  testID="chore-turn"
                >
                  {mine
                    ? t('chores.yourTurn')
                    : t('chores.upNext', { name: c.assignee.displayName })}{' '}
                  · {due(c)}
                </Text>
                {c.rotation.length > 1 ? (
                  <Text style={[textStyle('caption', locale), styles.secondary]}>
                    {t('chores.then', {
                      names: c.rotation
                        .slice(1)
                        .map((p) => p.displayName)
                        .join(', '),
                    })}
                  </Text>
                ) : null}
                {c.last ? (
                  <Text style={[textStyle('caption', locale), styles.secondary]}>
                    {t(c.last.skipped ? 'chores.lastSkipped' : 'chores.lastDone', {
                      name: c.last.displayName,
                      date: day(c.last.dueOn),
                    })}
                  </Text>
                ) : null}
                {mine && canWrite ? (
                  <View style={styles.actions}>
                    <DoneButton
                      label={t('chores.done')}
                      onPress={() => void run(() => choreTurn(c.id, 'complete', c.nextDueOn))}
                      disabled={busy}
                      locale={locale}
                      trailingArrow={false}
                      testID="chore-done"
                    />
                    {c.rotation.length > 1 ? (
                      <SecondaryButton
                        label={t('chores.skip')}
                        onPress={() => void run(() => choreTurn(c.id, 'skip', c.nextDueOn))}
                        disabled={busy}
                        locale={locale}
                        trailingArrow={false}
                        testID="chore-skip"
                      />
                    ) : null}
                  </View>
                ) : null}
                {canWrite ? (
                  <View style={styles.links}>
                    <Pressable
                      onPress={() => startDraft(c)}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('chores.edit')}: ${c.title}`}
                      style={styles.link}
                      testID="chore-edit"
                    >
                      <Text style={[textStyle('label', locale), styles.brand]}>
                        {t('chores.edit')}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void remove(c)}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('chores.remove')}: ${c.title}`}
                      style={styles.link}
                      testID="chore-remove"
                    >
                      <Text style={[textStyle('label', locale), styles.secondary]}>
                        {t('chores.remove')}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          })
        : null}

      {chores && !draft && canWrite ? (
        <SecondaryButton
          label={t('chores.add')}
          onPress={() => startDraft()}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="chore-add"
        />
      ) : null}

      {draft ? (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('chores.choreTitle')}</Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={draft.title}
            onChangeText={(v) => setDraft((d) => ({ ...d!, title: v }))}
            maxLength={CHORE_LIMITS.titleMaxChars}
            placeholder={t('chores.titlePlaceholder')}
            placeholderTextColor={theme.color.text.secondary}
            accessibilityLabel={t('chores.choreTitle')}
            testID="chore-title"
          />
          <ChipGroup label={t('chores.recurrence')} locale={locale}>
            {ChoreRecurrence.options.map((r) => (
              <ChoiceChip
                key={r}
                label={t(`chores.recurrences.${r}`)}
                selected={draft.recurrence === r}
                onPress={() => setDraft((d) => ({ ...d!, recurrence: r }))}
                locale={locale}
              />
            ))}
          </ChipGroup>
          <ChipGroup label={t('chores.rotation')} locale={locale}>
            {draft.members.map((m) => (
              <ChoiceChip
                key={m.userId}
                label={m.displayName}
                selected={m.on}
                multiple
                onPress={() =>
                  setDraft((d) => ({
                    ...d!,
                    members: m.on
                      ? d!.members.map((x) => (x.userId === m.userId ? { ...x, on: false } : x))
                      : // Added back: their turn comes last.
                        [...d!.members.filter((x) => x.userId !== m.userId), { ...m, on: true }],
                  }))
                }
                locale={locale}
              />
            ))}
          </ChipGroup>
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {t('chores.rotationHint')}
          </Text>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('chores.firstDue')}</Text>
          <View style={styles.stepper}>
            <Pressable
              style={styles.stepButton}
              onPress={() =>
                setDraft((d) => ({ ...d!, nextDueOn: stepDay(d!.nextDueOn, -1, window) }))
              }
              disabled={draft.nextDueOn <= window.min}
              accessibilityState={{ disabled: draft.nextDueOn <= window.min }}
              accessibilityRole="button"
              accessibilityLabel={t('stay.earlier')}
              testID="chore-earlier"
            >
              <Minus size={22} color={theme.color.text.primary} />
            </Pressable>
            <Text
              style={[textStyle('h3', locale), styles.primary]}
              accessibilityLiveRegion="polite"
              testID="chore-day"
            >
              {day(draft.nextDueOn)}
            </Text>
            <Pressable
              style={styles.stepButton}
              onPress={() =>
                setDraft((d) => ({ ...d!, nextDueOn: stepDay(d!.nextDueOn, 1, window) }))
              }
              disabled={draft.nextDueOn >= window.max}
              accessibilityState={{ disabled: draft.nextDueOn >= window.max }}
              accessibilityRole="button"
              accessibilityLabel={t('stay.later')}
              testID="chore-later"
            >
              <Plus size={22} color={theme.color.text.primary} />
            </Pressable>
          </View>
          <PrimaryButton
            label={t('chores.save')}
            onPress={() => void save()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="chore-save"
          />
          <SecondaryButton
            label={t('chores.cancel')}
            onPress={() => setDraft(null)}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
          />
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  brand: { color: theme.color.brand.primary },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'] },
  card: {
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  actions: { gap: theme.space['2'], marginTop: theme.space['2'] },
  links: { flexDirection: 'row', gap: theme.space['4'] },
  link: { minHeight: 44, justifyContent: 'center' },
  input: {
    minHeight: 48,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    paddingHorizontal: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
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

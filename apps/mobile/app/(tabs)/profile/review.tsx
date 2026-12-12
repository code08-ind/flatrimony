import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import { REVIEW_LIMITS, type ReviewRound } from '@flatrimony/shared';
import { fetchReviewRound, submitConfirmations, writeReference } from '../../../src/stay/api';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { ChoiceChip } from '../../../src/ui/onboarding';
import { Screen } from '../../../src/ui/Screen';

type Verdict = 'confirmed' | 'disputed';

/**
 * Review your flatmates (v1.1; FR-PASS-03, 04; docs/06 §8.12 Passport): for each other member of
 * the round, Yes / No for each habit tag (unanswered is fine) and an optional reference. Double-blind:
 * nobody sees anyone's answers until everyone has submitted or 14 days pass. Answers can be changed
 * until then.
 */
export default function ReviewScreen() {
  const { t, locale } = useT();
  const [round, setRound] = useState<ReviewRound | null | undefined>(undefined);
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const load = useCallback(async () => {
    const res = await fetchReviewRound(locale);
    if (!res.ok) {
      setError('review.error');
      return;
    }
    setError(null);
    setRound(res.data);
    if (res.data) {
      setVerdicts(
        Object.fromEntries(
          res.data.mine.confirmations.map((c) => [`${c.toUserId}:${c.tagId}`, c.verdict]),
        ),
      );
      setRefs(Object.fromEntries(res.data.mine.references.map((r) => [r.toUserId, r.body])));
      setSent(res.data.submitted);
    }
  }, [locale]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const toggle = (key: string, v: Verdict) =>
    setVerdicts((all) => {
      const next = { ...all };
      if (next[key] === v) delete next[key];
      else next[key] = v;
      return next;
    });

  const tooShort = Object.values(refs).some(
    (body) => body.trim().length > 0 && body.trim().length < REVIEW_LIMITS.referenceMinChars,
  );

  const submit = async () => {
    if (!round || tooShort) return;
    setBusy(true);
    try {
      for (const m of round.members) {
        const body = refs[m.userId]?.trim();
        if (!body) continue;
        const res = await writeReference(round.id, m.userId, body);
        if (!res.ok) {
          setError(res.code === 'review.closed' ? 'review.closed' : 'review.error');
          return;
        }
      }
      const res = await submitConfirmations(
        round.id,
        Object.entries(verdicts).map(([key, verdict]) => {
          const [toUserId, tagId] = key.split(':') as [string, string];
          return { toUserId, tagId, verdict };
        }),
      );
      if (!res.ok) {
        setError(res.code === 'review.closed' ? 'review.closed' : 'review.error');
        return;
      }
      setError(null);
      setSent(true);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const revealDate = round ? formatDate(round.revealAt, locale) : '';

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('review.title')}
      </Text>
      {error ? <Notice tone="error" message={t(error)} locale={locale} /> : null}
      {round === undefined && !error ? (
        <ActivityIndicator color={theme.color.brand.primary} />
      ) : null}
      {round === null ? (
        <Text style={[textStyle('body', locale), styles.secondary]} testID="review-none">
          {t('review.none')}
        </Text>
      ) : null}
      {round ? (
        <>
          <Text style={[textStyle('label', locale), styles.brand]}>
            {t(`review.trigger.${round.trigger}`)}
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('review.intro', { date: revealDate })}
          </Text>
          {sent ? (
            <View style={styles.card} testID="review-submitted">
              <Text style={[textStyle('body', locale), styles.primary]}>
                {t('review.submitted', { date: revealDate })}
              </Text>
              {round.waitingFor > 0 ? (
                <Text style={[textStyle('caption', locale), styles.secondary]}>
                  {t('review.waiting', { count: round.waitingFor })}
                </Text>
              ) : null}
            </View>
          ) : null}
          {round.members.map((m) => (
            <View key={m.userId} style={styles.card} testID={`review-member-${m.userId}`}>
              <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
                {t('review.about', { name: m.displayName })}
              </Text>
              {round.tags.map((tag) => {
                const key = `${m.userId}:${tag.id}`;
                return (
                  <View
                    key={tag.id}
                    style={styles.tagRow}
                    accessibilityRole="radiogroup"
                    accessibilityLabel={tag.label}
                    testID={`review-${m.userId}-${tag.id}`}
                  >
                    <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
                      {tag.label}
                    </Text>
                    <ChoiceChip
                      label={t('review.yes')}
                      selected={verdicts[key] === 'confirmed'}
                      onPress={() => toggle(key, 'confirmed')}
                      locale={locale}
                    />
                    <ChoiceChip
                      label={t('review.no')}
                      selected={verdicts[key] === 'disputed'}
                      onPress={() => toggle(key, 'disputed')}
                      locale={locale}
                    />
                  </View>
                );
              })}
              <Text style={[textStyle('label', locale), styles.secondary]}>
                {t('review.referenceLabel', { name: m.displayName })}
              </Text>
              <TextInput
                style={[textStyle('body', locale), styles.input]}
                value={refs[m.userId] ?? ''}
                onChangeText={(v) => setRefs((all) => ({ ...all, [m.userId]: v }))}
                multiline
                maxLength={REVIEW_LIMITS.referenceMaxChars}
                accessibilityLabel={t('review.referenceLabel', { name: m.displayName })}
                testID={`review-reference-${m.userId}`}
              />
              <Text style={[textStyle('caption', locale), styles.secondary]}>
                {t('review.referenceHint', { name: m.displayName })}
              </Text>
            </View>
          ))}
          {tooShort ? (
            <Notice tone="error" message={t('review.referenceShort')} locale={locale} />
          ) : null}
          <PrimaryButton
            label={t('review.submit')}
            onPress={() => void submit()}
            disabled={busy || tooShort}
            locale={locale}
            trailingArrow={false}
            testID="review-submit"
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
  card: {
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  tagRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'], minHeight: 48 },
  input: {
    minHeight: 96,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    padding: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
    textAlignVertical: 'top',
  },
});

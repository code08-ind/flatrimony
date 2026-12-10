import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { MessageKey } from '@flatrimony/i18n';
import {
  HOUSE_RULES,
  HOUSE_RULE_QUESTIONS,
  HouseRulesAnswers,
  type HouseRuleQuestion,
  type HouseRules,
} from '@flatrimony/shared';
import { compareHouseRules, fetchHouseRules, saveHouseRules } from '../../src/chat/houseRules';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { BackButton, PrimaryButton } from '../../src/ui/buttons';
import { Check } from '../../src/ui/icons';
import { Notice } from '../../src/ui/Notice';
import { ChipGroup, ChoiceChip } from '../../src/ui/onboarding';
import { Screen } from '../../src/ui/Screen';

type Draft = Partial<Record<HouseRuleQuestion, string>>;

/**
 * The house-rules quiz of a match (FR-CHAT-09), opened from its chat: five questions both members
 * answer; once both have, the answers side by side with what agrees. The other member's answers
 * are shown only after the caller's own are saved (the API keeps them back until then).
 */
export default function HouseRulesScreen() {
  const { t, locale } = useT();
  const { matchId, name } = useLocalSearchParams<{ matchId: string; name?: string }>();
  const other = name ?? '';
  const [quiz, setQuiz] = useState<HouseRules | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);

  useEffect(() => {
    let live = true;
    void fetchHouseRules(matchId).then((r) => {
      if (!live) return;
      if (!r.ok) return setStatus('error');
      setQuiz(r.data);
      setDraft(r.data.mine ?? {});
      setStatus('ready');
    });
    return () => {
      live = false;
    };
  }, [matchId]);

  const answers = HouseRulesAnswers.safeParse(draft);
  const save = async () => {
    if (!answers.success || busy) return;
    setBusy(true);
    setNotice(null);
    const r = await saveHouseRules(matchId, answers.data);
    setBusy(false);
    if (!r.ok) return setNotice({ tone: 'error', key: 'houseRules.error' });
    setQuiz(r.data);
    setNotice({ tone: 'info', key: 'houseRules.saved' });
  };

  const option = (key: string) => t(`houseRules.options.${key}` as MessageKey);
  const compared = quiz?.mine && quiz.theirs ? compareHouseRules(quiz.mine, quiz.theirs) : null;

  return (
    <Screen
      footer={
        status === 'ready' ? (
          <PrimaryButton
            testID="house-rules-save"
            label={t('houseRules.save')}
            onPress={() => void save()}
            busy={busy}
            disabled={!answers.success}
            locale={locale}
            trailingArrow={false}
          />
        ) : undefined
      }
    >
      <BackButton label={t('chat.back')} onPress={() => router.back()} />
      <Text style={[textStyle('h1', locale), styles.primary]} accessibilityRole="header">
        {t('houseRules.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.muted]}>
        {t('houseRules.intro', { name: other })}
      </Text>
      {status === 'loading' ? (
        <ActivityIndicator color={theme.color.brand.primary} />
      ) : status === 'error' ? (
        <Notice tone="error" locale={locale} message={t('houseRules.loadError')} />
      ) : (
        <>
          {notice ? <Notice tone={notice.tone} locale={locale} message={t(notice.key)} /> : null}

          {compared ? (
            <View style={styles.card} testID="house-rules-compare">
              <Text style={[textStyle('h2', locale), styles.primary]}>
                {t('houseRules.compare', { name: other })}
              </Text>
              <Text style={[textStyle('label', locale), styles.primary]}>
                {t('houseRules.sameCount', { count: compared.sameCount })}
              </Text>
              {compared.rows.map((row) => (
                <View key={row.question} style={styles.compareRow}>
                  <View style={styles.compareHead}>
                    <Text style={[textStyle('label', locale), styles.primary]}>
                      {t(`houseRules.questions.${row.question}` as MessageKey)}
                    </Text>
                    <View style={styles.status}>
                      {row.same ? (
                        <Check size={16} color={theme.semantic.status.verified.fg} weight="bold" />
                      ) : null}
                      <Text style={[textStyle('caption', locale), styles.muted]}>
                        {row.same ? t('houseRules.same') : t('houseRules.differ')}
                      </Text>
                    </View>
                  </View>
                  <Text style={[textStyle('body', locale), styles.muted]}>
                    {t('houseRules.you')}: {option(row.mine)} · {other}: {option(row.theirs)}
                  </Text>
                </View>
              ))}
            </View>
          ) : quiz?.mine ? (
            <Notice
              tone="info"
              locale={locale}
              message={t('houseRules.waiting', { name: other })}
            />
          ) : quiz?.theirsAnswered ? (
            <Notice
              tone="info"
              locale={locale}
              message={t('houseRules.theirsHidden', { name: other })}
            />
          ) : null}

          {HOUSE_RULE_QUESTIONS.map((q) => (
            <ChipGroup key={q} label={t(`houseRules.questions.${q}` as MessageKey)} locale={locale}>
              {HOUSE_RULES[q].map((value) => (
                <ChoiceChip
                  key={value}
                  label={option(value)}
                  selected={draft[q] === value}
                  onPress={() => setDraft((d) => ({ ...d, [q]: value }))}
                  locale={locale}
                />
              ))}
            </ChipGroup>
          ))}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
  card: {
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.layout.cardPadding,
    gap: theme.space['3'],
    ...theme.elevation['1'],
  },
  compareRow: { gap: theme.space['1'] },
  compareHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', gap: theme.space['1'] },
});

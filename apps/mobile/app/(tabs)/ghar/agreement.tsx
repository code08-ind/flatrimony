import { useCallback, useState } from 'react';
import { wholeNumberTyped } from '@flatrimony/client';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, formatINR, type MessageKey } from '@flatrimony/i18n';
import {
  AGREEMENT_LIMITS,
  AgreementTerms,
  HOUSE_RULES,
  HOUSE_RULE_QUESTIONS,
  type HouseAgreement,
  type HouseRuleQuestion,
  type Stay,
} from '@flatrimony/shared';
import { useMe } from '../../../src/me';
import { fetchAgreements, signAgreement, writeAgreement } from '../../../src/stay/api';
import { refreshStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { ChipGroup, ChoiceChip } from '../../../src/ui/onboarding';
import { Screen } from '../../../src/ui/Screen';

type Draft = Partial<Record<HouseRuleQuestion, string>> & { noticeDays: string; notes: string };

const names = (people: { displayName: string }[]) => people.map((p) => p.displayName).join(', ');

/**
 * House agreement (v1.2; FR-HOME-04; docs/06 §8.14): how the members live together — quiet hours,
 * guests, cleaning, bills, groceries, notice before moving out, and the deposit shares — signed in
 * the app by everyone living there. A change is a new version that everyone signs again; earlier
 * versions stay readable.
 */
export default function AgreementScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const [stay, setStay] = useState<Stay | null>(null);
  const [versions, setVersions] = useState<HouseAgreement[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const s = await refreshStay();
    setStay(s);
    if (!s) return;
    const res = await fetchAgreements(s.id);
    if (res.ok) setVersions(res.data.data);
    else setNotice({ tone: 'error', key: 'agreement.error' });
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const latest = versions?.[0];
  const option = (v: string) => t(`houseRules.options.${v}` as MessageKey);

  const edit = () =>
    setDraft(
      latest
        ? { ...latest.terms, noticeDays: String(latest.terms.noticeDays) }
        : { noticeDays: '30', notes: '' },
    );

  const save = async () => {
    if (!stay || !draft || busy) return;
    const terms = AgreementTerms.safeParse({
      ...draft,
      noticeDays: wholeNumberTyped(draft.noticeDays),
    });
    if (!terms.success) return setNotice({ tone: 'error', key: 'agreement.invalid' });
    setBusy(true);
    try {
      const res = await writeAgreement(stay.id, terms.data);
      if (!res.ok) return setNotice({ tone: 'error', key: 'agreement.error' });
      setDraft(null);
      setNotice(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const sign = async () => {
    if (!latest || busy) return;
    setBusy(true);
    try {
      const res = await signAgreement(latest.id);
      if (res.ok) {
        setNotice(null);
        setVersions((v) => (v ? [res.data, ...v.slice(1)] : v));
      } else if (res.code === 'agreement.superseded') {
        setNotice({ tone: 'info', key: 'agreement.superseded' });
        await load();
      } else setNotice({ tone: 'error', key: 'agreement.error' });
    } finally {
      setBusy(false);
    }
  };

  const canWrite =
    stay?.status === 'active' && !!stay.members.find((m) => m.userId === me?.id && !m.leftOn);
  const mustSign = !!latest?.waitingFor.some((w) => w.userId === me?.id);

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/ghar'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('agreement.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('agreement.intro')}</Text>
      {notice ? <Notice tone={notice.tone} message={t(notice.key)} locale={locale} /> : null}
      {versions === null && !notice ? (
        <ActivityIndicator color={theme.color.brand.primary} />
      ) : null}

      {versions && !draft && !latest ? (
        <Text style={[textStyle('body', locale), styles.primary]} testID="agreement-none">
          {t('agreement.none')}
        </Text>
      ) : null}

      {latest && !draft ? (
        <View style={styles.card} testID="agreement-latest">
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('agreement.version', { version: latest.version })}
          </Text>
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {t('agreement.writtenOn', { date: formatDate(latest.createdAt, locale) })}
          </Text>
          {HOUSE_RULE_QUESTIONS.map((q) => (
            <Term
              key={q}
              label={t(`houseRules.questions.${q}` as MessageKey)}
              value={option(latest.terms[q])}
              locale={locale}
            />
          ))}
          <Term
            label={t('agreement.noticeDays')}
            value={t('agreement.noticeValue', { count: latest.terms.noticeDays })}
            locale={locale}
          />
          {latest.terms.notes ? (
            <Term label={t('agreement.notes')} value={latest.terms.notes} locale={locale} />
          ) : null}
          <Term
            label={t('agreement.deposits')}
            value={
              latest.deposits.length
                ? latest.deposits
                    .map((d) => `${d.displayName}: ${formatINR(d.amountInr, locale)}`)
                    .join('\n')
                : t('agreement.depositsNone')
            }
            locale={locale}
          />
          <Text style={[textStyle('body', locale), styles.primary]} testID="agreement-signed-by">
            {t('agreement.signedBy', { names: names(latest.signatures) })}
          </Text>
          <Text
            style={[textStyle('label', locale), latest.allSigned ? styles.brand : styles.secondary]}
            testID="agreement-status"
          >
            {latest.allSigned
              ? t('agreement.allSigned')
              : t('agreement.waitingFor', { names: names(latest.waitingFor) })}
          </Text>
        </View>
      ) : null}

      {mustSign && !draft && canWrite ? (
        <PrimaryButton
          label={t('agreement.sign')}
          onPress={() => void sign()}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="agreement-sign"
        />
      ) : null}
      {versions && !draft && canWrite ? (
        <SecondaryButton
          label={latest ? t('agreement.change') : t('agreement.write')}
          onPress={edit}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="agreement-edit"
        />
      ) : null}

      {draft ? (
        <>
          {HOUSE_RULE_QUESTIONS.map((q) => (
            <ChipGroup key={q} label={t(`houseRules.questions.${q}` as MessageKey)} locale={locale}>
              {HOUSE_RULES[q].map((value) => (
                <ChoiceChip
                  key={value}
                  label={option(value)}
                  selected={draft[q] === value}
                  onPress={() => setDraft((d) => ({ ...d!, [q]: value }))}
                  locale={locale}
                />
              ))}
            </ChipGroup>
          ))}
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('agreement.noticeDays')}
          </Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={draft.noticeDays}
            onChangeText={(v) => setDraft((d) => ({ ...d!, noticeDays: v }))}
            keyboardType="number-pad"
            maxLength={2}
            accessibilityLabel={t('agreement.noticeDays')}
            testID="agreement-notice"
          />
          <Text style={[textStyle('label', locale), styles.primary]}>{t('agreement.notes')}</Text>
          <TextInput
            style={[textStyle('body', locale), styles.input, styles.notes]}
            value={draft.notes}
            onChangeText={(v) => setDraft((d) => ({ ...d!, notes: v }))}
            multiline
            maxLength={AGREEMENT_LIMITS.notesMaxChars}
            placeholder={t('agreement.notesPlaceholder')}
            placeholderTextColor={theme.color.text.secondary}
            accessibilityLabel={t('agreement.notes')}
            testID="agreement-notes"
          />
          <PrimaryButton
            label={t('agreement.save')}
            onPress={() => void save()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="agreement-save"
          />
          <SecondaryButton
            label={t('agreement.cancel')}
            onPress={() => setDraft(null)}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
          />
        </>
      ) : null}

      {versions && versions.length > 1 && !draft ? (
        <View style={styles.earlier} testID="agreement-earlier">
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('agreement.earlier')}
          </Text>
          {versions.slice(1).map((v) => (
            <Text key={v.id} style={[textStyle('body', locale), styles.secondary]}>
              {t('agreement.version', { version: v.version })} ·{' '}
              {t('agreement.signedBy', { names: names(v.signatures) })}
            </Text>
          ))}
        </View>
      ) : null}
    </Screen>
  );
}

function Term({
  label,
  value,
  locale,
}: {
  label: string;
  value: string;
  locale: Parameters<typeof textStyle>[1];
}) {
  return (
    <View style={styles.term}>
      <Text style={[textStyle('caption', locale), styles.secondary]}>{label}</Text>
      <Text style={[textStyle('body', locale), styles.primary]}>{value}</Text>
    </View>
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
  term: { gap: theme.space['1'] },
  earlier: { gap: theme.space['2'] },
  input: {
    minHeight: 48,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    paddingHorizontal: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
  notes: { minHeight: 96, paddingVertical: theme.space['3'], textAlignVertical: 'top' },
});

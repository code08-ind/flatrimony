import { useCallback, useState } from 'react';
import { wholeNumberTyped } from '@flatrimony/client';
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatINR, type MessageKey } from '@flatrimony/i18n';
import { DEPOSIT_LIMITS, type DepositShares, type Stay } from '@flatrimony/shared';
import { useMe } from '../../../src/me';
import { acknowledgeDeposit, fetchDeposits, putDeposits } from '../../../src/stay/api';
import { refreshStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

type Draft = Record<string, { amount: string; paidTo: string }>;

/**
 * Deposits (v1.1; FR-MOVE-03; docs/06 §8.14): what each member paid as deposit and to whom, recorded
 * by one member and confirmed by each for their own share. No bank or card details, ever.
 */
export default function DepositsScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const [stay, setStay] = useState<Stay | null>(null);
  const [shares, setShares] = useState<DepositShares | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);

  const living = stay?.members.filter((m) => !m.leftOn) ?? [];

  const load = useCallback(async () => {
    const s = await refreshStay();
    setStay(s);
    if (!s) return;
    const res = await fetchDeposits(s.id);
    if (res.ok) setShares(res.data);
    else setError('deposits.error');
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const edit = () =>
    setDraft(
      Object.fromEntries(
        living.map((m) => {
          const s = shares?.data.find((x) => x.userId === m.userId);
          return [m.userId, { amount: s ? String(s.amountInr) : '', paidTo: s?.paidTo ?? '' }];
        }),
      ),
    );

  const save = async () => {
    if (!stay || !draft) return;
    const list = living.map((m) => ({
      userId: m.userId,
      amountInr: wholeNumberTyped(draft[m.userId]?.amount ?? ''),
      paidTo: draft[m.userId]?.paidTo.trim() ?? '',
    }));
    if (
      list.some(
        (x) =>
          !Number.isFinite(x.amountInr) || x.amountInr > DEPOSIT_LIMITS.maxAmountInr || !x.paidTo,
      )
    )
      return setError('deposits.invalid');
    setBusy(true);
    try {
      const res = await putDeposits(stay.id, list);
      if (res.ok) {
        setShares(res.data);
        setDraft(null);
        setError(null);
        setNotice('deposits.saved');
      } else setError('deposits.error');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!stay) return;
    setBusy(true);
    try {
      const res = await acknowledgeDeposit(stay.id);
      if (res.ok) setShares(res.data);
      else setError('deposits.error');
    } finally {
      setBusy(false);
    }
  };

  const mine = shares?.data.find((s) => s.userId === me?.id);

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/ghar'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('deposits.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('deposits.intro')}</Text>
      {error ? <Notice tone="error" message={t(error)} locale={locale} /> : null}
      {notice && !error ? <Notice tone="info" message={t(notice)} locale={locale} /> : null}
      {shares === null && !error ? <ActivityIndicator color={theme.color.brand.primary} /> : null}

      {shares && !draft && shares.data.length === 0 ? (
        <Text style={[textStyle('body', locale), styles.secondary]} testID="deposits-none">
          {t('deposits.none')}
        </Text>
      ) : null}
      {shares && !draft
        ? shares.data.map((s) => (
            <View key={s.userId} style={styles.card} testID={`deposit-${s.userId}`}>
              <Text style={[textStyle('label', locale), styles.primary]}>{s.displayName}</Text>
              <Text style={[textStyle('h3', locale), styles.primary]}>
                {formatINR(s.amountInr, locale)}
              </Text>
              <Text style={[textStyle('body', locale), styles.secondary]}>
                {t('deposits.paidTo')}: {s.paidTo}
              </Text>
              <Text
                style={[
                  textStyle('caption', locale),
                  s.acknowledged ? styles.brand : styles.secondary,
                ]}
              >
                {s.acknowledged ? t('deposits.confirmed') : t('deposits.notConfirmed')}
              </Text>
            </View>
          ))
        : null}

      {shares && !draft && mine && !mine.acknowledged ? (
        <PrimaryButton
          label={t('deposits.confirm')}
          onPress={() => void confirm()}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="deposit-confirm"
        />
      ) : null}
      {shares && !draft && stay?.status === 'active' ? (
        <SecondaryButton
          label={t(shares.data.length ? 'deposits.edit' : 'deposits.add')}
          onPress={edit}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="deposit-edit"
        />
      ) : null}

      {draft
        ? living.map((m) => (
            <View key={m.userId} style={styles.card} testID={`deposit-form-${m.userId}`}>
              <Text style={[textStyle('label', locale), styles.primary]}>{m.displayName}</Text>
              <Text style={[textStyle('caption', locale), styles.secondary]}>
                {t('deposits.amount')}
              </Text>
              <TextInput
                style={[textStyle('body', locale), styles.input]}
                value={draft[m.userId]?.amount ?? ''}
                onChangeText={(v) =>
                  setDraft((d) => ({ ...d!, [m.userId]: { ...d![m.userId]!, amount: v } }))
                }
                keyboardType="number-pad"
                accessibilityLabel={`${t('deposits.amount')}, ${m.displayName}`}
                testID={`deposit-amount-${m.userId}`}
              />
              <Text style={[textStyle('caption', locale), styles.secondary]}>
                {t('deposits.paidTo')}
              </Text>
              <TextInput
                style={[textStyle('body', locale), styles.input]}
                value={draft[m.userId]?.paidTo ?? ''}
                onChangeText={(v) =>
                  setDraft((d) => ({ ...d!, [m.userId]: { ...d![m.userId]!, paidTo: v } }))
                }
                maxLength={DEPOSIT_LIMITS.paidToMaxChars}
                placeholder={t('deposits.paidToPlaceholder')}
                placeholderTextColor={theme.color.text.secondary}
                accessibilityLabel={`${t('deposits.paidTo')}, ${m.displayName}`}
                testID={`deposit-paid-to-${m.userId}`}
              />
            </View>
          ))
        : null}
      {draft ? (
        <PrimaryButton
          label={t('deposits.save')}
          onPress={() => void save()}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="deposit-save"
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
    gap: theme.space['1'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  input: {
    minHeight: 48,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
});

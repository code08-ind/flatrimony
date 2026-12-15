import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatDate, formatPaise, type MessageKey } from '@flatrimony/i18n';
import { BILL_LIMITS, equalShares, UpiVpa, type Bill, type Stay } from '@flatrimony/shared';
import { useMe } from '../../../src/me';
import {
  addBill,
  fetchBills,
  fetchUpiId,
  fetchUpiLink,
  removeUpiId,
  saveUpiId,
  settleShare,
} from '../../../src/stay/api';
import { addDays, dayAsDate, istToday, stepDay } from '../../../src/stay/dates';
import { parseRupees, rupeesText } from '../../../src/stay/money';
import { refreshStay } from '../../../src/stay/status';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { Minus, Plus } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';
import { ChipGroup, ChoiceChip } from '../../../src/ui/onboarding';
import { Screen } from '../../../src/ui/Screen';

interface Draft {
  title: string;
  amount: string;
  paidBy: string;
  custom: boolean;
  /** Custom split: each member's share as typed. */
  shares: Record<string, string>;
  dueOn: string | null;
}

type Shown = { tone: 'info' | 'error'; key: MessageKey; params?: Record<string, string> };

/**
 * Bills (v1.2; FR-HOME-02; docs/06 §8.14): what someone paid for the home, split equally or by
 * amounts. A debtor pays their share through a UPI link to the payer's UPI ID (any UPI app), then
 * marks it paid; the payer can mark it received. Each member saves their own UPI ID here.
 */
export default function BillsScreen() {
  const { t, locale } = useT();
  const { me } = useMe();
  const [stay, setStay] = useState<Stay | null>(null);
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [totals, setTotals] = useState({ owe: 0, owed: 0 });
  const [upi, setUpi] = useState<{ saved: string | null; text: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);

  const today = istToday();
  const window = { min: addDays(today, -30), max: addDays(today, 90) };
  const living = stay?.members.filter((m) => !m.leftOn) ?? [];
  const canWrite = stay?.status === 'active' && living.some((m) => m.userId === me?.id);
  const money = (paise: number) => formatPaise(paise, locale);

  const load = useCallback(async () => {
    const s = await refreshStay();
    setStay(s);
    if (!s) return;
    const [res, mine] = await Promise.all([fetchBills(s.id), fetchUpiId()]);
    if (res.ok) {
      setBills(res.data.data);
      setTotals({ owe: res.data.youOwePaise, owed: res.data.owedToYouPaise });
    } else setNotice({ tone: 'error', key: 'bills.error' });
    if (mine.ok) setUpi({ saved: mine.data, text: mine.data ?? '' });
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (work: () => Promise<{ ok: boolean }>, done?: Shown) => {
    if (busy) return false;
    setBusy(true);
    try {
      const res = await work();
      setNotice(res.ok ? (done ?? null) : { tone: 'error', key: 'bills.error' });
      await load();
      return res.ok;
    } finally {
      setBusy(false);
    }
  };

  const startDraft = () =>
    setDraft({
      title: '',
      amount: '',
      paidBy: me?.id ?? '',
      custom: false,
      shares: {},
      dueOn: null,
    });

  const splitEvenly = (d: Draft): Record<string, string> => {
    const paise = parseRupees(d.amount);
    if (!paise) return {};
    const amounts = equalShares(paise, living.length);
    return Object.fromEntries(living.map((m, i) => [m.userId, rupeesText(amounts[i]!)]));
  };

  const save = async () => {
    if (!stay || !draft) return;
    const amountPaise = parseRupees(draft.amount);
    const title = draft.title.trim();
    if (!title || !amountPaise || !draft.paidBy)
      return setNotice({ tone: 'error', key: 'bills.invalid' });
    let split: 'equal' | { userId: string; amountPaise: number }[] = 'equal';
    if (draft.custom) {
      split = living.map((m) => ({
        userId: m.userId,
        amountPaise: draft.shares[m.userId]?.trim()
          ? (parseRupees(draft.shares[m.userId]!) ?? -1)
          : 0,
      }));
      if (
        split.some((s) => s.amountPaise < 0) ||
        split.reduce((n, s) => n + s.amountPaise, 0) !== amountPaise
      )
        return setNotice({
          tone: 'error',
          key: 'bills.customInvalid',
          params: { amount: money(amountPaise) },
        });
    }
    const ok = await run(() =>
      addBill(stay.id, { title, amountPaise, paidBy: draft.paidBy, dueOn: draft.dueOn, split }),
    );
    if (ok) setDraft(null);
  };

  const pay = async (b: Bill, shareId: string) => {
    const payer = b.paidBy?.displayName ?? '';
    const res = await fetchUpiLink(shareId);
    if (!res.ok) {
      if (res.code === 'bill.no_upi')
        return setNotice({ tone: 'info', key: 'bills.noUpi', params: { name: payer } });
      setNotice({ tone: 'error', key: 'bills.error' });
      return void load();
    }
    try {
      await Linking.openURL(res.data);
    } catch {
      setNotice({ tone: 'info', key: 'bills.upiFailed', params: { name: payer } });
    }
  };

  const saveUpi = async () => {
    if (!upi) return;
    const vpa = UpiVpa.safeParse(upi.text);
    if (!vpa.success) return setNotice({ tone: 'error', key: 'bills.upiInvalid' });
    await run(() => saveUpiId(vpa.data), { tone: 'info', key: 'bills.upiSaved' });
  };

  // One primary button a screen (docs/06 §3.3): the first share the member can pay.
  const firstPayable = bills?.flatMap((b) =>
    b.paidBy && b.paidBy.userId !== me?.id
      ? b.shares.filter((s) => s.userId === me?.id && s.status === 'pending')
      : [],
  )[0]?.id;

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/ghar'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('bills.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('bills.intro')}</Text>
      {notice ? (
        <Notice tone={notice.tone} message={t(notice.key, notice.params)} locale={locale} />
      ) : null}
      {bills === null && !notice ? <ActivityIndicator color={theme.color.brand.primary} /> : null}

      {bills && !draft ? (
        <View style={[styles.card, styles.totals]} testID="bills-totals">
          <View style={styles.total}>
            <Text style={[textStyle('caption', locale), styles.secondary]}>
              {t('bills.youOwe')}
            </Text>
            <Text style={[textStyle('h2', locale), styles.primary]} testID="bills-owe">
              {money(totals.owe)}
            </Text>
          </View>
          <View style={styles.total}>
            <Text style={[textStyle('caption', locale), styles.secondary]}>
              {t('bills.owedToYou')}
            </Text>
            <Text style={[textStyle('h2', locale), styles.primary]} testID="bills-owed">
              {money(totals.owed)}
            </Text>
          </View>
        </View>
      ) : null}

      {bills && !draft && bills.length === 0 ? (
        <Text style={[textStyle('body', locale), styles.primary]} testID="bills-none">
          {t('bills.none')}
        </Text>
      ) : null}

      {bills && !draft && canWrite ? (
        <SecondaryButton
          label={t('bills.add')}
          onPress={startDraft}
          disabled={busy}
          locale={locale}
          trailingArrow={false}
          testID="bill-add"
        />
      ) : null}

      {bills && !draft
        ? bills.map((b) => {
            const payerIsMe = b.paidBy?.userId === me?.id;
            return (
              <View key={b.id} style={styles.card} testID={`bill-${b.title}`}>
                <View style={styles.row}>
                  <Text
                    style={[textStyle('h3', locale), styles.primary, styles.flex]}
                    accessibilityRole="header"
                  >
                    {b.title}
                  </Text>
                  <Text style={[textStyle('h3', locale), styles.primary]}>
                    {money(b.amountPaise)}
                  </Text>
                </View>
                <Text style={[textStyle('caption', locale), styles.secondary]}>
                  {b.paidBy
                    ? t('bills.paidByLine', {
                        name: payerIsMe ? t('bills.you') : b.paidBy.displayName,
                        amount: money(b.amountPaise),
                      })
                    : t('bills.paidByGone', { amount: money(b.amountPaise) })}
                  {b.dueOn
                    ? ` · ${t('bills.dueOn', { date: formatDate(dayAsDate(b.dueOn), locale) })}`
                    : ''}
                </Text>
                {b.shares.map((s) => {
                  const mine = s.userId === me?.id;
                  const pending = s.status === 'pending';
                  const PayButton = s.id === firstPayable ? PrimaryButton : SecondaryButton;
                  return (
                    <View key={s.id} style={styles.share} testID={`share-${s.displayName}`}>
                      <View style={styles.row}>
                        <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
                          {mine ? t('bills.you') : s.displayName}
                        </Text>
                        <Text style={[textStyle('body', locale), styles.primary]}>
                          {money(s.amountPaise)}
                        </Text>
                        <Text
                          style={[
                            textStyle('caption', locale),
                            pending ? styles.secondary : styles.brand,
                            styles.status,
                          ]}
                          testID="share-status"
                        >
                          {pending ? t('bills.pending') : t('bills.settled')}
                        </Text>
                      </View>
                      {mine && pending && b.paidBy && !payerIsMe && canWrite ? (
                        <View style={styles.actions}>
                          <PayButton
                            label={t('bills.payUpi', { amount: money(s.amountPaise) })}
                            onPress={() => void pay(b, s.id)}
                            disabled={busy}
                            locale={locale}
                            trailingArrow={false}
                            testID="share-pay"
                          />
                          <Pressable
                            onPress={() => void run(() => settleShare(s.id))}
                            accessibilityRole="button"
                            style={styles.link}
                            testID="share-paid"
                          >
                            <Text style={[textStyle('label', locale), styles.brand]}>
                              {t('bills.markPaid')}
                            </Text>
                          </Pressable>
                        </View>
                      ) : null}
                      {payerIsMe && !mine && pending && canWrite ? (
                        <Pressable
                          onPress={() => void run(() => settleShare(s.id))}
                          accessibilityRole="button"
                          accessibilityLabel={`${t('bills.markReceived')}: ${s.displayName}`}
                          style={styles.link}
                          testID="share-received"
                        >
                          <Text style={[textStyle('label', locale), styles.brand]}>
                            {t('bills.markReceived')}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            );
          })
        : null}

      {draft ? (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('bills.billTitle')}</Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={draft.title}
            onChangeText={(v) => setDraft((d) => ({ ...d!, title: v }))}
            maxLength={BILL_LIMITS.titleMaxChars}
            placeholder={t('bills.titlePlaceholder')}
            placeholderTextColor={theme.color.text.secondary}
            accessibilityLabel={t('bills.billTitle')}
            testID="bill-title"
          />
          <Text style={[textStyle('label', locale), styles.primary]}>{t('bills.amount')}</Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={draft.amount}
            onChangeText={(v) => setDraft((d) => ({ ...d!, amount: v }))}
            keyboardType="decimal-pad"
            accessibilityLabel={t('bills.amount')}
            testID="bill-amount"
          />
          <ChipGroup label={t('bills.paidBy')} locale={locale}>
            {living.map((m) => (
              <ChoiceChip
                key={m.userId}
                label={m.userId === me?.id ? t('bills.you') : m.displayName}
                selected={draft.paidBy === m.userId}
                onPress={() => setDraft((d) => ({ ...d!, paidBy: m.userId }))}
                locale={locale}
              />
            ))}
          </ChipGroup>
          <ChipGroup label={t('bills.split')} locale={locale}>
            <ChoiceChip
              label={t('bills.splitEqual')}
              selected={!draft.custom}
              onPress={() => setDraft((d) => ({ ...d!, custom: false }))}
              locale={locale}
            />
            <ChoiceChip
              label={t('bills.splitCustom')}
              selected={draft.custom}
              onPress={() => setDraft((d) => ({ ...d!, custom: true, shares: splitEvenly(d!) }))}
              locale={locale}
            />
          </ChipGroup>
          {draft.custom
            ? living.map((m) => {
                const name = m.userId === me?.id ? t('bills.you') : m.displayName;
                return (
                  <View key={m.userId} style={styles.share}>
                    <Text style={[textStyle('caption', locale), styles.secondary]}>
                      {t('bills.shareOf', { name })}
                    </Text>
                    <TextInput
                      style={[textStyle('body', locale), styles.input]}
                      value={draft.shares[m.userId] ?? ''}
                      onChangeText={(v) =>
                        setDraft((d) => ({ ...d!, shares: { ...d!.shares, [m.userId]: v } }))
                      }
                      keyboardType="decimal-pad"
                      accessibilityLabel={t('bills.shareOf', { name })}
                      testID={`bill-share-${m.userId}`}
                    />
                  </View>
                );
              })
            : null}
          <ChipGroup label={t('bills.dueLabel')} locale={locale}>
            <ChoiceChip
              label={t('bills.hasDue')}
              selected={draft.dueOn !== null}
              multiple
              onPress={() => setDraft((d) => ({ ...d!, dueOn: d!.dueOn === null ? today : null }))}
              locale={locale}
            />
          </ChipGroup>
          {draft.dueOn !== null ? (
            <View style={styles.stepper}>
              <Pressable
                style={styles.stepButton}
                onPress={() => setDraft((d) => ({ ...d!, dueOn: stepDay(d!.dueOn!, -1, window) }))}
                accessibilityRole="button"
                accessibilityLabel={t('stay.earlier')}
              >
                <Minus size={22} color={theme.color.text.primary} />
              </Pressable>
              <Text
                style={[textStyle('h3', locale), styles.primary]}
                accessibilityLiveRegion="polite"
              >
                {formatDate(dayAsDate(draft.dueOn), locale)}
              </Text>
              <Pressable
                style={styles.stepButton}
                onPress={() => setDraft((d) => ({ ...d!, dueOn: stepDay(d!.dueOn!, 1, window) }))}
                accessibilityRole="button"
                accessibilityLabel={t('stay.later')}
              >
                <Plus size={22} color={theme.color.text.primary} />
              </Pressable>
            </View>
          ) : null}
          <PrimaryButton
            label={t('bills.save')}
            onPress={() => void save()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
            testID="bill-save"
          />
          <SecondaryButton
            label={t('bills.cancel')}
            onPress={() => setDraft(null)}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
          />
        </>
      ) : null}

      {upi && !draft ? (
        <View style={styles.card} testID="upi-card">
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('bills.upiTitle')}
          </Text>
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {t('bills.upiIntro')}
          </Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={upi.text}
            onChangeText={(v) => setUpi((u) => ({ ...u!, text: v }))}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            placeholder={t('bills.upiPlaceholder')}
            placeholderTextColor={theme.color.text.secondary}
            accessibilityLabel={t('bills.upiTitle')}
            testID="upi-input"
          />
          <View style={styles.row}>
            <Pressable
              onPress={() => void saveUpi()}
              disabled={busy || upi.text.trim() === (upi.saved ?? '')}
              accessibilityRole="button"
              style={styles.link}
              testID="upi-save"
            >
              <Text style={[textStyle('label', locale), styles.brand]}>{t('bills.upiSave')}</Text>
            </Pressable>
            {upi.saved ? (
              <Pressable
                onPress={() => void run(() => removeUpiId())}
                disabled={busy}
                accessibilityRole="button"
                style={styles.link}
                testID="upi-remove"
              >
                <Text style={[textStyle('label', locale), styles.secondary]}>
                  {t('bills.upiRemove')}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  brand: { color: theme.color.brand.primary },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'] },
  card: {
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  totals: { flexDirection: 'row', gap: theme.space['4'] },
  total: { flex: 1, gap: theme.space['1'] },
  share: { gap: theme.space['1'], paddingTop: theme.space['1'] },
  status: { minWidth: 64, textAlign: 'right' },
  actions: { gap: theme.space['1'] },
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

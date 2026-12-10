import { useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  displayE164,
  fetchWithTimeout,
  isValidMobile,
  requestErrorKey,
  requestOtp,
  sanitiseNational,
  toE164,
  verifyErrorKey,
  verifyOtp,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { api, problemCode } from '../api';
import { config } from '../config';
import { getDeviceId } from '../device';
import { supabase } from '../supabase';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton, SecondaryButton } from '../ui/buttons';
import { Notice } from '../ui/Notice';

type Step = 'idle' | 'old' | 'oldCode' | 'new' | 'newCode' | 'done';

/**
 * Change the phone number (FR-AUTH-03; docs/05 §2): a code on BOTH numbers. The current number
 * first (a new sign-in code; the API then grants the change for the new number for 10 minutes),
 * then Supabase Auth texts the new number and checks that code. The Send SMS hook refuses a code
 * to a new number without the grant, so the first step cannot be skipped.
 */
export function ChangePhone({ phone }: { phone: string | null }) {
  const { t, locale } = useT();
  const [step, setStep] = useState<Step>('idle');
  const [code, setCode] = useState('');
  const [digits, setDigits] = useState('');
  const [changedTo, setChangedTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const shown = changedTo ?? phone;

  const reset = () => {
    setStep('idle');
    setCode('');
    setDigits('');
    setError(null);
  };
  const fail = (key: MessageKey) => {
    setBusy(false);
    setError(key);
  };

  /** Step 1: a code to the current number (a fresh sign-in). */
  const sendOld = async () => {
    if (!phone || !supabase) return;
    setBusy(true);
    setError(null);
    const r = await requestOtp(
      {
        auth: supabase.auth,
        fetch: (url, init) => fetchWithTimeout(url, init),
        apiUrl: config.apiUrl,
        deviceId: await getDeviceId(),
        appVersion: config.appVersion,
        platform: Platform.OS === 'web' ? 'web' : 'android',
      },
      phone,
    );
    if (!r.ok)
      return fail(
        r.reason === 'rate_limited' ? 'auth.errors.tooManyRequests' : requestErrorKey(r.reason),
      );
    setBusy(false);
    setCode('');
    setStep('oldCode');
  };

  const confirmOld = async () => {
    if (!phone || !supabase || busy) return;
    setBusy(true);
    setError(null);
    const v = await verifyOtp({ auth: supabase.auth }, phone, code.trim());
    if (!v.ok) return fail(verifyErrorKey(v.reason));
    setBusy(false);
    setCode('');
    setStep('new');
  };

  /** Step 2: the API grants the change, then Auth texts the new number. */
  const sendNew = async () => {
    if (!supabase || busy) return;
    if (!isValidMobile(digits)) return setError('phoneChange.errors.invalid');
    const newPhone = toE164(digits);
    setBusy(true);
    setError(null);
    try {
      const res = await api('/me/phone-change', { method: 'POST', body: { newPhone } });
      if (res.status !== 204) {
        const code = problemCode(res.body);
        if (code === 'auth.phone_same') return fail('phoneChange.errors.same');
        if (code === 'auth.recent_login_required') {
          setStep('old');
          return fail('phoneChange.errors.expired');
        }
        return fail('phoneChange.errors.failed');
      }
    } catch {
      return fail('phoneChange.errors.failed');
    }
    const { error: authError } = await supabase.auth
      .updateUser({ phone: newPhone })
      .catch(() => ({ error: { code: 'network' } as { code?: string } }));
    if (authError)
      return fail(
        authError.code === 'phone_exists'
          ? 'phoneChange.errors.inUse'
          : 'phoneChange.errors.failed',
      );
    setBusy(false);
    setCode('');
    setStep('newCode');
  };

  const confirmNew = async () => {
    if (!supabase || busy) return;
    const newPhone = toE164(digits);
    if (!/^\d{6}$/.test(code.trim())) return setError(verifyErrorKey('wrong_or_expired_code'));
    setBusy(true);
    setError(null);
    const { error: authError } = await supabase.auth
      .verifyOtp({ phone: newPhone, token: code.trim(), type: 'phone_change' })
      .catch(() => ({ error: { status: 0 } as { status?: number } }));
    if (authError)
      return fail(
        verifyErrorKey(authError.status === 429 ? 'too_many_attempts' : 'wrong_or_expired_code'),
      );
    setBusy(false);
    setChangedTo(newPhone);
    setCode('');
    setStep('done');
  };

  const codeInput = (testID: string) => (
    <TextInput
      testID={testID}
      value={code}
      onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
      keyboardType="number-pad"
      autoComplete="sms-otp"
      textContentType="oneTimeCode"
      maxLength={6}
      accessibilityLabel={t('phoneChange.code')}
      placeholder={t('phoneChange.code')}
      placeholderTextColor={theme.color.text.disabled}
      style={[textStyle('h3', locale), styles.input]}
    />
  );
  const cancel = (
    <SecondaryButton
      label={t('phoneChange.cancel')}
      onPress={reset}
      locale={locale}
      trailingArrow={false}
    />
  );

  return (
    <View style={styles.card} testID="phone-change">
      <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
        {t('phoneChange.title')}
      </Text>
      {step === 'done' && changedTo ? (
        <Notice
          tone="info"
          locale={locale}
          message={t('phoneChange.done', { phone: displayE164(changedTo) })}
        />
      ) : shown ? (
        <Text style={[textStyle('body', locale), styles.secondary]}>
          {t('phoneChange.current', { phone: displayE164(shown) })}
        </Text>
      ) : null}
      {error && <Notice tone="error" locale={locale} message={t(error)} />}

      {(step === 'idle' || step === 'done') && phone && (
        <SecondaryButton
          testID="phone-change-start"
          label={t('phoneChange.start')}
          onPress={() => {
            setError(null);
            setStep('old');
          }}
          locale={locale}
          trailingArrow={false}
        />
      )}

      {step === 'old' && phone && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('phoneChange.oldTitle')}
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('phoneChange.oldBody', { phone: displayE164(phone) })}
          </Text>
          <PrimaryButton
            testID="phone-change-send-old"
            label={t('phoneChange.send')}
            onPress={() => void sendOld()}
            busy={busy}
            locale={locale}
            trailingArrow={false}
          />
          {cancel}
        </>
      )}

      {step === 'oldCode' && phone && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('phoneChange.oldBody', { phone: displayE164(phone) })}
          </Text>
          {codeInput('phone-change-old-code')}
          <PrimaryButton
            testID="phone-change-confirm-old"
            label={t('phoneChange.confirmOld')}
            onPress={() => void confirmOld()}
            busy={busy}
            disabled={code.length !== 6}
            locale={locale}
            trailingArrow={false}
          />
          {cancel}
        </>
      )}

      {step === 'new' && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('phoneChange.newTitle')}
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('phoneChange.newBody')}
          </Text>
          <View style={styles.phoneRow}>
            <Text style={[textStyle('h3', locale), styles.primary]}>+91</Text>
            <TextInput
              testID="phone-change-new"
              value={digits}
              onChangeText={(v) => setDigits(sanitiseNational(v))}
              keyboardType="phone-pad"
              autoComplete="tel-national"
              maxLength={10}
              accessibilityLabel={t('phoneChange.newLabel')}
              placeholder={t('phoneChange.newLabel')}
              placeholderTextColor={theme.color.text.disabled}
              style={[textStyle('h3', locale), styles.input, styles.phoneInput]}
            />
          </View>
          <PrimaryButton
            testID="phone-change-send-new"
            label={t('phoneChange.sendNew')}
            onPress={() => void sendNew()}
            busy={busy}
            disabled={digits.length !== 10}
            locale={locale}
            trailingArrow={false}
          />
          {cancel}
        </>
      )}

      {step === 'newCode' && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('phoneChange.newCodeTitle', { phone: displayE164(toE164(digits)) })}
          </Text>
          {codeInput('phone-change-new-code')}
          <PrimaryButton
            testID="phone-change-finish"
            label={t('phoneChange.finish')}
            onPress={() => void confirmNew()}
            busy={busy}
            disabled={code.length !== 6}
            locale={locale}
            trailingArrow={false}
          />
          {cancel}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.layout.cardPadding,
    gap: theme.space['3'],
    ...theme.elevation['1'],
  },
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  input: {
    minHeight: 52,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    paddingHorizontal: theme.space['4'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
  phoneRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'] },
  phoneInput: { flex: 1, minWidth: 0 },
});

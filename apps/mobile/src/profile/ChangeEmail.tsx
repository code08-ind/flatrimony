import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { cleanEmail, sanitiseCode, verifyFailure } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { supabase } from '../supabase';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton, SecondaryButton } from '../ui/buttons';
import { Notice } from '../ui/Notice';

type Step = 'idle' | 'new' | 'codes' | 'done';

/**
 * Change the email address (FR-AUTH-03; docs/05 §2): a code to BOTH addresses. Supabase Auth sends
 * them and changes the address only when both are right.
 */
export function ChangeEmail({ email }: { email: string | null }) {
  const { t, locale } = useT();
  const [step, setStep] = useState<Step>('idle');
  const [typed, setTyped] = useState('');
  const [next, setNext] = useState('');
  const [oldCode, setOldCode] = useState('');
  const [newCode, setNewCode] = useState('');
  /** The current address's code was right: only the new one is still to check. */
  const [oldDone, setOldDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  const reset = () => {
    setStep('idle');
    setTyped('');
    setOldCode('');
    setNewCode('');
    setOldDone(false);
    setError(null);
  };
  const fail = (key: MessageKey) => {
    setBusy(false);
    setError(key);
  };

  const send = async () => {
    if (!supabase || busy) return;
    const address = cleanEmail(typed);
    if (!address) return setError('auth.email.invalid');
    if (address === email) return setError('emailChange.errors.same');
    setBusy(true);
    setError(null);
    const { error: refused } = await supabase.auth
      .updateUser({ email: address })
      .catch(() => ({ error: { code: 'network' } as { code?: string; status?: number } }));
    if (refused)
      return fail(
        refused.code === 'email_exists'
          ? 'emailChange.errors.inUse'
          : refused.status === 429
            ? 'auth.errors.tooManyRequests'
            : 'emailChange.errors.failed',
      );
    setBusy(false);
    setNext(address);
    setOldCode('');
    setNewCode('');
    setOldDone(false);
    setStep('codes');
  };

  const finish = async () => {
    const client = supabase;
    if (!client || !email || busy) return;
    setBusy(true);
    setError(null);
    const check = async (address: string, token: string) => {
      const { error: wrong } = await client.auth
        .verifyOtp({ email: address, token, type: 'email_change' })
        .catch(() => ({ error: { name: 'TimeoutError' } }));
      return wrong ? verifyFailure(wrong).reason : null;
    };
    const say = (reason: NonNullable<Awaited<ReturnType<typeof check>>>, wrong: MessageKey) =>
      fail(
        reason === 'wrong_or_expired_code'
          ? wrong
          : reason === 'too_many_attempts'
            ? 'auth.otp.tooManyAttempts'
            : 'emailChange.errors.failed',
      );
    if (!oldDone) {
      const reason = await check(email, oldCode);
      if (reason) return say(reason, 'emailChange.errors.oldCode');
      setOldDone(true);
    }
    const reason = await check(next, newCode);
    if (reason) return say(reason, 'emailChange.errors.newCode');
    setBusy(false);
    setStep('done');
  };

  const input = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    testID: string,
    kind: 'email' | 'code',
    done = false,
  ) => (
    <View style={styles.field}>
      <Text style={[textStyle('label', locale), styles.primary]}>{label}</Text>
      <TextInput
        testID={testID}
        value={value}
        onChangeText={(v) => {
          setError(null);
          onChange(kind === 'code' ? sanitiseCode(v) : v);
        }}
        editable={!done}
        keyboardType={kind === 'code' ? 'number-pad' : 'email-address'}
        autoComplete={kind === 'code' ? 'off' : 'email'}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={kind === 'code' ? 6 : 254}
        accessibilityLabel={label}
        style={[textStyle(kind === 'code' ? 'h3' : 'body', locale), styles.input]}
      />
    </View>
  );
  const cancel = (
    <SecondaryButton
      label={t('emailChange.cancel')}
      onPress={reset}
      disabled={busy}
      locale={locale}
      trailingArrow={false}
    />
  );

  return (
    <View style={styles.card} testID="email-change">
      <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
        {t('emailChange.title')}
      </Text>
      {step === 'done' ? (
        <Notice tone="info" locale={locale} message={t('emailChange.done', { email: next })} />
      ) : email ? (
        <Text style={[textStyle('body', locale), styles.secondary]}>
          {t('emailChange.current', { email })}
        </Text>
      ) : null}
      {error && <Notice tone="error" locale={locale} message={t(error)} />}

      {(step === 'idle' || step === 'done') && email && (
        <SecondaryButton
          testID="email-change-start"
          label={t('emailChange.start')}
          onPress={() => {
            reset();
            setStep('new');
          }}
          locale={locale}
          trailingArrow={false}
        />
      )}

      {step === 'new' && (
        <>
          {input(t('emailChange.newLabel'), typed, setTyped, 'email-change-new', 'email')}
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('emailChange.newBody')}
          </Text>
          <PrimaryButton
            testID="email-change-send"
            label={t('emailChange.send')}
            onPress={() => void send()}
            busy={busy}
            disabled={!typed.trim()}
            locale={locale}
            trailingArrow={false}
          />
          {cancel}
        </>
      )}

      {step === 'codes' && email && (
        <>
          {input(
            t('emailChange.codeFor', { email }),
            oldCode,
            setOldCode,
            'email-change-old-code',
            'code',
            oldDone,
          )}
          {input(
            t('emailChange.codeFor', { email: next }),
            newCode,
            setNewCode,
            'email-change-new-code',
            'code',
          )}
          <Text style={[textStyle('caption', locale), styles.secondary]}>
            {t('auth.otp.checkSpam')}
          </Text>
          <PrimaryButton
            testID="email-change-finish"
            label={t('emailChange.finish')}
            onPress={() => void finish()}
            busy={busy}
            disabled={oldCode.length !== 6 || newCode.length !== 6}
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
  field: { gap: theme.space['2'] },
  input: {
    minHeight: 52,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['4'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
});

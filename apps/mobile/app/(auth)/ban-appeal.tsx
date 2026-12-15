import { useState } from 'react';
import { StyleSheet, Text, TextInput } from 'react-native';
import { router } from 'expo-router';
import type { MessageKey } from '@flatrimony/i18n';
import type { BanAppealVerified } from '@flatrimony/shared';
import {
  getBanAppealPhone,
  sendBanAppeal,
  sendBanAppealCode,
  verifyBanAppealCode,
  type Failure,
} from '../../src/banAppeal';
import { formatNational } from '@flatrimony/client';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../src/ui/buttons';
import { Notice } from '../../src/ui/Notice';
import { Screen } from '../../src/ui/Screen';

type Step =
  | { kind: 'start' }
  | { kind: 'code' }
  | { kind: 'write'; ticket: string }
  | { kind: 'status'; appeal: NonNullable<BanAppealVerified['appeal']> }
  | { kind: 'sent' };

const FAILURE_KEY: Record<Failure, MessageKey> = {
  invalid: 'banAppeal.codeInvalid',
  rate_limited: 'banAppeal.tooMany',
  expired: 'banAppeal.expired',
  already: 'banAppeal.already',
  network: 'banAppeal.error',
  error: 'banAppeal.error',
};

/**
 * Appeal a ban from the sign-in screen (docs/07 S5), as other apps do: prove the number is yours
 * with a code to it, then see your appeal's status or write one. Admins decide; a lifted ban lets
 * the number sign in again. Nothing here signs the member in.
 */
export default function BanAppealScreen() {
  const { t, locale } = useT();
  const phone = getBanAppealPhone();
  const [step, setStep] = useState<Step>({ kind: 'start' });
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<MessageKey | null>(phone ? null : 'banAppeal.noNumber');

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const sendCode = () =>
    run(async () => {
      if (!phone) return;
      const r = await sendBanAppealCode(phone);
      if (!r.ok) return setProblem(FAILURE_KEY[r.failure]);
      setCode('');
      setStep({ kind: 'code' });
    });

  const verify = () =>
    run(async () => {
      if (!phone || !/^\d{6}$/.test(code)) return setProblem('banAppeal.codeInvalid');
      const r = await verifyBanAppealCode(phone, code);
      if (!r.ok) return setProblem(FAILURE_KEY[r.failure]);
      setStep(
        r.data.appeal
          ? { kind: 'status', appeal: r.data.appeal }
          : { kind: 'write', ticket: r.data.ticket },
      );
    });

  const submit = (ticket: string) =>
    run(async () => {
      if (message.trim().length === 0) return setProblem('banAppeal.tooShort');
      const r = await sendBanAppeal(ticket, message.trim());
      if (r.ok) return setStep({ kind: 'sent' });
      if (r.failure === 'expired') setStep({ kind: 'start' });
      setProblem(FAILURE_KEY[r.failure]);
    });

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/phone'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('banAppeal.title')}
      </Text>

      {step.kind === 'start' && phone && (
        <>
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('banAppeal.intro', { number: `+91 ${formatNational(phone.slice(3))}` })}
          </Text>
          <PrimaryButton
            label={t('banAppeal.sendCode')}
            onPress={() => void sendCode()}
            locale={locale}
            busy={busy}
            trailingArrow={false}
            testID="ban-appeal-send-code"
          />
        </>
      )}

      {step.kind === 'code' && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('banAppeal.codeLabel')}
          </Text>
          <TextInput
            style={[textStyle('body', locale), styles.input, styles.code]}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
            keyboardType="number-pad"
            autoComplete="sms-otp"
            textContentType="oneTimeCode"
            maxLength={6}
            accessibilityLabel={t('banAppeal.codeLabel')}
            testID="ban-appeal-code"
          />
          <PrimaryButton
            label={t('banAppeal.verify')}
            onPress={() => void verify()}
            locale={locale}
            busy={busy}
            trailingArrow={false}
            testID="ban-appeal-verify"
          />
          <SecondaryButton
            label={t('banAppeal.newCode')}
            onPress={() => void sendCode()}
            locale={locale}
            trailingArrow={false}
            testID="ban-appeal-new-code"
          />
        </>
      )}

      {step.kind === 'write' && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('banAppeal.message')}</Text>
          <TextInput
            style={[textStyle('body', locale), styles.input, styles.message]}
            value={message}
            onChangeText={(v) => {
              setMessage(v);
              if (problem === 'banAppeal.tooShort') setProblem(null);
            }}
            multiline
            maxLength={1000}
            accessibilityLabel={t('banAppeal.message')}
            testID="ban-appeal-message"
          />
          <PrimaryButton
            label={t('banAppeal.send')}
            onPress={() => void submit(step.ticket)}
            locale={locale}
            busy={busy}
            trailingArrow={false}
            testID="ban-appeal-submit"
          />
        </>
      )}

      {step.kind === 'status' && (
        <Notice
          tone="info"
          locale={locale}
          message={t(
            step.appeal.status === 'open'
              ? 'banAppeal.statusOpen'
              : step.appeal.status === 'actioned'
                ? 'banAppeal.statusLifted'
                : 'banAppeal.statusUpheld',
          )}
        />
      )}
      {step.kind === 'sent' && <Notice tone="info" locale={locale} message={t('banAppeal.sent')} />}
      {problem && <Notice tone="error" locale={locale} message={t(problem)} />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  input: {
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    padding: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.surface,
  },
  code: { minHeight: 56, fontSize: 22, letterSpacing: 6 },
  message: { minHeight: 120, textAlignVertical: 'top' },
});

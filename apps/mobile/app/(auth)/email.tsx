import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import {
  cleanEmail,
  codeStillFresh,
  fetchWithTimeout,
  getPendingSignIn,
  requestErrorKey,
  requestOtp,
  setPendingSignIn,
  type RequestOtpResult,
} from '@flatrimony/client';
import { offersGoogle, signInWithGoogle } from '../../src/auth/google';
import { setBanAppealEmail } from '../../src/banAppeal';
import { authConfigured, config, legalUrl } from '../../src/config';
import { getDeviceId } from '../../src/device';
import { supabase } from '../../src/supabase';
import { textStyle, theme } from '../../src/theme';
import { useT } from '../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../src/ui/buttons';
import { ShieldCheck } from '../../src/ui/icons';
import { LegalConsent } from '../../src/ui/LegalConsent';
import { Notice } from '../../src/ui/Notice';
import { Screen } from '../../src/ui/Screen';

/** M02 Sign-in (FR-AUTH-01, FR-AUTH-02; docs/06 §8.2): Google, or a code to an email address. */
export default function EmailScreen() {
  const { t, raw, locale } = useT();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<'code' | 'google' | null>(null);
  const inFlight = useRef(false); // set synchronously: two taps in one frame send one request
  const [error, setError] = useState<string | null>(null);
  /** The address a ban stands on (typed, or the Google account's). */
  const [banned, setBanned] = useState<string | null>(null);
  // After a rate limit, Send stays off (and the message stays up) until the wait is over.
  const [blockedUntil, setBlockedUntil] = useState(0);
  const blocked = blockedUntil > 0;
  const [google, setGoogle] = useState(false);

  useEffect(() => {
    let live = true;
    void offersGoogle().then((on) => live && setGoogle(on));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!blocked) return;
    const timer = setTimeout(() => {
      setBlockedUntil(0);
      setError(null);
    }, blockedUntil - Date.now());
    return () => clearTimeout(timer);
  }, [blocked, blockedUntil]);

  const refusal = (e: Exclude<RequestOtpResult, { ok: true }>) =>
    e.reason === 'rate_limited'
      ? t('auth.errors.rateLimited', { minutes: Math.ceil(e.retryAfterSeconds / 60) })
      : t(requestErrorKey(e.reason));

  /** One sign-in attempt at a time, whichever way. */
  const attempt = async (kind: 'code' | 'google', work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    setError(null);
    setBanned(null);
    try {
      await work();
    } catch {
      setError(t('auth.errors.unavailable'));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const send = () => {
    if (blocked) return;
    const email = cleanEmail(typed);
    if (!email) return setError(t('auth.email.invalid'));
    void attempt('code', async () => {
      if (!authConfigured || !supabase) return setError(t('auth.errors.notConfigured'));
      // Back from the code screen ("Wrong email?") with the same address while its code is still
      // fresh: reuse it. Asking again would only spend the member's allowance and hit Auth's 30 s
      // resend interval.
      if (codeStillFresh(getPendingSignIn(), email, Date.now())) return router.push('/otp');
      const result = await requestOtp(
        {
          auth: supabase.auth,
          fetch: (url, init) => fetchWithTimeout(url, init),
          apiUrl: config.apiUrl,
          deviceId: await getDeviceId(),
          appVersion: config.appVersion,
          platform: Platform.OS === 'web' ? 'web' : 'android',
        },
        email,
        { language: locale },
      );
      if (result.ok) {
        setPendingSignIn({ email, sentAt: Date.now() });
        return router.push('/otp');
      }
      if (result.reason === 'rate_limited')
        setBlockedUntil(Date.now() + result.retryAfterSeconds * 1000);
      if (result.reason === 'banned') setBanned(email);
      setError(refusal(result));
    });
  };

  const withGoogle = () =>
    void attempt('google', async () => {
      const outcome = await signInWithGoogle();
      if (outcome.kind === 'banned') {
        setBanned(outcome.email);
        setError(t('auth.errors.banned'));
      } else if (outcome.kind === 'error') setError(t(outcome.key));
    });

  return (
    <Screen
      footer={
        // A banned member may appeal (docs/07 S5): a code to the address proves it is theirs.
        // Asking for a sign-in code again could only be refused; another address brings Send back.
        banned ? (
          <SecondaryButton
            testID="ban-appeal"
            locale={locale}
            label={t('banAppeal.open')}
            trailingArrow={false}
            onPress={() => {
              setBanAppealEmail(banned);
              router.push('/ban-appeal');
            }}
          />
        ) : (
          <>
            <PrimaryButton
              testID="send-code"
              locale={locale}
              label={t('auth.email.sendCode')}
              onPress={send}
              disabled={!typed.trim() || blocked || busy === 'google'}
              busy={busy === 'code'}
            />
            {google ? (
              <>
                <Text
                  style={[textStyle('caption', locale), styles.or]}
                  importantForAccessibility="no"
                >
                  {t('auth.google.or')}
                </Text>
                <SecondaryButton
                  testID="google"
                  locale={locale}
                  label={t('auth.google.button')}
                  onPress={withGoogle}
                  disabled={busy !== null}
                  trailingArrow={false}
                />
              </>
            ) : null}
            {/* Right under the buttons: the agreement is visible when the member taps one. */}
            <LegalConsent
              text={raw('legal.consent')}
              locale={locale}
              termsUrl={legalUrl('terms', locale)}
              privacyUrl={legalUrl('privacy', locale)}
            />
          </>
        )
      }
    >
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/welcome'))}
      />

      <View style={styles.titles}>
        <Text style={textStyle('display', locale)} accessibilityRole="header">
          {t('auth.email.title')}
        </Text>
        <Text style={[textStyle('body', locale), styles.secondary]}>
          {t('auth.email.subtitle')}
        </Text>
      </View>

      <View style={styles.field}>
        <Text style={[textStyle('label', locale), styles.primary]}>{t('auth.email.label')}</Text>
        <TextInput
          testID="email"
          value={typed}
          onChangeText={(v) => {
            if (!blocked) setError(null);
            setBanned(null);
            setTyped(v);
          }}
          onSubmitEditing={send}
          keyboardType="email-address"
          autoComplete="email"
          textContentType="emailAddress"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={254}
          returnKeyType="send"
          placeholder={t('auth.email.placeholder')}
          placeholderTextColor={theme.color.text.disabled}
          accessibilityLabel={t('auth.email.label')}
          style={[textStyle('body', locale), styles.input]}
        />
      </View>

      {/* A message takes the place of the DigiLocker note, so the layout barely moves. */}
      {error ? (
        <Notice tone="error" locale={locale} message={error} />
      ) : (
        <View style={styles.note}>
          <ShieldCheck size={20} color={theme.color.brand.primary} />
          <Text style={[textStyle('body', locale), styles.secondary, styles.shrink]}>
            {t('auth.email.digilockerNote')}
          </Text>
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  titles: { gap: theme.space['2'] },
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  shrink: { flexShrink: 1 },
  or: { color: theme.color.text.secondary, textAlign: 'center' },
  field: { gap: theme.space['2'] },
  input: {
    minHeight: 56,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['4'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.surface,
  },
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.brand.primarySubtle,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.space['4'],
    paddingVertical: theme.space['3'],
  },
});

/**
 * The selfie liveness check (FR-VER-04, P1), shown on the verify screen after DigiLocker: the
 * provider's page opens in the in-app browser; when it closes (or the app comes back) the card asks
 * for the result every 2 s. A pass shows the "Selfie checked" badge. No vendor is chosen, so it is
 * hidden at launch; locally a test page stands in for one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { pollVerification, selfieOutcomeKey, selfieStartErrorKey } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import {
  PublicConfig,
  StartDigiLockerResponse,
  Verification,
  VerificationList,
} from '@flatrimony/shared';
import { api, NetworkError, problemCode } from '../api';
import { useMe } from '../me';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton } from '../ui/buttons';
import { SealCheck } from '../ui/icons';
import { Notice } from '../ui/Notice';

export function SelfieCheck() {
  const { t, locale } = useT();
  const { me, refresh } = useMe();
  const checked = !!me?.badges.some((b) => b.type === 'selfie_verified');
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);
  const [offered, setOffered] = useState(false);
  const run = useRef(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const wait = useCallback(
    async (id: string) => {
      const mine = ++run.current;
      setPending(id);
      const outcome = await pollVerification(
        async () => {
          const res = await api(`/verifications/${id}`, { locale });
          const parsed = Verification.safeParse(res.body);
          if (res.status !== 200 || !parsed.success) throw new Error('status');
          return parsed.data;
        },
        { stopped: () => !live.current || mine !== run.current },
      );
      if (!outcome || mine !== run.current || !live.current) return;
      const key = selfieOutcomeKey(outcome);
      if (!key) return; // still with the provider: coming back to the app asks again
      setPending(null);
      setMessage({ tone: outcome.kind === 'verified' ? 'info' : 'error', key });
      if (outcome.kind === 'verified') void refresh();
    },
    [locale, refresh],
  );

  // Offered only when the API has a provider for it; otherwise this card is not shown.
  useEffect(() => {
    if (checked) return;
    void api('/config', { locale })
      .then((res) => {
        const config = PublicConfig.safeParse(res.body);
        if (live.current) setOffered(config.success && config.data.features.selfieCheck);
      })
      .catch(() => undefined);
    // Once, when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Opened again: pick up a selfie check still with the provider.
  useEffect(() => {
    if (checked) return;
    void api('/verifications', { locale })
      .then((res) => {
        const parsed = VerificationList.safeParse(res.body);
        const open = parsed.success
          ? parsed.data.verifications.find((v) => v.type === 'selfie' && v.status === 'pending')
          : undefined;
        if (open) void wait(open.id);
      })
      .catch(() => undefined);
    // Once, when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back in the app from the provider: ask again at once.
  useEffect(() => {
    if (!pending) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void wait(pending);
    });
    return () => sub.remove();
  }, [pending, wait]);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const config = PublicConfig.safeParse((await api('/config', { locale })).body);
      const version = config.success ? config.data.legalVersions.identity_verification : undefined;
      if (!version) return setMessage({ tone: 'error', key: 'verification.errors.notOpen' });
      const res = await api('/verifications/selfie', {
        method: 'POST',
        body: { consentVersion: version },
        locale,
      });
      const started = StartDigiLockerResponse.safeParse(res.body);
      if (res.status !== 201 || !started.success)
        return setMessage({
          tone: 'error',
          key: selfieStartErrorKey(res.status, problemCode(res.body)),
        });
      await WebBrowser.openBrowserAsync(started.data.redirectUrl, { showInRecents: true }).catch(
        () => undefined,
      );
      if (live.current) void wait(started.data.verificationId);
    } catch (err) {
      setMessage({
        tone: 'error',
        key: selfieStartErrorKey(err instanceof NetworkError ? 'network' : 500),
      });
    } finally {
      setBusy(false);
    }
  };

  if (!checked && !offered) return null;
  return (
    <View style={styles.card} testID="selfie-check">
      <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
        {t('verification.selfie.title')}
      </Text>
      {checked ? (
        <View style={styles.tag} testID="selfie-checked">
          <SealCheck size={16} color={theme.semantic.status.verified.fg} weight="fill" />
          <Text style={[textStyle('label', locale), { color: theme.semantic.status.verified.fg }]}>
            {t('verification.selfie.badge')}
          </Text>
        </View>
      ) : (
        <>
          <Text style={[textStyle('body', locale), styles.muted]}>
            {t('verification.selfie.body')}
          </Text>
          {message ? <Notice tone={message.tone} message={t(message.key)} locale={locale} /> : null}
          {pending ? (
            <Text
              style={[textStyle('body', locale), styles.muted]}
              accessibilityLiveRegion="polite"
              testID="selfie-waiting"
            >
              {t('verification.selfie.waiting')}
            </Text>
          ) : null}
          <PrimaryButton
            label={
              message?.tone === 'error'
                ? t('verification.selfie.tryAgain')
                : t('verification.selfie.start')
            }
            onPress={() => void start()}
            busy={busy}
            disabled={!!pending}
            locale={locale}
            trailingArrow={false}
            testID="selfie-start"
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: theme.space['2'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  tag: { flexDirection: 'row', alignItems: 'center', gap: theme.space['2'] },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
});

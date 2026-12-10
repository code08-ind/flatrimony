import { useCallback, useState } from 'react';
import {
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  displayE164,
  fetchWithTimeout,
  requestErrorKey,
  requestOtp,
  verifyErrorKey,
  verifyOtp,
} from '@flatrimony/client';
import { formatDate, type MessageKey } from '@flatrimony/i18n';
import {
  ConsentsResponse,
  DataExportList,
  DeletionAccepted,
  type DataExport,
} from '@flatrimony/shared';
import { api } from '../../../src/api';
import { ChangePhone } from '../../../src/profile/ChangePhone';
import { useSession } from '../../../src/auth/session';
import { config } from '../../../src/config';
import { getDeviceId } from '../../../src/device';
import { supabase } from '../../../src/supabase';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

const OPTIONAL = ['marketing', 'analytics'] as const;

/**
 * Your data and account (T6.5; FR-PRIV-01..03; docs/06 §8.13 settings): download a copy of your
 * data (ready within 7 days, links for 24 hours), the optional permissions (marketing, analytics),
 * and deleting the account, confirmed with a new code to the member's phone (the API needs a sign-in
 * within the last 5 minutes); then the app signs out.
 */
export default function PrivacyScreen() {
  const { t, locale } = useT();
  const { session } = useSession();
  const [exports, setExports] = useState<DataExport[] | null>(null);
  const [consents, setConsents] = useState<ConsentsResponse | null>(null);
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; key: MessageKey } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [e, c] = await Promise.all([api('/me/data-exports'), api('/me/consents')]);
      const pe = DataExportList.safeParse(e.body);
      const pc = ConsentsResponse.safeParse(c.body);
      if (e.status === 200 && pe.success) setExports(pe.data.data);
      if (c.status === 200 && pc.success) setConsents(pc.data);
      if (!(e.status === 200 && pe.success) || !(c.status === 200 && pc.success))
        setNotice({ tone: 'error', key: 'privacy.export.error' });
    } catch {
      setNotice({ tone: 'error', key: 'privacy.export.error' });
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const requestExport = async () => {
    setBusy(true);
    try {
      const res = await api('/me/data-export', { method: 'POST' });
      if (res.status === 202) {
        // The card says it is being prepared.
        setNotice(null);
        await load();
      } else
        setNotice({
          tone: 'error',
          key: res.status === 429 ? 'privacy.export.tooMany' : 'privacy.export.error',
        });
    } catch {
      setNotice({ tone: 'error', key: 'privacy.export.error' });
    } finally {
      setBusy(false);
    }
  };

  const granted = (purpose: (typeof OPTIONAL)[number]) =>
    !!consents?.consents.find((c) => c.purpose === purpose && !c.withdrawnAt);
  const toggleConsent = async (purpose: (typeof OPTIONAL)[number], on: boolean) => {
    const version = consents?.currentVersions[purpose];
    try {
      const res = on
        ? await api('/me/consents', { method: 'POST', body: { purpose, version } })
        : await api(`/me/consents/${purpose}`, { method: 'DELETE' });
      if (res.status >= 300) setNotice({ tone: 'error', key: 'privacy.consents.error' });
    } catch {
      setNotice({ tone: 'error', key: 'privacy.consents.error' });
    }
    await load();
  };

  const latest = exports?.[0];

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('privacy.title')}
      </Text>
      {notice && <Notice tone={notice.tone} message={t(notice.key)} locale={locale} />}

      <View style={styles.card} testID="privacy-export">
        <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
          {t('privacy.export.title')}
        </Text>
        <Text style={[textStyle('body', locale), styles.secondary]}>
          {t('privacy.export.body')}
        </Text>
        {latest?.status === 'pending' && (
          <Text style={[textStyle('body', locale), styles.primary]}>
            {t('privacy.export.pending')}
          </Text>
        )}
        {latest?.status === 'ready' && (
          <View style={styles.files}>
            <Text style={[textStyle('label', locale), styles.primary]}>
              {t('privacy.export.ready', { date: formatDate(latest.expiresAt!, locale) })}
            </Text>
            {latest.files.map((f, i) => (
              <Pressable
                key={f.url}
                testID={`export-file-${i}`}
                accessibilityRole="link"
                onPress={() => void Linking.openURL(f.url)}
                style={styles.link}
              >
                <Text style={[textStyle('label', locale), styles.linkText]}>
                  {f.kind === 'data'
                    ? t('privacy.export.data')
                    : t('privacy.export.photo', {
                        n: latest.files.slice(0, i + 1).filter((x) => x.kind === 'photo').length,
                      })}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        {latest?.status === 'expired' && (
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('privacy.export.expired')}
          </Text>
        )}
        {latest?.status === 'failed' && (
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('privacy.export.failed')}
          </Text>
        )}
        {latest?.status !== 'pending' && (
          <SecondaryButton
            testID="export-request"
            label={t('privacy.export.request')}
            onPress={() => void requestExport()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
          />
        )}
      </View>

      {consents && OPTIONAL.some((p) => consents.currentVersions[p]) && (
        <View style={styles.card}>
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('privacy.consents.title')}
          </Text>
          {OPTIONAL.filter((p) => consents.currentVersions[p]).map((p) => (
            <View key={p} style={styles.row}>
              <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
                {t(`privacy.consents.${p}`)}
              </Text>
              <Switch
                testID={`consent-${p}`}
                accessibilityLabel={t(`privacy.consents.${p}`)}
                value={granted(p)}
                onValueChange={(on) => void toggleConsent(p, on)}
                trackColor={{ true: theme.color.brand.primary, false: theme.color.border.default }}
                thumbColor={theme.color.white}
              />
            </View>
          ))}
        </View>
      )}

      <ChangePhone
        phone={session?.user.phone ? `+${session.user.phone.replace(/^\+/, '')}` : null}
      />

      <DeleteAccount
        phone={session?.user.phone ? `+${session.user.phone.replace(/^\+/, '')}` : null}
      />
    </Screen>
  );
}

/** Delete: explain, send a new code, enter it, then delete and sign out. */
function DeleteAccount({ phone }: { phone: string | null }) {
  const { t, locale } = useT();
  const [step, setStep] = useState<'idle' | 'confirm' | 'code'>('idle');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  const send = async () => {
    if (!phone || !supabase) return setError('privacy.delete.noPhone');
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
    setBusy(false);
    if (r.ok) setStep('code');
    // "Try again in {minutes} min" needs its number: the plain "too many" message instead.
    else
      setError(
        r.reason === 'rate_limited' ? 'auth.errors.tooManyRequests' : requestErrorKey(r.reason),
      );
  };

  const confirm = async () => {
    if (!phone || !supabase || busy) return;
    setBusy(true);
    setError(null);
    const v = await verifyOtp({ auth: supabase.auth }, phone, code.trim());
    if (!v.ok) {
      setBusy(false);
      return setError(verifyErrorKey(v.reason));
    }
    try {
      // The API stops every push to this account's phones as part of the deletion.
      const res = await api('/me/deletion', { method: 'POST' });
      if (res.status !== 202 || !DeletionAccepted.safeParse(res.body).success) {
        setBusy(false);
        return setError('privacy.delete.error');
      }
    } catch {
      setBusy(false);
      return setError('privacy.delete.error');
    }
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    router.replace('/welcome');
  };

  return (
    <View style={[styles.card, styles.danger]} testID="privacy-delete">
      <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
        {t('privacy.delete.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('privacy.delete.body')}</Text>
      {error && <Notice tone="error" message={t(error)} locale={locale} />}
      {step === 'idle' && (
        <SecondaryButton
          testID="delete-start"
          label={t('privacy.delete.start')}
          onPress={() => setStep('confirm')}
          locale={locale}
          trailingArrow={false}
        />
      )}
      {step === 'confirm' && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('privacy.delete.confirmTitle')}
          </Text>
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('privacy.delete.confirmBody', { phone: phone ? displayE164(phone) : '' })}
          </Text>
          <SecondaryButton
            testID="delete-send-code"
            label={t('privacy.delete.send')}
            onPress={() => void send()}
            disabled={busy}
            locale={locale}
            trailingArrow={false}
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setStep('idle');
              setCode('');
              setError(null);
            }}
            style={styles.link}
          >
            <Text style={[textStyle('label', locale), styles.linkText]}>
              {t('privacy.delete.cancel')}
            </Text>
          </Pressable>
        </>
      )}
      {step === 'code' && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('privacy.delete.code')}
          </Text>
          <TextInput
            testID="delete-code"
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
            keyboardType="number-pad"
            autoComplete="sms-otp"
            textContentType="oneTimeCode"
            maxLength={6}
            accessibilityLabel={t('privacy.delete.code')}
            style={[textStyle('h3', locale), styles.input]}
          />
          <PrimaryButton
            testID="delete-confirm"
            label={t('privacy.delete.final')}
            onPress={() => void confirm()}
            busy={busy}
            disabled={code.length !== 6}
            locale={locale}
            trailingArrow={false}
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setStep('idle');
              setCode('');
              setError(null);
            }}
            style={styles.link}
          >
            <Text style={[textStyle('label', locale), styles.linkText]}>
              {t('privacy.delete.cancel')}
            </Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  flex: { flex: 1 },
  card: {
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['5'],
  },
  danger: { borderWidth: 1, borderColor: theme.semantic.status.error.bg },
  files: { gap: theme.space['2'] },
  link: { minHeight: 48, justifyContent: 'center' },
  linkText: { color: theme.color.brand.primary },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'], minHeight: 48 },
  input: {
    minHeight: 52,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    paddingHorizontal: theme.space['3'],
    backgroundColor: theme.color.bg.app,
    color: theme.color.text.primary,
    letterSpacing: 4,
  },
});

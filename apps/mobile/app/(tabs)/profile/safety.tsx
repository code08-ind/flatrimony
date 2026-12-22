import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { isValidMobile, sanitiseNational, toE164 } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { SAFETY_LIMITS, type TrustedContact } from '@flatrimony/shared';
import { addContact, fetchContacts, removeContact } from '../../../src/safety/api';
import { useSafety } from '../../../src/safety/SafetyProvider';
import { SosButton } from '../../../src/safety/SosButton';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { confirmAction } from '../../../src/ui/confirm';
import { Trash, UserPlus } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

/**
 * Safety (T5.6; FR-SAFE-01, 03; docs/06 §8.11): up to 3 trusted contacts (name and mobile; the
 * number is shown back by its last 4 digits only), and SOS: hold the button for 2 seconds, or use
 * "Send SOS now" (asks first). The contacts get texts only when the member shares their location
 * or sends an SOS.
 */
export default function SafetyScreen() {
  const { t, locale } = useT();
  const safety = useSafety();
  const [contacts, setContacts] = useState<TrustedContact[] | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    const r = await fetchContacts();
    if (r.ok) setContacts(r.data.data);
    setLoadFailed(!r.ok);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const full = (contacts?.length ?? 0) >= SAFETY_LIMITS.maxContacts;
  const digits = sanitiseNational(phone);
  const nameProblem: MessageKey | null =
    touched && !name.trim() ? 'safety.contacts.invalidName' : null;
  const phoneProblem: MessageKey | null =
    touched && !isValidMobile(digits) ? 'safety.contacts.invalidPhone' : null;

  const add = async () => {
    setTouched(true);
    if (!name.trim() || !isValidMobile(digits) || busy) return;
    setBusy(true);
    setError(null);
    const r = await addContact(name.trim(), toE164(digits));
    setBusy(false);
    if (!r.ok)
      return setError(r.problem === 'safety.share.error' ? 'safety.contacts.error' : r.problem);
    setContacts((c) => [...(c ?? []), r.data]);
    setName('');
    setPhone('');
    setTouched(false);
  };

  const remove = async (c: TrustedContact) => {
    const yes = await confirmAction({
      title: t('safety.contacts.remove', { name: c.name }),
      message: t('safety.contacts.ending', { last4: c.phoneLast4 }),
      confirmLabel: t('safety.contacts.remove', { name: c.name }),
      cancelLabel: t('common.cancel'),
    });
    if (!yes) return;
    const r = await removeContact(c.id);
    if (r.ok) setContacts((list) => (list ?? []).filter((x) => x.id !== c.id));
    else setError('safety.contacts.error');
  };

  const sosNow = async () => {
    const yes = await confirmAction({
      title: t('safety.sos.menu'),
      message: t('safety.sos.holdHint'),
      confirmLabel: t('safety.sos.menu'),
      cancelLabel: t('common.cancel'),
    });
    if (yes) void safety.sos();
  };

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('safety.contacts.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>
        {t('safety.contacts.intro')}
      </Text>

      {error && <Notice tone="error" message={t(error)} locale={locale} />}

      {loadFailed && !contacts && (
        <>
          <Notice tone="error" message={t('safety.contacts.loadError')} locale={locale} />
          <SecondaryButton
            label={t('common.retry')}
            onPress={() => void load()}
            locale={locale}
            trailingArrow={false}
          />
        </>
      )}

      <View style={styles.list} testID="trusted-contacts">
        {contacts?.length === 0 && (
          <Text style={[textStyle('body', locale), styles.secondary]}>
            {t('safety.contacts.empty')}
          </Text>
        )}
        {contacts?.map((c) => (
          <View key={c.id} style={styles.contact}>
            <View style={{ flex: 1, gap: theme.space['1'] }}>
              <Text style={[textStyle('label', locale), styles.primary]}>{c.name}</Text>
              <Text style={[textStyle('caption', locale), styles.secondary]}>
                {t('safety.contacts.ending', { last4: c.phoneLast4 })}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('safety.contacts.remove', { name: c.name })}
              onPress={() => void remove(c)}
              style={styles.remove}
            >
              <Trash size={22} color={theme.semantic.status.error.fg} />
            </Pressable>
          </View>
        ))}
      </View>

      {contacts && !full && (
        <View style={styles.card}>
          <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
            {t('safety.contacts.add')}
          </Text>
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('safety.contacts.name')}
          </Text>
          <TextInput
            testID="contact-name"
            value={name}
            onChangeText={setName}
            maxLength={60}
            autoComplete="name"
            accessibilityLabel={t('safety.contacts.name')}
            style={[textStyle('body', locale), styles.input, nameProblem && styles.inputError]}
          />
          {nameProblem && (
            <Text style={[textStyle('caption', locale), styles.errorText]}>{t(nameProblem)}</Text>
          )}
          <Text style={[textStyle('label', locale), styles.primary]}>
            {t('safety.contacts.phone')}
          </Text>
          <View style={styles.phoneRow}>
            <Text style={[textStyle('body', locale), styles.primary]}>+91</Text>
            <TextInput
              testID="contact-phone"
              value={phone}
              onChangeText={(v) => setPhone(sanitiseNational(v))}
              keyboardType="phone-pad"
              autoComplete="tel"
              maxLength={10}
              accessibilityLabel={t('safety.contacts.phone')}
              style={[
                textStyle('body', locale),
                styles.input,
                { flex: 1 },
                phoneProblem && styles.inputError,
              ]}
            />
          </View>
          {phoneProblem && (
            <Text style={[textStyle('caption', locale), styles.errorText]}>{t(phoneProblem)}</Text>
          )}
          <PrimaryButton
            testID="contact-add"
            label={t('safety.contacts.save')}
            onPress={() => void add()}
            busy={busy}
            locale={locale}
            icon={<UserPlus size={22} color={theme.semantic.action.primary.fg} />}
            trailingArrow={false}
          />
        </View>
      )}
      {full && <Notice tone="info" message={t('safety.contacts.full')} locale={locale} />}

      <View style={styles.sos}>
        <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
          SOS
        </Text>
        <Text style={[textStyle('body', locale), styles.secondary]}>
          {t('safety.sos.holdHint')}
        </Text>
        <SosButton onSos={() => void safety.sos()} size={96} testID="sos-hold" />
        <Pressable
          testID="sos-now"
          accessibilityRole="button"
          onPress={() => void sosNow()}
          style={styles.sosNow}
        >
          <Text style={[textStyle('label', locale), { color: theme.color.danger }]}>
            {t('safety.sos.menu')}
          </Text>
        </Pressable>
        <Text style={[textStyle('caption', locale), styles.secondary]}>
          {t('safety.emergencyNumber')}
        </Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  list: { gap: theme.space['2'] },
  contact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['4'],
  },
  remove: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  card: {
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['5'],
  },
  input: {
    minHeight: 52,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['3'],
    backgroundColor: theme.color.bg.app,
    color: theme.color.text.primary,
  },
  inputError: { borderColor: theme.semantic.status.error.fg },
  errorText: { color: theme.semantic.status.error.fg },
  phoneRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'] },
  sos: {
    alignItems: 'center',
    gap: theme.space['3'],
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.space['5'],
  },
  sosNow: { minHeight: 48, justifyContent: 'center', paddingHorizontal: theme.space['4'] },
});

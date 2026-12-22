import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
  Linking,
} from 'react-native';
import { router } from 'expo-router';
import { stepClock } from '@flatrimony/client';
import { formatTimeOfDay } from '@flatrimony/i18n';
import {
  NOTIFICATION_CATEGORIES,
  type NotificationCategory,
  type NotificationSettings,
} from '@flatrimony/shared';
import { fetchSettings, saveSettings } from '../../../src/notifications/api';
import { useNotifications } from '../../../src/notifications/NotificationsProvider';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton, SecondaryButton } from '../../../src/ui/buttons';
import { Minus, Plus, ShieldCheck } from '../../../src/ui/icons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

/**
 * Notification settings (T5.7; FR-NOTIF-03; docs/06 §8.13): a switch per category, safety shown
 * as always on, and quiet hours (default 11 PM–8 AM) with 30-minute steps. Saved with one button.
 */
export default function NotificationSettingsScreen() {
  const { t, locale } = useT();
  const { pushReady, pushRefused } = useNotifications();
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; key: 'saved' | 'error' } | null>(
    null,
  );

  const [loadFailed, setLoadFailed] = useState(false);
  const load = useCallback(() => {
    setLoadFailed(false);
    void fetchSettings().then((r) => (r.ok ? setS(r.data) : setLoadFailed(true)));
  }, []);
  useEffect(() => load(), [load]);

  const change = (next: NotificationSettings) => {
    setS(next);
    setMessage(null);
  };
  const toggle = (c: NotificationCategory, on: boolean) => {
    if (!s) return;
    change({
      ...s,
      mutedCategories: on ? s.mutedCategories.filter((x) => x !== c) : [...s.mutedCategories, c],
    });
  };
  const step = (which: 'quietStart' | 'quietEnd', minutes: number) => {
    if (!s) return;
    const value = stepClock(s[which], minutes);
    const other = which === 'quietStart' ? s.quietEnd : s.quietStart;
    // Start and end never meet: skip over the other one.
    change({ ...s, [which]: value === other ? stepClock(value, minutes) : value });
  };

  const save = async () => {
    if (!s || busy) return;
    setBusy(true);
    const r = await saveSettings(s);
    setBusy(false);
    if (r.ok) setS(r.data);
    setMessage(r.ok ? { tone: 'info', key: 'saved' } : { tone: 'error', key: 'error' });
  };

  const clock = (hhmm: string) => formatTimeOfDay(hhmm, locale);

  return (
    <Screen
      footer={
        s ? (
          <PrimaryButton
            testID="notification-settings-save"
            label={t('notificationSettings.save')}
            onPress={() => void save()}
            busy={busy}
            locale={locale}
            trailingArrow={false}
          />
        ) : undefined
      }
    >
      <BackButton
        label={t('common.back')}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('notificationSettings.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>
        {t('notificationSettings.intro')}
      </Text>
      {pushRefused ? (
        <>
          <Notice tone="info" message={t('notificationSettings.pushRefused')} locale={locale} />
          <SecondaryButton
            label={t('notificationSettings.openSettings')}
            onPress={() => void Linking.openSettings().catch(() => {})}
            locale={locale}
            trailingArrow={false}
            testID="notification-open-settings"
          />
        </>
      ) : !pushReady ? (
        <Notice tone="info" message={t('notificationSettings.pushOff')} locale={locale} />
      ) : null}
      {message && (
        <Notice
          tone={message.tone}
          message={t(`notificationSettings.${message.key}`)}
          locale={locale}
        />
      )}
      {loadFailed && (
        <>
          <Notice tone="error" message={t('inbox.error')} locale={locale} />
          <SecondaryButton
            label={t('state.retry')}
            onPress={load}
            locale={locale}
            trailingArrow={false}
            testID="notification-settings-retry"
          />
        </>
      )}
      {!s && !loadFailed && <ActivityIndicator color={theme.color.brand.primary} />}

      {s && (
        <>
          <View style={styles.card}>
            {NOTIFICATION_CATEGORIES.map((c) => {
              const label = t(`notificationSettings.categories.${c}`);
              return (
                <View key={c} style={styles.row}>
                  <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
                    {label}
                  </Text>
                  <Switch
                    testID={`notify-${c}`}
                    accessibilityLabel={label}
                    value={!s.mutedCategories.includes(c)}
                    onValueChange={(on) => toggle(c, on)}
                    trackColor={{
                      true: theme.color.brand.primary,
                      false: theme.color.border.strong,
                    }}
                    thumbColor={theme.color.white}
                  />
                </View>
              );
            })}
            <View style={styles.row}>
              <ShieldCheck size={22} color={theme.color.brand.primary} weight="fill" />
              <View style={styles.flex}>
                <Text style={[textStyle('body', locale), styles.primary]}>
                  {t('notificationSettings.safety')}
                </Text>
                <Text style={[textStyle('caption', locale), styles.secondary]}>
                  {t('notificationSettings.safetyNote')}
                </Text>
              </View>
              <Switch
                accessibilityLabel={t('notificationSettings.safety')}
                value
                disabled
                trackColor={{ true: theme.color.brand.primary, false: theme.color.border.strong }}
                thumbColor={theme.color.white}
              />
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.row}>
              <Text style={[textStyle('h3', locale), styles.primary, styles.flex]}>
                {t('notificationSettings.quietHours')}
              </Text>
              <Switch
                testID="notify-quiet"
                accessibilityLabel={t('notificationSettings.quietHours')}
                value={s.quietHours}
                onValueChange={(on) => change({ ...s, quietHours: on })}
                trackColor={{ true: theme.color.brand.primary, false: theme.color.border.strong }}
                thumbColor={theme.color.white}
              />
            </View>
            {s.quietHours && (
              <>
                <Text style={[textStyle('caption', locale), styles.secondary]}>
                  {t('notificationSettings.quietNote', {
                    start: clock(s.quietStart),
                    end: clock(s.quietEnd),
                  })}
                </Text>
                {(['quietStart', 'quietEnd'] as const).map((which) => {
                  const label = t(
                    which === 'quietStart'
                      ? 'notificationSettings.from'
                      : 'notificationSettings.until',
                  );
                  return (
                    <View key={which} style={styles.row}>
                      <Text style={[textStyle('label', locale), styles.primary, styles.flex]}>
                        {label}
                      </Text>
                      <Pressable
                        testID={`${which}-earlier`}
                        accessibilityRole="button"
                        accessibilityLabel={t('notificationSettings.earlier', { label })}
                        onPress={() => step(which, -30)}
                        style={styles.stepper}
                      >
                        <Minus size={20} color={theme.color.text.primary} />
                      </Pressable>
                      <Text
                        testID={`${which}-value`}
                        style={[textStyle('h3', locale), styles.primary, styles.time]}
                        accessibilityLiveRegion="polite"
                      >
                        {clock(s[which])}
                      </Text>
                      <Pressable
                        testID={`${which}-later`}
                        accessibilityRole="button"
                        accessibilityLabel={t('notificationSettings.later', { label })}
                        onPress={() => step(which, 30)}
                        style={styles.stepper}
                      >
                        <Plus size={20} color={theme.color.text.primary} />
                      </Pressable>
                    </View>
                  );
                })}
              </>
            )}
          </View>
        </>
      )}
    </Screen>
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
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'], minHeight: 48 },
  stepper: {
    width: 48,
    height: 48,
    borderRadius: theme.radius.full,
    backgroundColor: theme.color.bg.app,
    alignItems: 'center',
    justifyContent: 'center',
  },
  time: { minWidth: 96, textAlign: 'center' },
});

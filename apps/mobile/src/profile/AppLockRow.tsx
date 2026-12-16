import { useState } from 'react';
import { Platform, StyleSheet, Switch, Text, View } from 'react-native';
import { useAppLock } from '../appLock/AppLock';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { Notice } from '../ui/Notice';

/**
 * "App lock" (docs/01: optional app lock, PIN or biometric): the phone's own lock when Flatrimony
 * opens or comes back after a minute. Only offered when the phone has a fingerprint, face or screen
 * lock set up; turning it on asks for one unlock first, so nobody locks themselves out.
 */
export function AppLockRow() {
  const { t, locale } = useT();
  const lock = useAppLock();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!lock.available) return null;
  return (
    <View style={styles.card} testID="app-lock-row">
      <View style={styles.row}>
        <View style={styles.text}>
          <Text style={[textStyle('h3', locale), { color: theme.color.text.primary }]}>
            {t('profile.appLock.title')}
          </Text>
          <Text style={[textStyle('body', locale), { color: theme.color.text.secondary }]}>
            {t('profile.appLock.sub')}
          </Text>
        </View>
        <Switch
          value={lock.enabled}
          disabled={busy}
          accessibilityLabel={t('profile.appLock.title')}
          testID="app-lock-switch"
          onValueChange={(on) => {
            setBusy(true);
            setFailed(false);
            void lock
              .setEnabled(on)
              .then((ok) => setFailed(!ok))
              .finally(() => setBusy(false));
          }}
          trackColor={{ false: theme.color.border.default, true: theme.color.brand.primary }}
          thumbColor={Platform.OS === 'android' ? theme.color.white : undefined}
        />
      </View>
      {failed && <Notice tone="error" locale={locale} message={t('profile.appLock.failed')} />}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.bg.surface,
    borderRadius: theme.radius.lg,
    padding: theme.layout.cardPadding,
    gap: theme.space['2'],
    ...theme.elevation['1'],
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'] },
  text: { flex: 1, gap: theme.space['1'] },
});

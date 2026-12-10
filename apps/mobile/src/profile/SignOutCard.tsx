import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { forgetAllDevices, forgetDevice } from '../notifications/api';
import { supabase } from '../supabase';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { SecondaryButton } from '../ui/buttons';
import { confirmAction } from '../ui/confirm';
import { Notice } from '../ui/Notice';

/**
 * Sign out of this phone, or of every phone and browser (FR-AUTH-04; docs/05 §2 Logout). This
 * phone first stops getting the member's pushes; "all devices" stops them on every phone (the API
 * clears every push token) and ends every session at Supabase, after a confirmation.
 */
export function SignOutCard() {
  const { t, locale } = useT();
  const [busy, setBusy] = useState<'local' | 'global' | null>(null);
  const [failed, setFailed] = useState(false);

  const leave = async (scope: 'local' | 'global') => {
    if (!supabase || busy) return;
    if (
      scope === 'global' &&
      !(await confirmAction({
        title: t('signOut.allConfirmTitle'),
        message: t('signOut.allConfirmBody'),
        confirmLabel: t('signOut.allConfirm'),
        cancelLabel: t('common.cancel'),
      }))
    )
      return;
    setBusy(scope);
    setFailed(false);
    if (scope === 'global') {
      const stopped = await forgetAllDevices().catch(() => ({ ok: false }) as const);
      if (!stopped.ok) {
        setBusy(null);
        return setFailed(true);
      }
    } else await forgetDevice();
    const { error } = await supabase.auth.signOut({ scope }).catch(() => ({ error: true }));
    if (error) {
      setBusy(null);
      return setFailed(true);
    }
    router.replace('/welcome');
  };

  return (
    <View style={styles.card} testID="sign-out">
      <Text style={[textStyle('h3', locale), styles.primary]} accessibilityRole="header">
        {t('signOut.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('signOut.sub')}</Text>
      {failed && <Notice tone="error" locale={locale} message={t('signOut.error')} />}
      <SecondaryButton
        testID="sign-out-device"
        label={busy === 'local' ? t('signOut.busy') : t('signOut.thisDevice')}
        busy={busy === 'local'}
        disabled={!!busy}
        onPress={() => void leave('local')}
        locale={locale}
        trailingArrow={false}
      />
      <SecondaryButton
        testID="sign-out-all"
        label={busy === 'global' ? t('signOut.busy') : t('signOut.allDevices')}
        busy={busy === 'global'}
        disabled={!!busy}
        onPress={() => void leave('global')}
        locale={locale}
        trailingArrow={false}
      />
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
});

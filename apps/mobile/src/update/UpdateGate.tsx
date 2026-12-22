/**
 * The "update the app" screen: a build older than the API's `minSupportedAppVersion` (an admin
 * setting) cannot be used. Asked at the start and when the app comes back after an hour; with no
 * answer the app goes on as usual, so a slow network never locks anyone out.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { AppState, Linking, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';
import { olderThan } from '@flatrimony/client';
import { PublicConfig } from '@flatrimony/shared';
import { api } from '../api';
import { config } from '../config';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton } from '../ui/buttons';

const ASK_AGAIN_MS = 60 * 60_000;
const PLAY_PAGE = `https://play.google.com/store/apps/details?id=${
  Constants.expoConfig?.android?.package ?? 'in.flatrimony.app'
}`;

export function UpdateGate({ children }: { children: ReactNode }) {
  const { t, locale } = useT();
  const [tooOld, setTooOld] = useState(false);
  useEffect(() => {
    let askedAt = 0;
    const ask = async () => {
      if (Date.now() - askedAt < ASK_AGAIN_MS) return;
      askedAt = Date.now();
      try {
        const res = await api('/config');
        const parsed = res.status === 200 ? PublicConfig.safeParse(res.body) : null;
        if (parsed?.success)
          setTooOld(olderThan(config.appVersion, parsed.data.minSupportedAppVersion));
        else askedAt = 0;
      } catch {
        askedAt = 0; // offline: asked again when the app comes back
      }
    };
    void ask();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void ask();
    });
    return () => sub.remove();
  }, []);
  if (!tooOld) return children;
  return (
    <View style={styles.wrap} testID="update-app">
      <Text style={[textStyle('h1', locale), styles.title]} accessibilityRole="header">
        {t('update.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.body]}>{t('update.body')}</Text>
      <PrimaryButton
        label={t('update.button')}
        locale={locale}
        trailingArrow={false}
        onPress={() => void Linking.openURL(PLAY_PAGE).catch(() => {})}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    justifyContent: 'center',
    gap: theme.space['4'],
    padding: theme.layout.screenPaddingMobile,
    backgroundColor: theme.color.bg.app,
  },
  title: { color: theme.color.text.primary, textAlign: 'center' },
  body: { color: theme.color.text.secondary, textAlign: 'center' },
});

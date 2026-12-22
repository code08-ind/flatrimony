// First: Intl gaps on Android (Hermes has no Intl.PluralRules), before anything formats text.
import '../src/intl';
// Second: crash reports, so that a crash while the rest loads is reported too.
import { reportCrash } from '../src/crashReports';
import { useEffect, useState } from 'react';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import {
  NotoSansDevanagari_400Regular,
  NotoSansDevanagari_500Medium,
  NotoSansDevanagari_600SemiBold,
  NotoSansDevanagari_700Bold,
} from '@expo-google-fonts/noto-sans-devanagari';
import { initI18n, restoreAppLocale } from '../src/i18n';
import { AppLockProvider } from '../src/appLock/AppLock';
import { SessionProvider } from '../src/auth/session';
import { MeProvider } from '../src/me';
import { NotificationsProvider } from '../src/notifications/NotificationsProvider';
import { SafetyFrame } from '../src/safety/SafetyOverlay';
import { SafetyProvider } from '../src/safety/SafetyProvider';
import { theme } from '../src/theme';
import { UpdateGate } from '../src/update/UpdateGate';
import { ErrorScreen } from '../src/ui/ErrorScreen';

initI18n();
void SplashScreen.preventAutoHideAsync();

/** Expo Router shows this instead of a screen that failed while rendering. */
export function ErrorBoundary({ error, retry }: { error: Error; retry: () => Promise<void> }) {
  useEffect(() => {
    reportCrash(error);
    // The failure may have come before the first screen: the launch screen would stay for good.
    void SplashScreen.hideAsync();
  }, [error]);
  return <ErrorScreen onRetry={() => void retry()} />;
}

export default function RootLayout() {
  const [loaded, error] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
    PlusJakartaSans_800ExtraBold,
    NotoSansDevanagari_400Regular,
    NotoSansDevanagari_500Medium,
    NotoSansDevanagari_600SemiBold,
    NotoSansDevanagari_700Bold,
  });

  // Restore the user's language choice (FR-AUTH-05) before the first screen renders.
  const [localeReady, setLocaleReady] = useState(false);
  useEffect(() => {
    void restoreAppLocale()
      .catch(() => false)
      .finally(() => setLocaleReady(true));
  }, []);

  const ready = (loaded || !!error) && localeReady;
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;

  return (
    <SessionProvider>
      <AppLockProvider>
        <MeProvider>
          <NotificationsProvider>
            <SafetyProvider>
              <StatusBar style="dark" />
              {/* Safety sharing's banner and SOS button around every screen (T5.6). */}
              <SafetyFrame>
                <UpdateGate>
                  <Stack
                    screenOptions={{
                      headerShown: false,
                      contentStyle: { backgroundColor: theme.color.bg.app },
                    }}
                  />
                </UpdateGate>
              </SafetyFrame>
            </SafetyProvider>
          </NotificationsProvider>
        </MeProvider>
      </AppLockProvider>
    </SessionProvider>
  );
}

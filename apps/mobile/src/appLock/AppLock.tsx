/**
 * The optional app lock (docs/01: "Optional app lock (PIN or biometric) for the app itself"). When
 * a member turns it on (Profile), the app asks for the phone's own lock (fingerprint, face, or the
 * phone's PIN/pattern as a fallback) when it starts and when it comes back after more than a minute
 * in the background. The app never sees or stores a PIN or a biometric: the phone checks them.
 *
 *   * On this phone only (secure storage); signing out turns it off.
 *   * Android only: the web preview has no device lock, so the setting is not offered there.
 *   * The lock screen keeps "Call 112" reachable: an emergency never waits behind the lock.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AppState,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as ScreenCapture from 'expo-screen-capture';
import { useSession } from '../auth/session';
import { storage } from '../storage';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton } from '../ui/buttons';
import { LockSimple, Phone } from '../ui/icons';
import { APP_LOCK_KEY, lockOnReturn, lockOnStart } from './logic';

interface AppLockState {
  /** The phone has a fingerprint, face or screen lock set up (and this is not the web preview). */
  available: boolean;
  enabled: boolean;
  /** Turning it on needs one successful unlock first; false when that was cancelled or failed. */
  setEnabled(on: boolean): Promise<boolean>;
}

const AppLockContext = createContext<AppLockState>({
  available: false,
  enabled: false,
  setEnabled: async () => false,
});
export const useAppLock = () => useContext(AppLockContext);

async function deviceCanLock(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    return level !== LocalAuthentication.SecurityLevel.NONE;
  } catch {
    return false;
  }
}

export function AppLockProvider({ children }: { children: ReactNode }) {
  const { t } = useT();
  const { session, loading } = useSession();
  const signedIn = !!session;
  const [available, setAvailable] = useState(false);
  const [enabled, setEnabledState] = useState(false);
  const [locked, setLocked] = useState(false);
  const [ready, setReady] = useState(false);
  const backgroundedAt = useRef<number | null>(null);

  // On start: read the setting; lock at once when it is on and someone is signed in.
  useEffect(() => {
    void (async () => {
      const can = await deviceCanLock();
      const on = can && (await storage.getItem(APP_LOCK_KEY).catch(() => null)) === '1';
      setAvailable(can);
      setEnabledState(on);
      setReady(true);
    })();
  }, []);
  const started = ready && !loading;
  useEffect(() => {
    if (started && lockOnStart(enabled, signedIn)) setLocked(true);
    // Once, when both the setting and the session have been read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started]);

  // Signing out turns the lock off (the next person to sign in on this phone decides). Not while
  // the session is still being read: the app starts without one.
  useEffect(() => {
    if (started && !signedIn && enabled) {
      void storage.removeItem(APP_LOCK_KEY).catch(() => {});
      setEnabledState(false);
      setLocked(false);
    }
  }, [started, signedIn, enabled]);

  // With the lock on, the app's picture in the recent apps list is blank too.
  useEffect(() => {
    if (Platform.OS !== 'android' || !enabled || !signedIn) return;
    void ScreenCapture.preventScreenCaptureAsync(APP_LOCK_KEY).catch(() => {});
    return () => {
      void ScreenCapture.allowScreenCaptureAsync(APP_LOCK_KEY).catch(() => {});
    };
  }, [enabled, signedIn]);

  // Back from the background after more than a minute: lock.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') backgroundedAt.current = Date.now();
      if (next === 'active') {
        if (
          lockOnReturn({
            enabled,
            signedIn,
            backgroundedAt: backgroundedAt.current,
            now: Date.now(),
          })
        )
          setLocked(true);
        backgroundedAt.current = null;
      }
    });
    return () => sub.remove();
  }, [enabled, signedIn]);

  const unlock = useCallback(async () => {
    try {
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: t('appLock.prompt'),
        cancelLabel: t('appLock.cancel'),
        // The phone's PIN or pattern when the fingerprint or face does not work.
        disableDeviceFallback: false,
      });
      if (res.success) setLocked(false);
      return res.success;
    } catch {
      return false;
    }
  }, [t]);

  const setEnabled = useCallback(
    async (on: boolean) => {
      if (on) {
        if (!(await deviceCanLock())) return false;
        // Proves the member can unlock before the lock can keep them out.
        if (!(await unlock())) return false;
        await storage.setItem(APP_LOCK_KEY, '1');
      } else {
        await storage.removeItem(APP_LOCK_KEY);
      }
      setEnabledState(on);
      return true;
    },
    [unlock],
  );

  return (
    <AppLockContext.Provider value={{ available, enabled, setEnabled }}>
      {children}
      {/* Until the setting is known, nothing of the app is shown. A window of its own (Modal)
          covers the app's other sheets and dialogs as well. */}
      {!ready ? <View style={styles.cover} /> : null}
      <Modal visible={locked && signedIn} animationType="none" onRequestClose={() => {}}>
        <LockScreen onUnlock={() => void unlock()} />
      </Modal>
    </AppLockContext.Provider>
  );
}

function LockScreen({ onUnlock }: { onUnlock: () => void }) {
  const { t, locale } = useT();
  // Ask straight away; the button asks again after a cancel.
  useEffect(() => {
    onUnlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={styles.screen} accessibilityViewIsModal testID="app-lock">
      <View style={styles.center}>
        <View style={styles.hero}>
          <LockSimple size={36} color={theme.color.brand.primary} weight="fill" />
        </View>
        <Text
          style={[textStyle('h2', locale), styles.primary, styles.text]}
          accessibilityRole="header"
        >
          {t('appLock.title')}
        </Text>
        <Text style={[textStyle('body', locale), styles.muted, styles.text]}>
          {t('appLock.body')}
        </Text>
        <PrimaryButton
          label={t('appLock.unlock')}
          onPress={onUnlock}
          locale={locale}
          trailingArrow={false}
          testID="app-lock-unlock"
        />
      </View>
      <Pressable
        onPress={() => void Linking.openURL('tel:112')}
        style={styles.emergency}
        accessibilityRole="button"
        accessibilityLabel={t('appLock.call112')}
        testID="app-lock-112"
      >
        <Phone size={20} color={theme.semantic.status.error.fg} weight="fill" />
        <Text style={[textStyle('label', locale), { color: theme.semantic.status.error.fg }]}>
          {t('appLock.call112')}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, backgroundColor: theme.color.bg.app },
  screen: {
    flex: 1,
    backgroundColor: theme.color.bg.app,
    padding: theme.layout.screenPaddingMobile,
    justifyContent: 'space-between',
    paddingTop: theme.space['10'],
    paddingBottom: theme.space['8'],
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: theme.space['4'] },
  hero: {
    width: 72,
    height: 72,
    borderRadius: theme.radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.color.bg.surface,
  },
  text: { textAlign: 'center' },
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
  emergency: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space['2'],
    minHeight: 48,
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.semantic.status.error.fg,
  },
});

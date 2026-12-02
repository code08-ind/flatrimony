/**
 * Notifications for the whole app (T5.7; FR-NOTIF-01, 02): the unread count for the Profile tab's
 * badge (on sign-in, when the app comes back, every minute while open, and after reading), push
 * registration, and opening the right screen when a push is tapped.
 *
 * Push needs the EAS project id (app.config.ts), Firebase's client config in the build
 * (`google-services.json`) and the FCM key on Expo; until a staging or production build has them,
 * registration is skipped and the centre in the app is where notifications show.
 * Push tokens are never logged.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { routeFor } from '@flatrimony/client';
import { useSession } from '../auth/session';
import { config } from '../config';
import { fetchUnread, markRead, putDevice } from './api';

export interface NotificationsState {
  unread: number;
  /** Whether this phone can get pushes (an EAS project exists and permission was given). */
  pushReady: boolean;
  refreshUnread(): Promise<void>;
  setUnread(n: number): void;
}

const Ctx = createContext<NotificationsState | null>(null);

export function useNotifications(): NotificationsState {
  const s = useContext(Ctx);
  if (!s) throw new Error('useNotifications outside NotificationsProvider');
  return s;
}

const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas
  ?.projectId;

/** Android channels, one per category (docs/05 §10); safety is high importance. */
async function channels() {
  const def = [
    ['matches', 'Rishtas'],
    ['messages', 'Messages'],
    ['meetups', 'Pehli Mulaqat'],
    ['listings', 'Listings'],
    ['account', 'Account'],
  ] as const;
  for (const [id, name] of def)
    await Notifications.setNotificationChannelAsync(id, {
      name,
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  await Notifications.setNotificationChannelAsync('safety', {
    name: 'Safety',
    importance: Notifications.AndroidImportance.MAX,
    bypassDnd: true,
  });
}

/** Asks for permission (Android 13+) and registers this phone's push token; false if none. */
async function registerPush(): Promise<boolean> {
  // Staging and production builds only: local builds (the Android E2E runs too) have no Firebase
  // config to get a token with, and the permission dialog would stop the journeys.
  if (Platform.OS !== 'android' || !projectId || config.appEnv === 'local') return false;
  try {
    await channels();
    const current = await Notifications.getPermissionsAsync();
    const perm = current.granted ? current : await Notifications.requestPermissionsAsync();
    if (!perm.granted) return false;
    const token = await Notifications.getExpoPushTokenAsync({ projectId });
    const r = await putDevice(token.data);
    return r.ok;
  } catch {
    return false;
  }
}

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  // The account, not just "signed in": switching accounts re-registers the token for the new one.
  const userId = session?.user.id ?? null;
  const signedIn = !!userId;
  const [unread, setUnread] = useState(0);
  const [pushReady, setPushReady] = useState(false);

  const refreshUnread = useCallback(async () => {
    if (!signedIn) return;
    const r = await fetchUnread();
    if (r.ok) setUnread(r.data.count);
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn) {
      setUnread(0);
      setPushReady(false);
      return;
    }
    void refreshUnread();
    void registerPush().then(setPushReady);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refreshUnread();
    }, 60_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void refreshUnread();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [userId, signedIn, refreshUnread]);

  // A tapped push: mark it read and open its screen, once signed in. A tap that launched the app
  // is read back once the session is there (the listener may be too late for it).
  const handled = useRef(new Set<string>());
  useEffect(() => {
    if (Platform.OS === 'web' || !signedIn) return;
    const open = (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const id = response.notification.request.identifier;
      if (handled.current.has(id)) return;
      handled.current.add(id);
      const data = response.notification.request.content.data as {
        notificationId?: string;
        deepLink?: string;
      };
      if (data.notificationId)
        void markRead({ ids: [data.notificationId] }).then((r) => r.ok && setUnread(r.data.count));
      router.push(routeFor(data.deepLink));
    };
    void Notifications.getLastNotificationResponseAsync()
      .then(open)
      .catch(() => undefined);
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, [signedIn]);

  const value = useMemo(
    () => ({ unread, pushReady, refreshUnread, setUnread }),
    [unread, pushReady, refreshUnread],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

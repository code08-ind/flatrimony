/**
 * The member's safety state for the whole app (T5.6; FR-SAFE-02, 03; docs/06 §8.11): the live
 * session (refreshed when the app comes back and every minute while live, so the banner knows who
 * the texts reached), the phone's location while it is live (buffered, uploaded every minute or 20
 * fixes), starting, "I'm safe" and SOS.
 *
 * Location is read only while a session is live and only while the app is open (foreground
 * permission): background sharing needs Play's background-location declaration (docs/07 T5.6).
 * Locations go to the API only, never to logs.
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
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { isLive, shouldFlush } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { SafetyPoint, SafetySession, SosResponse } from '@flatrimony/shared';
import { useSession } from '../auth/session';
import { useT } from '../useT';
import { endSharing, fetchCurrent, newSosKey, sendPoints, sendSos, startSharing } from './api';

type Outcome = { ok: true } | { ok: false; problem: MessageKey };

export interface SafetyState {
  session: SafetySession | null;
  /** The link the contacts got, known only on the phone that started it (for "send it yourself"). */
  shareUrl: string | null;
  /** Location permission refused or the phone's location is off while sharing. */
  locationOff: boolean;
  start(meetupId?: string): Promise<Outcome>;
  end(): Promise<void>;
  /** SOS: always resolves; `response` null when it could not be sent (the screen then says call 112). */
  sos(meetupId?: string): Promise<SosResponse | null>;
  refresh(): Promise<void>;
  /** The last SOS's result, shown full screen until dismissed (`response` null: not sent). */
  sosResult: { response: SosResponse | null } | null;
  /** An SOS is on its way: the full screen says so, with 112 already on it. */
  sosSending: boolean;
  /** "I'm safe" did not reach the API: sharing goes on. */
  endFailed: boolean;
  dismissSos(): void;
}

const SafetyContext = createContext<SafetyState | null>(null);

export function useSafety(): SafetyState {
  const s = useContext(SafetyContext);
  if (!s) throw new Error('useSafety outside SafetyProvider');
  return s;
}

/** A fix from the phone, as the API takes it. */
const toPoint = (p: Location.LocationObject): SafetyPoint => ({
  recordedAt: new Date(p.timestamp).toISOString(),
  lat: p.coords.latitude,
  lng: p.coords.longitude,
  ...(p.coords.accuracy !== null && p.coords.accuracy >= 0 ? { accuracyM: p.coords.accuracy } : {}),
});

/** Resolves to `value` after `ms`, so nothing here can hold an SOS up. */
const after = <T,>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/**
 * One fix, at most `timeoutMs` in all; null if none. With `ask`, the permission dialog may show
 * (starting to share); without it (SOS) only a permission already given is used: an SOS never
 * waits on a dialog.
 */
async function oneFix(timeoutMs: number, ask: boolean): Promise<Location.LocationObject | null> {
  const read = async () => {
    try {
      const perm = ask
        ? await Location.requestForegroundPermissionsAsync()
        : await Location.getForegroundPermissionsAsync();
      if (perm.status !== 'granted') return null;
      const last = await Location.getLastKnownPositionAsync({ maxAge: 2 * 60_000 });
      if (last) return last;
      return await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    } catch {
      return null;
    }
  };
  return Promise.race([read(), after(timeoutMs, null)]);
}

export function SafetyProvider({ children }: { children: ReactNode }) {
  const { session: auth } = useSession();
  const { locale } = useT();
  const [session, setSession] = useState<SafetySession | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [locationOff, setLocationOff] = useState(false);
  const [sosResult, setSosResult] = useState<{ response: SosResponse | null } | null>(null);
  const [sosSending, setSosSending] = useState(false);
  const sendingSos = useRef(false);
  const [endFailed, setEndFailed] = useState(false);
  const buffer = useRef<SafetyPoint[]>([]);
  const lastFlush = useRef(Date.now());
  const signedIn = !!auth;

  const refresh = useCallback(async () => {
    if (!signedIn) return;
    const r = await fetchCurrent();
    if (!r.ok) return;
    setSession(r.data.session);
    if (!r.data.session) setShareUrl(null);
  }, [signedIn]);

  // On sign-in, when the app comes back, and every minute while live.
  useEffect(() => {
    if (!signedIn) {
      setSession(null);
      setShareUrl(null);
      return;
    }
    void refresh();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void refresh();
    });
    return () => sub.remove();
  }, [signedIn, refresh]);

  const live = !!session && isLive(session, Date.now());
  const sessionId = live ? session!.id : null;

  useEffect(() => {
    if (!sessionId) return;
    const timer = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(timer);
  }, [sessionId, refresh]);

  // The session ends by itself at its end time.
  useEffect(() => {
    if (!session || !live) return;
    const ms = new Date(session.expiresAt).getTime() - Date.now();
    const timer = setTimeout(() => void refresh(), Math.max(1000, ms + 1000));
    return () => clearTimeout(timer);
  }, [session, live, refresh]);

  const flush = useCallback(
    async (id: string, force = false) => {
      const now = Date.now();
      if (!force && !shouldFlush(buffer.current.length, lastFlush.current, now)) return;
      if (buffer.current.length === 0) return;
      const batch = buffer.current.splice(0, 20);
      lastFlush.current = now;
      const r = await sendPoints(id, batch);
      if (!r.ok && r.status === 410) {
        buffer.current = [];
        void refresh();
      } else if (
        !r.ok &&
        (r.status === 'network' || (typeof r.status === 'number' && r.status >= 500))
      ) {
        // Kept for the next try (oldest first), within one batch's worth.
        buffer.current = [...batch, ...buffer.current].slice(-40);
      }
    },
    [refresh],
  );

  // While live: watch the location and upload it in batches.
  useEffect(() => {
    if (!sessionId) {
      buffer.current = [];
      setLocationOff(false);
      return;
    }
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (cancelled) return;
        if (perm.status !== 'granted') return setLocationOff(true);
        setLocationOff(false);
        sub = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 30_000, distanceInterval: 25 },
          (p) => {
            buffer.current.push(toPoint(p));
            void flush(sessionId);
          },
        );
        if (cancelled) sub.remove();
      } catch {
        if (!cancelled) setLocationOff(true);
      }
    })();
    const timer = setInterval(() => void flush(sessionId), 15_000);
    return () => {
      cancelled = true;
      sub?.remove();
      clearInterval(timer);
      void flush(sessionId, true);
    };
  }, [sessionId, flush]);

  const start = useCallback(
    async (meetupId?: string): Promise<Outcome> => {
      const r = await startSharing(locale, meetupId);
      if (!r.ok) return { ok: false, problem: r.problem };
      setSession(r.data);
      if (r.data.shareUrl) setShareUrl(r.data.shareUrl);
      // The first fix right away, so the contacts' page has a location from the start.
      const fix = await oneFix(5_000, true);
      if (fix) {
        buffer.current.push(toPoint(fix));
        void flush(r.data.id, true);
      }
      return { ok: true };
    },
    [locale, flush],
  );

  const end = useCallback(async () => {
    if (!session) return;
    setEndFailed(false);
    const r = await endSharing(session.id);
    // Still sharing: say so, and keep the button to try again.
    if (!r.ok && r.status !== 404 && r.status !== 410) return setEndFailed(true);
    buffer.current = [];
    setSession(null);
    setShareUrl(null);
    void refresh();
  }, [session, refresh]);

  const sos = useCallback(
    async (meetupId?: string) => {
      // One alert at a time: a second hold while the first is on its way is the same emergency.
      if (sendingSos.current) return null;
      sendingSos.current = true;
      setSosSending(true);
      const key = newSosKey();
      const fix = await oneFix(3_000, false);
      const body = {
        ...(fix
          ? {
              location: {
                lat: fix.coords.latitude,
                lng: fix.coords.longitude,
                ...(fix.coords.accuracy !== null && fix.coords.accuracy >= 0
                  ? { accuracyM: fix.coords.accuracy }
                  : {}),
              },
            }
          : {}),
        ...(meetupId ? { meetupId } : {}),
      };
      // Retries use the same key (never a second text): after a network failure, or a 409 while
      // the first try is still being answered. Whatever happens, the result screen shows 112.
      try {
        for (let i = 0; i < 3; i += 1) {
          const r = await sendSos(locale, key, body);
          if (r.ok) {
            setSession(r.data.session);
            if (r.data.session.shareUrl) setShareUrl(r.data.session.shareUrl);
            setSosResult({ response: r.data });
            return r.data;
          }
          if (r.status !== 'network' && r.status !== 409) break;
          await after(1_500, null);
        }
      } catch {
        // Falls through to "We couldn't send the alert. Call 112 now."
      } finally {
        sendingSos.current = false;
        setSosSending(false);
      }
      setSosResult({ response: null });
      return null;
    },
    [locale],
  );

  const dismissSos = useCallback(() => setSosResult(null), []);
  const value = useMemo<SafetyState>(
    () => ({
      session: live ? session : null,
      shareUrl,
      locationOff,
      start,
      end,
      sos,
      refresh,
      sosResult,
      sosSending,
      endFailed,
      dismissSos,
    }),
    [
      live,
      session,
      shareUrl,
      locationOff,
      start,
      end,
      sos,
      refresh,
      sosResult,
      sosSending,
      endFailed,
      dismissSos,
    ],
  );
  return <SafetyContext.Provider value={value}>{children}</SafetyContext.Provider>;
}

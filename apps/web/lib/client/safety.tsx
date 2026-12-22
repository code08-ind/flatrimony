'use client';

/**
 * Safety on the website (T5.6; FR-SAFE-01..03; docs/05 §8.12), as the Android app's
 * SafetyProvider: trusted contacts, the live safety session (refreshed every minute while live),
 * the browser's location while it is live (read only while a Flatrimony page is open, uploaded in
 * batches), starting, "I'm safe" and SOS. Locations go to the API only, never to logs.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { isLive, safetyProblem, shouldFlush } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import {
  CurrentSafetySession,
  SafetySession,
  SosResponse,
  TrustedContact,
  TrustedContactList,
  type SafetyPoint,
} from '@flatrimony/shared';
import { api, NetworkError } from './api';
import { useT } from './app-context';

type Locale = 'en' | 'hi';
type Result<T> =
  { ok: true; data: T } | { ok: false; problem: MessageKey; status: number | 'network' };
type Schema<T> = { safeParse: (v: unknown) => { success: true; data: T } | { success: false } };

async function call<T>(
  path: string,
  init: Parameters<typeof api>[1],
  schema: Schema<T> | null,
): Promise<Result<T>> {
  try {
    const res = await api(path, init);
    if (res.status >= 200 && res.status < 300) {
      if (!schema) return { ok: true, data: undefined as T };
      const parsed = schema.safeParse(res.body);
      if (parsed.success) return { ok: true, data: parsed.data };
    }
    return { ok: false, problem: safetyProblem(res.status, res.body), status: res.status };
  } catch (err) {
    if (err instanceof NetworkError)
      return { ok: false, problem: safetyProblem('network'), status: 'network' };
    throw err;
  }
}

export const fetchContacts = () => call('/me/trusted-contacts', {}, TrustedContactList);
export const addContact = (name: string, phone: string) =>
  call('/me/trusted-contacts', { method: 'POST', body: { name, phone } }, TrustedContact);
export const removeContact = (id: string) =>
  call<void>(`/me/trusted-contacts/${id}`, { method: 'DELETE' }, null);
const fetchCurrent = () => call('/safety/sessions/current', {}, CurrentSafetySession);
const startSharing = (locale: Locale, meetupId?: string) =>
  call(
    '/safety/sessions',
    { method: 'POST', locale, body: { type: 'visit', ...(meetupId ? { meetupId } : {}) } },
    SafetySession,
  );
const sendPoints = (id: string, points: SafetyPoint[]) =>
  call<{ accepted: number }>(
    `/safety/sessions/${id}/locations`,
    { method: 'POST', body: { points } },
    { safeParse: (v) => ({ success: true, data: v as { accepted: number } }) },
  );
const endSharing = (id: string) =>
  call(`/safety/sessions/${id}/end`, { method: 'POST' }, SafetySession);
const sendSos = (
  locale: Locale,
  key: string,
  body: { location?: { lat: number; lng: number; accuracyM?: number }; meetupId?: string },
) => call('/safety/sos', { method: 'POST', locale, body, idempotencyKey: key }, SosResponse);

const toPoint = (p: GeolocationPosition): SafetyPoint => ({
  recordedAt: new Date(p.timestamp).toISOString(),
  lat: p.coords.latitude,
  lng: p.coords.longitude,
  ...(p.coords.accuracy >= 0 ? { accuracyM: p.coords.accuracy } : {}),
});

const after = <T,>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/** One fix within `timeoutMs`, or null (no permission, location off, or too slow). */
function oneFix(timeoutMs: number): Promise<GeolocationPosition | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve(null);
  return Promise.race([
    new Promise<GeolocationPosition | null>((resolve) =>
      navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), {
        enableHighAccuracy: true,
        maximumAge: 120_000,
        timeout: timeoutMs,
      }),
    ),
    after(timeoutMs, null),
  ]);
}

type Outcome = { ok: true } | { ok: false; problem: MessageKey };

export interface SafetyState {
  session: SafetySession | null;
  shareUrl: string | null;
  locationOff: boolean;
  start(meetupId?: string): Promise<Outcome>;
  end(): Promise<void>;
  sos(meetupId?: string): Promise<SosResponse | null>;
  sosResult: { response: SosResponse | null } | null;
  /** An SOS is on its way: the dialog says so, with 112 already on it. */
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

export function SafetyProvider({ signedIn, children }: { signedIn: boolean; children: ReactNode }) {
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

  const refresh = useCallback(async () => {
    if (!signedIn) return;
    const r = await fetchCurrent();
    if (!r.ok) return;
    setSession(r.data.session);
    if (!r.data.session) setShareUrl(null);
  }, [signedIn]);

  useEffect(() => {
    if (!signedIn) return;
    void refresh();
    const onVisible = () => document.visibilityState === 'visible' && void refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [signedIn, refresh]);

  const live = !!session && isLive(session, Date.now());
  const sessionId = live ? session!.id : null;

  useEffect(() => {
    if (!sessionId) return;
    const timer = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(timer);
  }, [sessionId, refresh]);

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
      )
        buffer.current = [...batch, ...buffer.current].slice(-40);
    },
    [refresh],
  );

  // While live: watch the browser's location and upload it in batches.
  useEffect(() => {
    if (!sessionId) {
      buffer.current = [];
      setLocationOff(false);
      return;
    }
    if (!navigator.geolocation) {
      setLocationOff(true);
      return;
    }
    const watch = navigator.geolocation.watchPosition(
      (p) => {
        setLocationOff(false);
        buffer.current.push(toPoint(p));
        void flush(sessionId);
      },
      () => setLocationOff(true),
      { enableHighAccuracy: true, maximumAge: 30_000 },
    );
    const timer = setInterval(() => void flush(sessionId), 15_000);
    return () => {
      navigator.geolocation.clearWatch(watch);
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
      const fix = await oneFix(5_000);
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
      const key = crypto.randomUUID();
      // A location only if the browser already allows it: an SOS never waits on a prompt for long.
      const fix = await oneFix(3_000);
      const body = {
        ...(fix
          ? {
              location: {
                lat: fix.coords.latitude,
                lng: fix.coords.longitude,
                ...(fix.coords.accuracy >= 0 ? { accuracyM: fix.coords.accuracy } : {}),
              },
            }
          : {}),
        ...(meetupId ? { meetupId } : {}),
      };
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
      sosResult,
      sosSending,
      endFailed,
      dismissSos,
    ],
  );
  return <SafetyContext.Provider value={value}>{children}</SafetyContext.Provider>;
}

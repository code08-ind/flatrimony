import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { isAuthRetryableFetchError, type Session } from '@supabase/supabase-js';
import { supabase } from '../supabase';
import { ProfileLoadError } from '../ui/ProfileLoadError';

/** A start that takes longer than this without an answer is treated as having no connection. */
const START_TIMEOUT_MS = 8_000;

interface SessionState {
  session: Session | null;
  loading: boolean;
}

const SessionContext = createContext<SessionState>({ session: null, loading: true });

/** Tracks the Supabase session (restored from secure storage on launch). */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ session: null, loading: !!supabase });
  /** The saved session could not be renewed for want of a connection: not the same as signed out. */
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setOffline(false);
    setAttempt((a) => a + 1);
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    let answered = false;
    const slow = setTimeout(() => {
      if (active && !answered) setOffline(true);
    }, START_TIMEOUT_MS);
    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        answered = true;
        if (!active) return;
        if (!data.session && error && isAuthRetryableFetchError(error)) return setOffline(true);
        setOffline(false);
        setState({ session: data.session, loading: false });
      })
      // Unreadable storage: start signed out rather than stay on the splash forever.
      .catch(() => {
        answered = true;
        if (active) setState({ session: null, loading: false });
      });
    return () => {
      active = false;
      clearTimeout(slow);
    };
  }, [attempt]);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    const auth = supabase.auth;
    const { data } = auth.onAuthStateChange((event, session) => {
      // The first event says "no session" when offline too; getSession above tells them apart.
      if (!active || (event === 'INITIAL_SESSION' && !session)) return;
      setOffline(false);
      setState({ session, loading: false });
    });
    // Refresh tokens only while the app is in the foreground (Supabase's React Native guidance):
    // timers are paused in the background, so refresh at once on return.
    const appState =
      Platform.OS === 'web'
        ? null
        : AppState.addEventListener('change', (next) => {
            if (next === 'active') void auth.startAutoRefresh();
            else void auth.stopAutoRefresh();
          });
    return () => {
      active = false;
      data.subscription.unsubscribe();
      appState?.remove();
    };
  }, []);

  return (
    <SessionContext.Provider value={state}>
      {offline ? <ProfileLoadError onRetry={retry} /> : children}
    </SessionContext.Provider>
  );
}

export const useSession = () => useContext(SessionContext);

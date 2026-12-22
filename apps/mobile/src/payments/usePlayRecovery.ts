import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { recoverPlayPurchases } from './play';

/** Not more often than this while the app is opened and closed. */
const EVERY_MS = 60_000;

/**
 * Finishes Play purchases whenever a signed-in member opens the app or comes back to it (T16.8). A
 * payment can clear long after the checkout closed, and Google refunds a purchase nobody confirmed
 * within 3 days, so this must not wait for a visit to the Move Pass screen.
 */
export function usePlayRecovery(signedIn: boolean): void {
  useEffect(() => {
    if (!signedIn || Platform.OS !== 'android') return;
    let last = 0;
    const run = () => {
      if (Date.now() - last < EVERY_MS) return;
      last = Date.now();
      void recoverPlayPurchases();
    };
    run();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') run();
    });
    return () => sub.remove();
  }, [signedIn]);
}

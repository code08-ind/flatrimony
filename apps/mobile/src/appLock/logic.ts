/**
 * The optional app lock (docs/01 §security: "Optional app lock (PIN or biometric) for the app
 * itself"): when it locks, as pure functions (unit tested).
 */

/** Back within a minute (a call, a glance at another app): no new unlock. */
export const APP_LOCK_GRACE_MS = 60_000;

/** The stored setting (on this phone only; never sent to the API). */
export const APP_LOCK_KEY = 'flatrimony.appLock';

/**
 * Lock again on return to the foreground? Only when the lock is on, there is a signed-in session,
 * and the app was in the background longer than the grace period.
 */
export function lockOnReturn(input: {
  enabled: boolean;
  signedIn: boolean;
  backgroundedAt: number | null;
  now: number;
  graceMs?: number;
}): boolean {
  if (!input.enabled || !input.signedIn || input.backgroundedAt === null) return false;
  return input.now - input.backgroundedAt > (input.graceMs ?? APP_LOCK_GRACE_MS);
}

/** Lock when the app starts? Whenever the lock is on and someone is signed in. */
export const lockOnStart = (enabled: boolean, signedIn: boolean) => enabled && signedIn;

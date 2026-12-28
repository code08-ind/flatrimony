import { secondsLeft } from './countdown.js';

/**
 * The address a code was just requested for, kept in memory only. Passing it as a route param would
 * put the address in the URL (and, on web, in browser history), which the privacy rules forbid.
 * Lost on app restart by design: the user simply enters the address again.
 */
export interface PendingSignIn {
  email: string;
  sentAt: number;
}

let pending: PendingSignIn | null = null;

export const setPendingSignIn = (value: PendingSignIn | null) => {
  pending = value;
};
export const getPendingSignIn = (): PendingSignIn | null => pending;

/** True while the code already sent to this address can still be used and a resend is not allowed. */
export function codeStillFresh(value: PendingSignIn | null, email: string, now: number): boolean {
  return value?.email === email && secondsLeft(value.sentAt, now) > 0;
}

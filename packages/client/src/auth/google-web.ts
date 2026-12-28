/**
 * Google sign-in in a browser tab (the website and admin): this tab goes to Google and comes back
 * to the same page with a one-time code. What the trip needs (the PKCE secret and where to go
 * after) waits in this tab's session storage, and is taken out once.
 */
import {
  authorizeUrl,
  createPkce,
  exchangeCode,
  readReturn,
  type AuthServer,
  type ExchangeResult,
} from './google.js';

const KEY = 'flatrimony.google';

/** The few browser things used, so this file needs no DOM types and tests need no browser. */
export interface GoogleTab {
  storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  };
  random(): Uint8Array;
  sha256(text: string): Promise<Uint8Array>;
}

/** The address to send this tab to. */
export async function startGoogle(
  tab: GoogleTab,
  server: AuthServer,
  returnTo: string,
  after: string,
): Promise<string> {
  const pkce = await createPkce(tab.random(), (text) => tab.sha256(text));
  tab.storage.setItem(KEY, JSON.stringify({ verifier: pkce.verifier, after }));
  return authorizeUrl(server, returnTo, pkce);
}

export type GoogleFinish =
  | { ok: true; session: Extract<ExchangeResult, { ok: true }>['session']; after: string | null }
  /** `cancelled`: they closed Google's page; nothing to say. */
  | { ok: false; reason: 'cancelled' | 'network' | 'failed' };

/** Null when `url` is not a return from Google. */
export async function finishGoogle(
  tab: GoogleTab,
  server: AuthServer,
  fetch: Parameters<typeof exchangeCode>[1],
  url: string,
): Promise<GoogleFinish | null> {
  const back = readReturn(url);
  if (!back) return null;
  const kept = tab.storage.getItem(KEY);
  tab.storage.removeItem(KEY);
  if ('cancelled' in back) return { ok: false, reason: 'cancelled' };
  if ('failed' in back) return { ok: false, reason: 'failed' };
  let trip: { verifier?: unknown; after?: unknown } = {};
  try {
    trip = (JSON.parse(kept ?? '{}') ?? {}) as typeof trip;
  } catch {
    // Not ours: treated as a trip nobody here started.
  }
  // Without the secret this tab did not ask for that code.
  if (typeof trip.verifier !== 'string') return { ok: false, reason: 'failed' };
  const result = await exchangeCode(server, fetch, back.code, trip.verifier);
  if (!result.ok) return result;
  return {
    ok: true,
    session: result.session,
    after: typeof trip.after === 'string' ? trip.after : null,
  };
}

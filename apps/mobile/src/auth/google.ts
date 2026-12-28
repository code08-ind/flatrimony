/**
 * Sign in with Google on Android (FR-AUTH-01): Google's page in the phone's browser, then back to
 * the app with a one-time code. PKCE: another app that catches our address cannot use that code
 * without the secret kept here (packages/client/src/auth/google.ts).
 *
 * Not in the design preview (the app's web build): the website has its own sign-in.
 */
import { Platform } from 'react-native';
import {
  CryptoDigestAlgorithm,
  CryptoEncoding,
  digestStringAsync,
  getRandomBytes,
} from 'expo-crypto';
import { openAuthSessionAsync } from 'expo-web-browser';
import {
  authorizeUrl,
  bannedAfterGoogle,
  createPkce,
  exchangeCode,
  fetchWithTimeout,
  googleEnabled,
  readReturn,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { authConfigured, config } from '../config';
import { getDeviceId } from '../device';
import { supabase } from '../supabase';
import { GOOGLE_RETURN } from './googleReturn';

const sha256 = async (text: string) => {
  const hex = await digestStringAsync(CryptoDigestAlgorithm.SHA256, text, {
    encoding: CryptoEncoding.HEX,
  });
  return Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
};

/** Whether to show the button: Google is on in Supabase, on a real Android phone. */
export const offersGoogle = async (): Promise<boolean> =>
  Platform.OS !== 'web' &&
  authConfigured &&
  googleEnabled(config, (url, init) => fetchWithTimeout(url, init));

export type GoogleOutcome =
  /** `cancelled`: they closed the page; nothing to say. */
  | { kind: 'signed_in' }
  | { kind: 'cancelled' }
  | { kind: 'banned'; email: string }
  | { kind: 'error'; key: MessageKey };

export async function signInWithGoogle(): Promise<GoogleOutcome> {
  if (!supabase) return { kind: 'error', key: 'auth.errors.notConfigured' };
  const failed = { kind: 'error', key: 'auth.google.failed' } as const;
  try {
    const pkce = await createPkce(getRandomBytes(32), sha256);
    const visit = await openAuthSessionAsync(
      authorizeUrl(config, GOOGLE_RETURN, pkce),
      GOOGLE_RETURN,
    );
    if (visit.type !== 'success') return { kind: 'cancelled' };
    const back = readReturn(visit.url);
    if (!back || 'failed' in back) return failed;
    if ('cancelled' in back) return { kind: 'cancelled' };
    const result = await exchangeCode(
      config,
      (url, init) => fetchWithTimeout(url, init),
      back.code,
      pkce.verifier,
    );
    if (!result.ok)
      return result.reason === 'network' ? { kind: 'error', key: 'auth.errors.network' } : failed;
    const { email, accessToken, refreshToken } = result.session;
    const guard = {
      fetch: (
        url: string,
        init: { method: string; headers: Record<string, string>; body: string },
      ) => fetchWithTimeout(url, init),
      apiUrl: config.apiUrl,
      deviceId: await getDeviceId(),
      appVersion: config.appVersion,
      platform: 'android' as const,
    };
    if (await bannedAfterGoogle(guard, email)) return { kind: 'banned', email };
    // The session change routes the member onward (app/(auth)/_layout.tsx).
    const { error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    return error ? failed : { kind: 'signed_in' };
  } catch {
    return failed;
  }
}

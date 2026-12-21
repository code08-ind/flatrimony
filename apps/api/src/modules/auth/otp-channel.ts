/**
 * Where the next sign-in code should go (T16.1). Supabase's Send SMS hook payload carries no
 * channel (only `user` and `sms.otp`), so the app says it to POST /v1/auth/otp-guard just before
 * asking Auth for the code, and the hook reads it back here by the phone's HMAC. Kept briefly in
 * memory, like the guard's own counters; with no entry the hook uses WhatsApp, then SMS.
 */
import type { IdentifierHasher } from '../../lib/hashing.js';
import type { OtpChannel } from '../../lib/sms.js';

export interface OtpChannelPref {
  channel: OtpChannel;
  language?: 'en' | 'hi';
}

export interface OtpChannelPrefs {
  set(phone: string, pref: OtpChannelPref): void;
  get(phone: string): OtpChannelPref | undefined;
}

export function memoryOtpChannelPrefs(opts: {
  hasher: IdentifierHasher;
  ttlMs?: number;
  now?: () => number;
}): OtpChannelPrefs {
  const ttl = opts.ttlMs ?? 3 * 60_000;
  const now = opts.now ?? Date.now;
  const map = new Map<string, { pref: OtpChannelPref; at: number }>();
  const key = (phone: string) => opts.hasher('phone', phone).toString('hex');
  return {
    set(phone, pref) {
      const t = now();
      if (map.size > 5_000) for (const [k, v] of map) if (t - v.at > ttl) map.delete(k);
      if (map.size > 20_000) map.clear();
      map.set(key(phone), { pref, at: t });
    },
    get(phone) {
      const e = map.get(key(phone));
      return e && now() - e.at <= ttl ? e.pref : undefined;
    },
  };
}

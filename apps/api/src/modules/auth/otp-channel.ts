/**
 * Where the next sign-in code should go (T16.1). Supabase's Send SMS hook payload carries no
 * channel (only `user` and `sms.otp`), so the app says it to POST /v1/auth/otp-guard just before
 * asking Auth for the code, and the hook reads it back here by the phone's HMAC. The two requests
 * can reach different API instances, so it is kept in Postgres (private.otp_channel_prefs,
 * migration 0064) for a few minutes; with no entry the hook uses WhatsApp, then SMS.
 *
 * Only a preference: a store that fails or is slow must never stop the code, so callers use
 * `savePref` and `readPref`.
 */
import { sql } from 'kysely';
import type { OtpChannel } from '@flatrimony/texting';
import type { Database } from '../../lib/db.js';
import type { IdentifierHasher } from '../../lib/hashing.js';

export interface OtpChannelPref {
  channel: OtpChannel;
  language?: 'en' | 'hi';
}

export interface OtpChannelPrefs {
  set(phone: string, pref: OtpChannelPref): Promise<void>;
  get(phone: string): Promise<OtpChannelPref | undefined>;
}

const TTL_MS = 3 * 60_000;
/** The hook has 5 s in all, so a slow store gives up its say quickly. */
const STORE_TIMEOUT_MS = 400;

interface StoreOptions {
  hasher: IdentifierHasher;
  ttlMs?: number;
  now?: () => number;
}

/** Local development and tests without a database. */
export function memoryOtpChannelPrefs(opts: StoreOptions): OtpChannelPrefs {
  const ttl = opts.ttlMs ?? TTL_MS;
  const now = opts.now ?? Date.now;
  const map = new Map<string, { pref: OtpChannelPref; at: number }>();
  const key = (phone: string) => opts.hasher('phone', phone).toString('hex');
  return {
    async set(phone, pref) {
      const t = now();
      if (map.size > 5_000) for (const [k, v] of map) if (t - v.at > ttl) map.delete(k);
      if (map.size > 20_000) map.clear();
      map.set(key(phone), { pref, at: t });
    },
    async get(phone) {
      const e = map.get(key(phone));
      return e && now() - e.at <= ttl ? e.pref : undefined;
    },
  };
}

export function pgOtpChannelPrefs(db: Database, opts: StoreOptions): OtpChannelPrefs {
  const ttl = opts.ttlMs ?? TTL_MS;
  const now = opts.now ?? Date.now;
  return {
    async set(phone, pref) {
      const expires = new Date(now() + ttl);
      await sql`
        insert into private.otp_channel_prefs (phone_hash, channel, language, expires_at)
        values (${opts.hasher('phone', phone)}, ${pref.channel}, ${pref.language ?? null}, ${expires})
        on conflict (phone_hash) do update
          set channel = excluded.channel, language = excluded.language,
              expires_at = excluded.expires_at`.execute(db);
    },
    async get(phone) {
      const { rows } = await sql<{ channel: OtpChannel; language: 'en' | 'hi' | null }>`
        select channel, language from private.otp_channel_prefs
         where phone_hash = ${opts.hasher('phone', phone)}
           and expires_at >= ${new Date(now())}`.execute(db);
      const r = rows[0];
      return r
        ? { channel: r.channel, ...(r.language ? { language: r.language } : {}) }
        : undefined;
    },
  };
}

/** The answer in time, or undefined; `onError` gets the error's name only. */
async function inTime<T>(run: () => Promise<T>, onError: (name: string) => void) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error('timeout'), { name: 'StoreTimeout' })),
          STORE_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (err) {
    onError((err as Error).name);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export const savePref = (
  store: OtpChannelPrefs | undefined,
  phone: string,
  pref: OtpChannelPref,
  onError: (name: string) => void,
): Promise<void> => inTime(async () => store?.set(phone, pref), onError);

export const readPref = (
  store: OtpChannelPrefs | undefined,
  phone: string,
  onError: (name: string) => void,
): Promise<OtpChannelPref | undefined> => inTime(async () => store?.get(phone), onError);

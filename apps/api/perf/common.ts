/* eslint-disable no-console -- command-line tools: their reports are their output */
/**
 * What the performance runners share (T4.7 discovery, T6.7 load): the safety guard (local stack, or
 * a staging copy, never production), the database, the synthetic seed, and viewers signed in
 * through the real OTP flow (the local dev outbox) and onboarded through the API.
 */
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const here = dirname(fileURLToPath(import.meta.url));
export const DATABASE_URL = process.env.DATABASE_URL ?? '';
export const API = process.env.PERF_API_URL ?? 'http://localhost:8080';
export const SUPABASE_URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
};
export const isLocal = (url: string) =>
  ['localhost', '127.0.0.1', '::1', 'host.docker.internal'].includes(hostOf(url));

/**
 * The database must be local, or a staging copy (PERF_ALLOW_STAGING=1 and a host naming staging).
 * The deck phase signs viewers in through Supabase Auth and reads codes from the API's dev SMS
 * outbox, so it runs only when the database, Supabase and the API are all local: nothing is ever
 * texted to a real number, and the deck cache it empties is the one the API reads.
 */
export function guard(): { deck: boolean } {
  // pg also takes the host from the query string (?host=, ?hostaddr=): refuse those outright.
  const params = (() => {
    try {
      return new URL(DATABASE_URL).searchParams;
    } catch {
      return new URLSearchParams();
    }
  })();
  const hostInQuery = params.has('host') || params.has('hostaddr');
  // A staging copy: one label of the host is exactly "staging" (db.staging.example.com).
  const staging =
    process.env.PERF_ALLOW_STAGING === '1' && hostOf(DATABASE_URL).split('.').includes('staging');
  if (hostInQuery || (!isLocal(DATABASE_URL) && !staging)) {
    console.error(
      'Refusing to run: DATABASE_URL must point at the local stack, or at a staging copy with PERF_ALLOW_STAGING=1.',
    );
    process.exit(2);
  }
  return { deck: isLocal(DATABASE_URL) && isLocal(SUPABASE_URL) && isLocal(API) };
}

export async function withClient<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export const sqlFile = (name: string) => readFileSync(join(here, name), 'utf8');

export async function seedIfNeeded(): Promise<void> {
  const count = await withClient(async (c) => {
    const r = await c.query<{ n: string }>(
      "select count(*) as n from auth.users where phone like '9150%'",
    );
    return Number(r.rows[0]!.n);
  });
  if (count >= 50_000) return;
  if (count > 0) throw new Error('Partial synthetic data found: run with --cleanup first.');
  console.log('Seeding 50,000 members and 10,000 listings…');
  const t = performance.now();
  await withClient((c) => c.query(sqlFile('discovery-seed.sql')));
  console.log(`Seeded in ${((performance.now() - t) / 1000).toFixed(1)} s`);
}

export function anonKey(): string {
  if (process.env.PERF_SUPABASE_ANON_KEY) return process.env.PERF_SUPABASE_ANON_KEY;
  const file = join(here, '../../mobile/.env.local');
  if (existsSync(file)) {
    const line = readFileSync(file, 'utf8')
      .split('\n')
      .find((l) => l.startsWith('EXPO_PUBLIC_SUPABASE_ANON_KEY='));
    if (line) return line.slice(line.indexOf('=') + 1).trim();
  }
  throw new Error('Set PERF_SUPABASE_ANON_KEY (pnpm dev:secrets writes it for the mobile app).');
}

export async function json(res: Response) {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok)
    throw new Error(
      `${res.url.replace(/\?.*/, '')} answered ${res.status} ${String(body?.code ?? '')} ${JSON.stringify(body?.errors ?? '')}`,
    );
  return body ?? {};
}

/**
 * A viewer signed in through the real OTP flow (the local dev outbox; see guard) and onboarded
 * through the API. Tagged `perf_viewer` in its app metadata straight away: cleanup removes viewers
 * by that tag, never by phone number.
 */
export async function signedInViewer(
  i: number,
  db: pg.Client,
): Promise<{ id: string; token: string; refreshToken: string }> {
  const anon = anonKey();
  const phone = `+919999${String(randomInt(0, 1e6)).padStart(6, '0')}`;
  const auth = (path: string, body: object) =>
    fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
      method: 'POST',
      headers: { apikey: anon, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(json);
  await auth('otp', { phone });
  const { otp } = (await fetch(`${API}/dev/sms-outbox/latest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone }),
  }).then(json)) as { otp: string };
  const session = (await auth('verify', { type: 'sms', phone, token: otp })) as {
    access_token: string;
    refresh_token: string;
    user: { id: string };
  };
  await db.query(
    `update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}') || '{"perf_viewer": true}'
      where id = $1`,
    [session.user.id],
  );
  const headers = {
    authorization: `Bearer ${session.access_token}`,
    'content-type': 'application/json',
    'x-app-platform': 'android',
    'x-app-version': '1.0.0',
  };
  const send = (path: string, method: 'POST' | 'PUT', body: object) =>
    fetch(`${API}/v1${path}`, { method, headers, body: JSON.stringify(body) }).then(json);
  await send('/me/bootstrap', 'POST', {
    displayName: `Perf viewer ${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i % 26]}`,
    dateOfBirth: '1998-05-05',
    intent: 'need_room',
    category: 'professional',
    locale: 'en',
    consents: [
      { purpose: 'terms', version: 'dev-draft' },
      { purpose: 'privacy', version: 'dev-draft' },
    ],
    device: { deviceId: `perf-viewer-${i}`, platform: 'android', appVersion: '1.0.0' },
  });
  // A broad seeker (three areas, the most allowed, and a wide budget): the heaviest decks to build.
  await send('/me/preferences', 'PUT', {
    budgetMinInr: 6000 + i * 500,
    budgetMaxInr: 40000,
    moveInFrom: '2026-12-01',
    moveInTo: '2027-01-31',
    leaseMonths: 11,
    flatmateGenderPref: 'any',
    areaIds: [1 + (i % 7), 1 + ((i + 2) % 7), 1 + ((i + 4) % 7)],
  });
  await send('/me/lifestyle', 'PUT', {
    bedtime: '23:00',
    wakeTime: '07:00',
    cleaning: 'weekly',
    smoking: 'no',
    pets: 'ok',
    food: 'non_veg',
  });
  return { id: session.user.id, token: session.access_token, refreshToken: session.refresh_token };
}

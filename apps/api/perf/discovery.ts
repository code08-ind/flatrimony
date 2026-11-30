/* eslint-disable no-console -- a command-line tool: the report is its output */
/**
 * Discovery performance test (T4.7; NFR-PERF-02; docs/04 §16).
 *
 *   pnpm --filter @flatrimony/api perf:discovery            seed if needed, measure, print a report
 *   pnpm --filter @flatrimony/api perf:discovery --cleanup  remove the synthetic data
 *
 * Targets: the candidate query < 150 ms p95 (docs/04 §16) and the deck endpoint ≤ 400 ms p95 for a
 * page of 20 cards (NFR-PERF-02). It seeds 50,000 members and 10,000 listings (discovery-seed.sql),
 * times both candidate functions for 200 viewers each, keeps EXPLAIN (ANALYZE, BUFFERS) of a typical
 * viewer per mode, then signs in a few viewers through the real OTP flow and times
 * `GET /v1/discover/deck` with an empty deck cache (the deck is built) and with a warm one.
 *
 * Runs against the local stack (DATABASE_URL on localhost), or a staging copy when
 * PERF_ALLOW_STAGING=1 and the database host names staging: never production. The deck phase runs
 * only when the database, Supabase (SUPABASE_URL) and the API (PERF_API_URL, default
 * http://localhost:8080) are all local: it uses the dev SMS outbox, so no code is ever texted, and
 * the Supabase anon key (PERF_SUPABASE_ANON_KEY, or the mobile app's .env.local). Prints no phone numbers,
 * codes or tokens. Set PERF_REPORT to a file path to keep the report.
 */
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? '';
const API = process.env.PERF_API_URL ?? 'http://localhost:8080';
const SUPABASE_URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const SQL_VIEWERS = Number(process.env.PERF_SQL_VIEWERS ?? 200);
const DECK_VIEWERS = Number(process.env.PERF_DECK_VIEWERS ?? 8);
const DECK_ROUNDS = Number(process.env.PERF_DECK_ROUNDS ?? 6);
const TARGET_SQL_MS = 150;
const TARGET_DECK_MS = 400;

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
};
const isLocal = (url: string) =>
  ['localhost', '127.0.0.1', '::1', 'host.docker.internal'].includes(hostOf(url));

/**
 * The database must be local, or a staging copy (PERF_ALLOW_STAGING=1 and a host naming staging).
 * The deck phase signs viewers in through Supabase Auth and reads codes from the API's dev SMS
 * outbox, so it runs only when the database, Supabase and the API are all local: nothing is ever
 * texted to a real number, and the deck cache it empties is the one the API reads.
 */
function guard(): { deck: boolean } {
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

async function withClient<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const sqlFile = (name: string) => readFileSync(join(here, name), 'utf8');

function stats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] ?? NaN;
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? NaN };
}

const ms = (n: number) => `${n.toFixed(1)} ms`;
/** No samples is a failure, not a pass. */
const passes = (x: ReturnType<typeof stats>, target: number) =>
  x.n > 0 && Number.isFinite(x.p95) && x.p95 <= target;
const row = (name: string, x: ReturnType<typeof stats>, target: number) =>
  `| ${name} | ${x.n} | ${ms(x.p50)} | ${ms(x.p95)} | ${ms(x.max)} | ${target} ms | ${passes(x, target) ? 'pass' : '**fail**'} |`;

async function seedIfNeeded(): Promise<void> {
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

/** Candidate SQL: each viewer once per mode after a warm-up, timed at the client. */
async function measureSql() {
  return withClient(async (c) => {
    const pick = async (where: string) =>
      (
        await c.query<{ id: string }>(
          `select p.id from public.profiles p join auth.users u on u.id = p.id
            where u.phone like '9150%' and ${where} order by md5(p.id::text) limit $1`,
          [SQL_VIEWERS],
        )
      ).rows.map((r) => r.id);
    const rooms = await pick("p.intent in ('need_room', 'pair_up')");
    const people = await pick('true');
    const time = async (fn: string, ids: string[]) => {
      for (const id of ids.slice(0, 10)) await c.query(`select * from ${fn}($1, 300)`, [id]);
      const samples: number[] = [];
      const sizes: number[] = [];
      for (const id of ids) {
        const t = performance.now();
        const r = await c.query(`select * from ${fn}($1, 300)`, [id]);
        samples.push(performance.now() - t);
        sizes.push(r.rowCount ?? 0);
      }
      return { ...stats(samples), avgRows: sizes.reduce((a, b) => a + b, 0) / sizes.length };
    };
    const roomsT = await time('private.discovery_rooms', rooms);
    const peopleT = await time('private.discovery_people', people);
    // A typical viewer's plan per mode: the function's body run as a statement (a call shows only
    // "Function Scan"), with the viewer and the row cap filled in.
    const explain = async (fn: string, id: string) => {
      const name = fn.split('.')[1]!;
      const src = (
        await c.query<{ prosrc: string }>(
          "select prosrc from pg_proc where proname = $1 and pronamespace = 'private'::regnamespace",
          [name],
        )
      ).rows[0]!.prosrc;
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('unexpected viewer id');
      const body = src.replace(/\bviewer\b/g, `'${id}'::uuid`).replace(/\bmax_rows\b/g, '300');
      return (
        await c.query<{ 'QUERY PLAN': string }>(`explain (analyze, buffers, costs off) ${body}`)
      ).rows
        .map((r) => r['QUERY PLAN'])
        .join('\n');
    };
    return {
      rooms: roomsT,
      people: peopleT,
      plans: {
        rooms: await explain('private.discovery_rooms', rooms[0]!),
        people: await explain('private.discovery_people', people[0]!),
      },
    };
  });
}

function anonKey(): string {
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

async function json(res: Response) {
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
async function signedInViewer(i: number, db: pg.Client): Promise<{ id: string; token: string }> {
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
  return { id: session.user.id, token: session.access_token };
}

async function measureDeck() {
  const viewers: { id: string; token: string }[] = [];
  await withClient(async (c) => {
    for (let i = 0; i < DECK_VIEWERS; i++) viewers.push(await signedInViewer(i, c));
  });
  const cold: Record<'rooms' | 'people', number[]> = { rooms: [], people: [] };
  const warm: number[] = [];
  const cards: number[] = [];
  const get = async (token: string, mode: string) => {
    const t = performance.now();
    const res = await fetch(`${API}/v1/discover/deck?mode=${mode}&limit=20`, {
      headers: {
        authorization: `Bearer ${token}`,
        'x-app-platform': 'android',
        'x-app-version': '1.0.0',
      },
    });
    const body = (await json(res)) as { data?: unknown[] };
    cards.push(body.data?.length ?? 0);
    return performance.now() - t;
  };
  await withClient(async (c) => {
    // Warm-up in both modes (connections, plans, JIT), not measured.
    for (const v of viewers) for (const mode of ['rooms', 'people']) await get(v.token, mode);
    cards.length = 0;
    for (let round = 0; round < DECK_ROUNDS; round++) {
      for (const v of viewers) {
        for (const mode of ['rooms', 'people'] as const) {
          // An empty cache: the deck is built (candidates, scoring, ranking, cache write).
          await c.query('delete from public.deck_cache where user_id = $1', [v.id]);
          cold[mode].push(await get(v.token, mode));
          // The same page again: served from the 10-minute cache.
          warm.push(await get(v.token, mode));
        }
      }
    }
  });
  return {
    rooms: stats(cold.rooms),
    people: stats(cold.people),
    warm: stats(warm),
    avgCards: cards.length ? cards.reduce((a, b) => a + b, 0) / cards.length : 0,
  };
}

const skipped = { n: 0, p50: NaN, p95: NaN, max: NaN };

async function main() {
  const { deck: deckAllowed } = guard();
  if (process.argv.includes('--cleanup')) {
    await withClient((c) => c.query(sqlFile('discovery-cleanup.sql')));
    console.log('Synthetic discovery data removed.');
    return;
  }
  await seedIfNeeded();
  const sql = await measureSql();
  // A deck-phase failure (an OTP limit, say) still reports the SQL timings, and fails the run.
  let deckError: string | null = null;
  const deck = deckAllowed
    ? await measureDeck().catch((err: unknown) => {
        deckError = err instanceof Error ? err.message : String(err);
        return { rooms: skipped, people: skipped, warm: skipped, avgCards: 0 };
      })
    : { rooms: skipped, people: skipped, warm: skipped, avgCards: 0 };
  const report = [
    '## Discovery performance (T4.7)',
    '',
    `Data: 50,000 members, 10,000 listings (2,000 live), ~300,000 swipes. ${new Date().toISOString()}`,
    '',
    '| Measure | Samples | p50 | p95 | Max | Target (p95) | Result |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    row('Candidate SQL, rooms', sql.rooms, TARGET_SQL_MS),
    row('Candidate SQL, people', sql.people, TARGET_SQL_MS),
    row('Deck endpoint, rooms, deck built', deck.rooms, TARGET_DECK_MS),
    row('Deck endpoint, people, deck built', deck.people, TARGET_DECK_MS),
    row('Deck endpoint, cached', deck.warm, TARGET_DECK_MS),
    '',
    deckError
      ? `Deck endpoint not measured: ${deckError}`
      : deckAllowed
        ? `Deck samples: ${DECK_VIEWERS} viewers × ${DECK_ROUNDS} rounds per mode, so each deck p95 rests on few samples; raise PERF_DECK_VIEWERS / PERF_DECK_ROUNDS for a firmer figure.`
        : 'Deck endpoint not measured: it needs the database, Supabase and the API all local (it signs viewers in through the dev SMS outbox).',
    '',
    `Candidates per viewer (average): rooms ${sql.rooms.avgRows.toFixed(0)}, people ${sql.people.avgRows.toFixed(0)}. Cards per page (average): ${deck.avgCards.toFixed(1)}.`,
    '',
    '### Plan: rooms (one viewer; the function body with the viewer as a literal, so indicative)',
    '```',
    sql.plans.rooms,
    '```',
    '',
    '### Plan: people (one viewer; indicative, as above)',
    '```',
    sql.plans.people,
    '```',
  ].join('\n');
  console.log(report);
  if (process.env.PERF_REPORT) writeFileSync(process.env.PERF_REPORT, report + '\n');
  const failed =
    [sql.rooms, sql.people].some((x) => !passes(x, TARGET_SQL_MS)) ||
    deckError !== null ||
    (deckAllowed && [deck.rooms, deck.people, deck.warm].some((x) => !passes(x, TARGET_DECK_MS)));
  process.exitCode = failed ? 1 : 0;
}

await main();

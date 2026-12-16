/* eslint-disable no-console -- a command-line tool: the report is its output */
/**
 * Load test (T6.7; NFR-PERF-01, 02; docs/03 §8, "Deck, swipes, messages at 5× expected peak").
 *
 *   pnpm --filter @flatrimony/api perf:load                     prepare, then run k6 at 5 × the peak
 *   PEAK_RPS=<n> pnpm --filter @flatrimony/api perf:load        the same with another peak
 *   LOAD_SMOKE=1 pnpm --filter @flatrimony/api perf:load        a short run at 5 requests a second
 *   pnpm --filter @flatrimony/api perf:discovery --cleanup      remove the synthetic data afterwards
 *
 * The expected peak (requests a second at the busiest hour) is PLANNED_PEAK_RPS, a planning
 * assumption the founder delegated (16 Dec 2026; docs/07 T6.7): revisit it with real traffic.
 * LOAD_MULTIPLIER (default 5) and LOAD_DURATION (default 5m, at most 10m:
 * access tokens last 15 minutes) tune the run.
 *
 * It seeds the discovery data if needed (perf/discovery-seed.sql: 50,000 members), signs in a pool
 * of synthetic members through the real OTP flow (perf/common.ts), sized so no member exceeds the
 * API's own per-member limits (docs/05 §6.3), marks them verified and pairs them into open chats,
 * then runs perf/k6/load.js. Load is spread over synthetic client IPs with the web proxy secret, as
 * the web app's server does, so the per-IP limit measures nothing here. Same safety guard as the
 * discovery runner: the local stack, or a staging copy; never production. Prints no phone numbers,
 * codes or tokens; the data file k6 reads is written to the OS temp folder, readable by you only,
 * and deleted after the run.
 */
import { spawn } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  API,
  DATABASE_URL,
  guard,
  here,
  seedIfNeeded,
  signedInViewer,
  withClient,
} from './common.js';

/** The share of iterations per scenario (k6 reads it from here). A swipe also loads a deck page. */
export const MIX = { deck: 0.35, swipe: 0.25, sendMessage: 0.15, readMessages: 0.15, matches: 0.1 };
/**
 * What each member may send, half the API's own per-member limits (docs/05 §6.3: 120 requests,
 * 60 swipes and 30 messages a minute), so a busy minute never trips a 429 and the run measures the
 * API, not its limits. Requests are spread over the pool in turn, not at random.
 */
const PER_MEMBER = { overall: 1.0, swipe: 0.5, message: 0.25 };
/** The local Supabase sends at most 30 codes an hour (shared with perf:discovery's viewers). */
const LOCAL_POOL_MAX = 24;
/** Share of the pool whose deck caches expire every 10 s, so decks are built during the run. */
const DECK_CHURN = 1 / 6;

function proxySecret(): string {
  if (process.env.WEB_PROXY_SECRET) return process.env.WEB_PROXY_SECRET;
  const file = join(here, '../.env.local');
  const line = existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .find((l) => l.startsWith('WEB_PROXY_SECRET='))
    : undefined;
  if (line) return line.slice(line.indexOf('=') + 1).trim();
  throw new Error('Set WEB_PROXY_SECRET (pnpm dev:secrets writes it for the API).');
}

/**
 * The planned peak, in requests a second at the busiest hour (docs/07 T6.7, S6): the 10,000 daily
 * active members of NFR-SCALE-01, 15 % of them in the busiest hour (1,500), each active about 10
 * minutes of it (250 at once), each making about one request every 5 seconds (deck pages, swipes,
 * chat polling): 50 a second. The load test runs at 5 × this (250). A planning assumption from the
 * PRD's scale target, not a measured number: revisit it with real traffic.
 */
export const PLANNED_PEAK_RPS = 50;

export function plan(env: NodeJS.ProcessEnv) {
  const smoke = env.LOAD_SMOKE === '1';
  const peak = env.PEAK_RPS === undefined ? PLANNED_PEAK_RPS : Number(env.PEAK_RPS);
  if (!smoke && !(peak > 0))
    throw new Error('PEAK_RPS is the peak in requests a second (above 0), or leave it unset.');
  const multiplier = smoke ? 1 : Number(env.LOAD_MULTIPLIER ?? 5);
  if (!Number.isFinite(multiplier) || multiplier <= 0)
    throw new Error('LOAD_MULTIPLIER is a number above 0 (5 by default).');
  if (!smoke && !Number.isFinite(peak)) throw new Error('PEAK_RPS is a number.');
  const total = smoke ? 5 : peak * multiplier;
  const duration = smoke ? '30s' : (env.LOAD_DURATION ?? '5m');
  const m = /^(\d+)([sm])$/.exec(duration);
  const seconds = m ? Number(m[1]) * (m[2] === 'm' ? 60 : 1) : NaN;
  // Tokens last 15 minutes and are issued before the run: 10 minutes leaves time to prepare.
  if (!(seconds > 0 && seconds <= 600))
    throw new Error(
      'LOAD_DURATION is like 30s or 5m, above 0 and at most 10m (access tokens last 15 minutes).',
    );
  // Every swipe also loads a deck page: requests are (1 + the swipe share) × the iteration rate.
  const requests = total * (1 + MIX.swipe);
  const pool = Math.max(
    2,
    Math.ceil(requests / PER_MEMBER.overall),
    Math.ceil((total * MIX.swipe) / PER_MEMBER.swipe),
    Math.ceil((total * MIX.sendMessage) / PER_MEMBER.message),
  );
  // Pairs for the chats.
  return { smoke, total, requests, duration, pool: pool + (pool % 2) };
}

async function main() {
  const { deck: local } = guard();
  const p = plan(process.env);
  if (!local)
    throw new Error(
      'The load test signs members in through the local dev SMS outbox: run it against the local stack (a staging run needs a pool of test numbers; docs/07 T6.7).',
    );
  if (p.pool > LOCAL_POOL_MAX)
    throw new Error(
      `${p.total} iterations a second needs ${p.pool} members; the local stack can sign in ${LOCAL_POOL_MAX} an hour (perf:discovery's viewers count too). Run the full test on staging, or a smaller one here.`,
    );
  const secret = proxySecret();
  await checkProxySecret(secret);
  console.log(
    `Load: ${p.total} iterations (${p.requests} requests) a second for ${p.duration}, ${p.pool} members.`,
  );
  await seedIfNeeded();

  const members = await withClient(async (db) => {
    const out: { id: string; token: string }[] = [];
    for (let i = 0; i < p.pool; i += 1) {
      const v = await signedInViewer(i, db);
      out.push({ id: v.id, token: v.token });
    }
    // Verified (chat needs both members verified, FR-CHAT-01) and paired into open chats, each
    // with a first message so the new-conversation cap is not what is measured.
    await db.query('begin');
    await db.query('set local session_replication_role = replica');
    await db.query(
      `update public.profiles set is_identity_verified = true, verified_gender = 'female'
        where id = any($1::uuid[])`,
      [out.map((m) => m.id)],
    );
    await db.query('commit');
    const matches: string[] = [];
    for (let i = 0; i + 1 < out.length; i += 2) {
      const [a, b] = [out[i]!.id, out[i + 1]!.id].sort();
      const id = randomUUID();
      await db.query(
        `insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
         values ($1, $2, $3, 'person', 80, '{}'::jsonb, 'chatting')`,
        [id, a, b],
      );
      await db.query(
        `insert into public.messages (match_id, sender_id, body, client_id) values ($1, $2, 'Hello', gen_random_uuid()),
           ($1, $3, 'Hi', gen_random_uuid())`,
        [id, a, b],
      );
      matches.push(id, id);
    }
    return out.map((m, i) => ({ ...m, matchId: matches[i]! }));
  });

  // The tokens and the proxy secret: in a folder of its own, readable by you only, removed at the
  // end however the run ends (Ctrl+C included).
  const dir = mkdtempSync(join(tmpdir(), 'flatrimony-load-'));
  const dataFile = join(dir, 'data.json');
  writeFileSync(dataFile, JSON.stringify({ members, secret, mix: MIX }), {
    mode: 0o600,
    flag: 'wx',
  });
  const clean = () => rmSync(dir, { recursive: true, force: true });
  process.on('exit', clean);

  // Decks expire for a share of the pool every 10 s, so the run measures deck builds too, not only
  // the 10-minute cache (discovery/service.ts).
  const churn = new pg.Client({ connectionString: DATABASE_URL });
  await churn.connect();
  const ids = members.map((m) => m.id);
  let turn = 0;
  const step = Math.max(1, Math.round(ids.length * DECK_CHURN));
  const timer = setInterval(() => {
    const some = ids.slice((turn * step) % ids.length, ((turn * step) % ids.length) + step);
    turn += 1;
    void churn
      .query('delete from public.deck_cache where user_id = any($1::uuid[])', [some])
      .catch(() => undefined);
  }, 10_000);

  try {
    process.exitCode = await new Promise<number>((done, fail) => {
      const k6 = spawn(
        'k6',
        [
          'run',
          '--quiet',
          '-e',
          `API=${API}`,
          '-e',
          `DATA=${dataFile}`,
          '-e',
          `RATE=${p.total}`,
          '-e',
          `DURATION=${p.duration}`,
          ...(process.env.LOAD_SUMMARY ? ['--summary-export', process.env.LOAD_SUMMARY] : []),
          join(here, 'k6/load.js'),
        ],
        { stdio: 'inherit' },
      );
      // Ctrl+C reaches k6 too (same terminal); this process waits for it and then cleans up.
      const forward = (sig: NodeJS.Signals) => () => k6.kill(sig);
      process.on('SIGINT', forward('SIGINT'));
      process.on('SIGTERM', forward('SIGTERM'));
      k6.on('error', (err) =>
        fail(
          new Error(
            `k6 could not start (${err.message}); install it: https://grafana.com/docs/k6/latest/set-up/install-k6/`,
          ),
        ),
      );
      k6.on('close', (code) => done(code ?? 1));
    });
  } finally {
    clearInterval(timer);
    await churn.end();
    clean();
  }
}

/** The API must honour the forwarded client IP (the web proxy secret), or all load shares one IP. */
async function checkProxySecret(secret: string) {
  const call = async (ip: string) => {
    const res = await fetch(`${API}/v1/config`, {
      headers: { 'x-flatrimony-proxy-secret': secret, 'x-flatrimony-client-ip': ip },
    });
    return Number(res.headers.get('ratelimit-remaining'));
  };
  const first = await call(`10.250.${randomInt(0, 250)}.${randomInt(1, 255)}`);
  const second = await call(`10.251.${randomInt(0, 250)}.${randomInt(1, 255)}`);
  // Two fresh IPs each start a full bucket; one shared bucket would go down by one.
  if (!(second >= first))
    throw new Error(
      'The API ignores the forwarded client IP: its WEB_PROXY_SECRET is unset or not this one (pnpm dev:secrets, then restart the API).',
    );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main();

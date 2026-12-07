/* eslint-disable no-console -- a command-line tool: the report is its output */
/**
 * Load test (T6.7; NFR-PERF-01, 02; docs/03 §8, "Deck, swipes, messages at 5× expected peak").
 *
 *   PEAK_RPS=<n> pnpm --filter @flatrimony/api perf:load        prepare, then run k6 at 5 × PEAK_RPS
 *   LOAD_SMOKE=1 pnpm --filter @flatrimony/api perf:load        a short run at 5 requests a second
 *   pnpm --filter @flatrimony/api perf:discovery --cleanup      remove the synthetic data afterwards
 *
 * The expected peak (requests a second at the busiest hour) is the founder's number (docs/07 T6.7);
 * nothing here assumes one. LOAD_MULTIPLIER (default 5) and LOAD_DURATION (default 5m, at most 10m:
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
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API, guard, here, seedIfNeeded, signedInViewer, withClient } from './common.js';

/** The share of requests per scenario (deck reads dominate; see perf/k6/load.js). */
export const MIX = { deck: 0.35, swipe: 0.25, sendMessage: 0.15, readMessages: 0.15, matches: 0.1 };
/** Per-member ceilings we stay well under: 2 a second overall, 1 swipe, 0.5 messages (docs/05 §6.3). */
const PER_MEMBER = { overall: 1.5, swipe: 0.8, message: 0.4 };
/** The local Supabase sends at most 30 codes an hour: a local pool stays below that. */
const LOCAL_POOL_MAX = 24;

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

export function plan(env: NodeJS.ProcessEnv) {
  const smoke = env.LOAD_SMOKE === '1';
  const peak = Number(env.PEAK_RPS);
  if (!smoke && !(peak > 0))
    throw new Error(
      "Set PEAK_RPS to the expected peak (requests a second; the founder's number), or LOAD_SMOKE=1 for a short local run.",
    );
  const multiplier = smoke ? 1 : Number(env.LOAD_MULTIPLIER ?? 5);
  const total = smoke ? 5 : peak * multiplier;
  const duration = smoke ? '30s' : (env.LOAD_DURATION ?? '5m');
  const minutes = /^(\d+)m$/.exec(duration)?.[1];
  if (!/^\d+[sm]$/.test(duration) || Number(minutes ?? 0) > 10)
    throw new Error(
      'LOAD_DURATION is like 30s or 5m, at most 10m (access tokens last 15 minutes).',
    );
  const pool = Math.max(
    2,
    Math.ceil(total / PER_MEMBER.overall),
    Math.ceil((total * MIX.swipe) / PER_MEMBER.swipe),
    Math.ceil((total * MIX.sendMessage) / PER_MEMBER.message),
  );
  // Pairs for the chats.
  return { smoke, total, duration, pool: pool + (pool % 2) };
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
      `${p.total} requests a second needs ${p.pool} members; the local stack can sign in ${LOCAL_POOL_MAX} an hour. Run the full test on staging.`,
    );
  console.log(`Load: ${p.total} requests a second for ${p.duration}, ${p.pool} members.`);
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

  const dataFile = join(tmpdir(), `flatrimony-load-${process.pid}.json`);
  writeFileSync(dataFile, JSON.stringify({ members, secret: proxySecret() }), { mode: 0o600 });
  try {
    const run = spawnSync(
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
    if (run.error)
      throw new Error(
        'k6 is not installed (https://grafana.com/docs/k6/latest/set-up/install-k6/).',
      );
    process.exitCode = run.status ?? 1;
  } finally {
    rmSync(dataFile, { force: true });
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) await main();

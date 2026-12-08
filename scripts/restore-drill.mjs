#!/usr/bin/env node
/* eslint-disable no-console -- CLI script: output is the point. */
// Backup restore drill (NFR-REL-02; docs/03 §16; T6.10). See docs/runbooks/restore-drill.md.
//
// Checks a restored copy of the database against its source: for the app's schemas (public,
// private, ref) the same tables, views, row-level security, policies, functions, triggers,
// constraints, indexes and client grants (by definition, not just by count); for every schema the
// tables and their row counts; the extensions; and the migration history. Prints a report with
// names, counts and timings only, never row contents.
//
// Two ways to run it:
//   dump and restore  node scripts/restore-drill.mjs --source-url <db> --target-url <empty scratch db>
//       dumps <db> with the Supabase CLI (roles, schema, data, migration history), restores into
//       the scratch project in one transaction, then verifies: row counts must match exactly.
//   verify only       node scripts/restore-drill.mjs --source-url <db> --target-url <restored db> --verify-only
//       for a project Supabase restored from a daily backup ("restore to a new project"): row
//       counts are listed, not compared (the backup is older); differences that later migrations
//       explain are notes, not failures.
//
// Options:
//   --target-psql '<json array>'  how to run psql against the target, e.g.
//                       '["docker","exec","-i","supabase_db_drill","psql","-U","postgres"]'
//                       (default: psql with the target's URL, its password in PGPASSWORD). The
//                       script checks that this reaches the same database as --target-url.
//   --restore-started <ISO time>  verify only: when the restore began, for the 4-hour RTO
//   --run-tests         run the API's database integration tests against the target (they write
//                       test rows). With --verify-only it also needs --scratch-confirm.
//   --scratch-confirm <host>      the target's host name, typed again: confirms the target is a
//                       scratch project the tests may write to
//   --allow-drift       dump and restore: list row-count differences instead of failing
//   --report <file>     also write the report (Markdown) to this file
//
// Safety: refuses a target that is the source, and (to restore) a target with any app tables,
// members or migration history. The dump holds personal data: it is written to a private temporary
// folder (mode 0700) and deleted on exit, on failure and on Ctrl+C.
import { spawn } from 'node:child_process';
import { createReadStream, readdirSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { Client } = createRequire(path.join(ROOT, 'apps/api/package.json'))('pg');

const APP_SCHEMAS = ['public', 'private', 'ref'];
const ALL_SCHEMAS = [...APP_SCHEMAS, 'auth', 'storage', 'supabase_migrations'];
const CLIENT_ROLES = ['anon', 'authenticated'];
const RTO_HOURS = 4; // docs/03 §16
const MAX_LINES = 20; // per kind of object in the report

function fail(message) {
  console.error(`restore drill: ${message}`);
  process.exit(2);
}

const { values: opts } = parseArgs({
  options: {
    'source-url': { type: 'string' },
    'target-url': { type: 'string' },
    'target-psql': { type: 'string' },
    'verify-only': { type: 'boolean', default: false },
    'restore-started': { type: 'string' },
    'run-tests': { type: 'boolean', default: false },
    'scratch-confirm': { type: 'string' },
    'allow-drift': { type: 'boolean', default: false },
    report: { type: 'string' },
  },
});

/** A postgres:// URL, checked up front (key=value connection strings are not accepted). */
function parseUrl(name) {
  const raw = opts[name];
  if (!raw) fail(`--${name} is required (see the header of this script)`);
  let u;
  try {
    u = new URL(raw);
  } catch {
    fail(`--${name} must be a postgres:// URL`);
  }
  if (!['postgres:', 'postgresql:'].includes(u.protocol))
    fail(`--${name} must be a postgres:// URL`);
  return u;
}
const sourceUrl = parseUrl('source-url');
const targetUrl = parseUrl('target-url');
const verifyOnly = opts['verify-only'];
/** host:port/db only: never the user or password. */
const describe = (u) => `${u.hostname}:${u.port || 5432}${u.pathname}`;

let psqlCommand;
if (opts['target-psql'] !== undefined) {
  try {
    psqlCommand = JSON.parse(opts['target-psql']);
  } catch {
    fail('--target-psql must be a JSON array of strings, e.g. ["psql","-U","postgres"]');
  }
  if (
    !Array.isArray(psqlCommand) ||
    !psqlCommand.length ||
    psqlCommand.some((a) => typeof a !== 'string' || !a)
  )
    fail('--target-psql must be a non-empty JSON array of strings');
}
/** psql for the target: the given command, or psql with the URL minus its password. */
function targetPsql() {
  if (psqlCommand) return { argv: psqlCommand, env: {} };
  const bare = new URL(targetUrl);
  const password = decodeURIComponent(bare.password);
  bare.password = '';
  return { argv: ['psql', bare.toString()], env: password ? { PGPASSWORD: password } : {} };
}

if (opts['run-tests'] && verifyOnly && opts['scratch-confirm'] !== targetUrl.hostname)
  fail(
    '--run-tests writes test rows: with --verify-only, also pass --scratch-confirm <the target host> to confirm it is a scratch project',
  );
let restoreStarted;
if (opts['restore-started'] !== undefined) {
  restoreStarted = Date.parse(opts['restore-started']);
  if (Number.isNaN(restoreStarted)) fail('--restore-started must be an ISO date and time');
}

// The dump folder is removed however the process ends.
let dumpDir;
const cleanUp = () => {
  if (dumpDir) rmSync(dumpDir, { recursive: true, force: true });
  dumpDir = undefined;
};
process.on('exit', cleanUp);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => {
    cleanUp();
    process.exit(130);
  });

const clock = () => performance.now();
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const timings = {};
async function timed(name, fn) {
  const t = clock();
  try {
    return await fn();
  } finally {
    timings[name] = clock() - t;
  }
}

async function connect(url) {
  const c = new Client({ connectionString: url.toString(), application_name: 'restore-drill' });
  await c.connect();
  return c;
}

const ID_SQL = `select system_identifier::text || '/' || current_database() as id from pg_control_system()`;

/**
 * Run a command; `input` writes its stdin. Settles once, on the first failure (exit code, spawn
 * error, a stdin write error such as EPIPE when psql stops early) or on success. Resolves stdout.
 */
function run(argv, { input, env = {}, inherit = false } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let out = '';
    let err = '';
    const done = (e) => {
      if (settled) return;
      settled = true;
      if (e) reject(e);
      else resolve(out);
    };
    const child = spawn(argv[0], argv.slice(1), {
      env: { ...process.env, ...env },
      stdio: [
        input ? 'pipe' : 'ignore',
        inherit ? 'inherit' : 'pipe',
        inherit ? 'inherit' : 'pipe',
      ],
    });
    child.stdout?.on('data', (d) => (out += d));
    child.stderr?.on('data', (d) => (err += d));
    child.on('error', done);
    child.on('close', (code) =>
      code === 0
        ? done()
        : done(
            new Error(
              `${path.basename(argv[0])} exited ${code}${err ? `: ${err.trim().slice(-600)}` : ''}`,
            ),
          ),
    );
    if (input) {
      child.stdin.on('error', () => {}); // EPIPE: the exit code reports the real failure
      input(child.stdin).catch(() => child.stdin.destroy());
    }
  });
}

async function q(db, text, params = []) {
  return (await db.query(text, params)).rows;
}
const keys = (rows) => new Set(rows.map((r) => r.k));

/** What must survive a restore. Keys hash definitions, so a changed object shows as a difference. */
async function snapshot(db) {
  const tables = await q(
    db,
    `select n.nspname as schema, c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as force
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname = any($1) and not c.relispartition
      order by 1, 2`,
    [ALL_SCHEMAS],
  );
  for (const t of tables)
    t.rows = Number(
      (await q(db, `select count(*) as n from ${ident(t.schema)}.${ident(t.name)}`))[0].n,
    );
  const app = [APP_SCHEMAS];
  const objects = {
    tables: keys(
      tables
        .filter((t) => APP_SCHEMAS.includes(t.schema))
        .map((t) => ({ k: `${t.schema}.${t.name} rls=${t.rls} force=${t.force}` })),
    ),
    views: keys(
      await q(
        db,
        `select n.nspname || '.' || c.relname || ' ' || c.relkind::text as k from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('v', 'm') and n.nspname = any($1)`,
        app,
      ),
    ),
    policies: keys(
      await q(
        db,
        `select schemaname || '.' || tablename || '.' || policyname || ' ' || cmd || ' ' ||
                md5(${norm("coalesce(qual, '') || '|' || coalesce(with_check, '')")} || '|' || roles::text) as k
           from pg_policies where schemaname = any($1)`,
        app,
      ),
    ),
    functions: keys(
      await q(
        db,
        `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' ||
                md5(p.prosrc || '|' || p.prosecdef::text || '|' ||
                    coalesce(array_to_string(p.proconfig, ','), '')) as k
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = any($1)`,
        app,
      ),
    ),
    triggers: keys(
      await q(
        db,
        `select n.nspname || '.' || c.relname || '.' || t.tgname || ' ' || t.tgenabled::text || ' ' ||
                md5(${norm('pg_get_triggerdef(t.oid)')}) as k
           from pg_trigger t join pg_class c on c.oid = t.tgrelid
           join pg_namespace n on n.oid = c.relnamespace
          where not t.tgisinternal and n.nspname = any($1)`,
        app,
      ),
    ),
    constraints: keys(
      await q(
        db,
        `select n.nspname || '.' || c.relname || '.' || k.conname || ' ' ||
                md5(${norm('pg_get_constraintdef(k.oid)')}) as k
           from pg_constraint k join pg_class c on c.oid = k.conrelid
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = any($1)`,
        app,
      ),
    ),
    indexes: keys(
      await q(
        db,
        `select schemaname || '.' || indexname || ' ' || md5(${norm('indexdef')}) as k
           from pg_indexes where schemaname = any($1)`,
        app,
      ),
    ),
    // From the ACLs themselves (information_schema hides grants the caller is not part of).
    'client grants': keys(
      await q(
        db,
        `select n.nspname || '.' || c.relname || ':' || g.grantee::regrole::text || ':' || g.privilege_type as k
           from pg_class c join pg_namespace n on n.oid = c.relnamespace,
                aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) g
          where c.relkind in ('r', 'p', 'v', 'm', 'S') and n.nspname = any($1)
            and g.grantee <> 0 and g.grantee::regrole::text = any($2)`,
        [APP_SCHEMAS, CLIENT_ROLES],
      ),
    ),
    'client function grants': keys(
      await q(
        db,
        `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || '):' ||
                case when g.grantee = 0 then 'PUBLIC' else g.grantee::regrole::text end as k
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
                aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) g
          where n.nspname = any($1)
            and (g.grantee = 0 or g.grantee::regrole::text = any($2))`,
        [APP_SCHEMAS, CLIENT_ROLES],
      ),
    ),
    extensions: keys(await q(db, `select extname as k from pg_extension`)),
  };
  const sequences = await q(
    db,
    `select schemaname || '.' || sequencename as name, coalesce(last_value, 0)::text as value
       from pg_sequences where schemaname = any($1)`,
    app,
  );
  const [{ ok: hasHistory }] = await q(
    db,
    `select to_regclass('supabase_migrations.schema_migrations') is not null as ok`,
  );
  const migrations = hasHistory
    ? (await q(db, `select version from supabase_migrations.schema_migrations order by 1`)).map(
        (r) => r.version,
      )
    : null;
  return { tables, objects, sequences, migrations };
}

/** SQL that drops brackets and spaces, which Postgres may print differently after a restore. */
function norm(expr) {
  return `regexp_replace(${expr}, '[()[:space:]]', '', 'g')`;
}

function ident(s) {
  return `"${String(s).replaceAll('"', '""')}"`;
}

function repoMigrations() {
  return readdirSync(path.join(ROOT, 'supabase/migrations'))
    .map((f) => f.split('_')[0])
    .filter((v) => /^\d+$/.test(v))
    .sort();
}

/** Supabase's documented logical backup: roles, schema, data (COPY), then the migration history. */
async function dump(dir) {
  const parts = [
    ['roles.sql', ['--role-only']],
    ['schema.sql', []],
    [
      'data.sql',
      [
        '--data-only',
        '--use-copy',
        '-x',
        'storage.buckets_vectors',
        '-x',
        'storage.vector_indexes',
      ],
    ],
    ['history_schema.sql', ['--schema', 'supabase_migrations']],
    ['history_data.sql', ['--data-only', '--use-copy', '--schema', 'supabase_migrations']],
  ];
  for (const [file, flags] of parts)
    await run([
      'pnpm',
      '--dir',
      ROOT,
      'exec',
      'supabase',
      'db',
      'dump',
      '--db-url',
      sourceUrl.toString(),
      ...flags,
      '-f',
      path.join(dir, file),
    ]);
  return parts.map(([file]) => path.join(dir, file));
}

/**
 * A fresh Supabase project's default privileges grant anon, authenticated and service_role
 * everything on each new table, sequence and function in `public`; pg_dump writes only the grants
 * that differ from Postgres's own defaults, so the migrations' revokes would be lost. After the
 * schema: revoke the client roles everywhere in the app schemas, then apply the dump's own
 * GRANT and REVOKE lines again, which leaves exactly the source's privileges.
 */
async function aclFix(schemaFile) {
  const schemas = APP_SCHEMAS.map((s) => `'${s}'`).join(', ');
  const grants = (await readFile(schemaFile, 'utf8'))
    .split('\n')
    .filter((l) =>
      new RegExp(
        `^(GRANT|REVOKE) .+ ON (TABLE|SEQUENCE|FUNCTION) "(${APP_SCHEMAS.join('|')})"\\.`,
      ).test(l),
    );
  return [
    '',
    'do $$ declare s text; begin',
    `  foreach s in array array[${schemas}] loop`,
    `    if to_regnamespace(s) is null then continue; end if;`,
    `    execute format('revoke all on all tables in schema %I from anon, authenticated, service_role', s);`,
    `    execute format('revoke all on all sequences in schema %I from anon, authenticated, service_role', s);`,
    `    execute format('revoke all on all functions in schema %I from anon, authenticated, service_role', s);`,
    '  end loop;',
    'end $$;',
    ...grants,
    '',
  ].join('\n');
}

/** One transaction: roles, schema, the source's privileges, then data and history with triggers off. */
async function restore(files) {
  const { argv, env } = targetPsql();
  const [roles, schema, data, historySchema, historyData] = files;
  const acl = await aclFix(schema);
  await run([...argv, '-q', '-X', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    env,
    input: async (stdin) => {
      const pipe = (f) =>
        new Promise((res, rej) => {
          const r = createReadStream(f);
          r.on('error', rej).on('end', res);
          stdin.once('error', rej);
          r.pipe(stdin, { end: false });
        });
      for (const f of [roles, schema]) await pipe(f);
      stdin.write(acl);
      stdin.write('\nset session_replication_role = replica;\n');
      for (const f of [data, historySchema, historyData]) await pipe(f);
      stdin.end();
    },
  });
}

function compare(source, target) {
  const problems = [];
  const notes = [];
  const repo = repoMigrations();
  const src = source.migrations ?? [];
  const tgt = target.migrations ?? [];
  const later = src.filter((v) => !tgt.includes(v));
  const extra = tgt.filter((v) => !src.includes(v));

  if (!src.length) problems.push('the source has no migration history');
  if (!tgt.length) problems.push('the target has no migration history');
  if (tgt.some((v) => !repo.includes(v)))
    problems.push('the target has migrations the repo does not know');
  if (extra.length) problems.push(`target migrations not in the source: ${extra.join(', ')}`);
  // Verify only: the backup may predate the source's latest migrations; what they changed is a note.
  const lenient = verifyOnly && later.length > 0;
  if (later.length)
    (verifyOnly ? notes : problems).push(
      `${later.length} source migration(s) not in the target (latest ${later.at(-1)})`,
    );
  if (tgt.at(-1) !== repo.at(-1))
    notes.push(`latest migration ${tgt.at(-1) ?? 'none'}; the repo's newest is ${repo.at(-1)}`);
  const structural = lenient ? notes : problems;

  for (const [kind, want] of Object.entries(source.objects)) {
    const have = target.objects[kind];
    const name = (k) => k.split(' ')[0];
    const lines = [
      ...[...want].filter((k) => !have.has(k)).map((k) => `${kind}: missing or changed ${name(k)}`),
      // A fresh project may have more extensions; anywhere else an extra object is a difference.
      ...(kind === 'extensions' ? [] : [...have].filter((k) => !want.has(k))).map(
        (k) => `${kind}: extra or changed ${name(k)}`,
      ),
    ];
    structural.push(...lines.slice(0, MAX_LINES));
    if (lines.length > MAX_LINES) structural.push(`${kind}: ${lines.length - MAX_LINES} more`);
  }

  const counts = !verifyOnly && !opts['allow-drift'] ? problems : notes;
  const key = (t) => `${t.schema}.${t.name}`;
  const there = new Map(target.tables.map((t) => [key(t), t]));
  for (const s of source.tables) {
    const t = there.get(key(s));
    if (!t) structural.push(`missing table ${key(s)}`);
    else if (s.rows !== t.rows) counts.push(`${key(s)}: ${t.rows} rows, source ${s.rows}`);
  }
  const seq = new Map(target.sequences.map((s) => [s.name, s.value]));
  for (const s of source.sequences)
    if (seq.get(s.name) !== s.value)
      counts.push(`sequence ${s.name}: ${seq.get(s.name) ?? 'missing'}, source ${s.value}`);
  return { problems, notes };
}

async function main() {
  const started = Date.now();
  const source = await connect(sourceUrl);
  const target = await connect(targetUrl);
  let before;
  let after;
  try {
    const [{ id: sourceId }] = await q(source, ID_SQL);
    const [{ id: targetId }] = await q(target, ID_SQL);
    if (sourceId === targetId) throw new Error('the target is the source database: refusing');

    if (!verifyOnly) {
      const [state] = await q(
        target,
        `select (select count(*) from information_schema.tables where table_schema = any($1))::int as tables,
                (select count(*) from auth.users)::int as members,
                to_regclass('supabase_migrations.schema_migrations') is not null as history`,
        [APP_SCHEMAS],
      );
      if (state.tables || state.members || state.history)
        throw new Error(
          `the target is not empty (${state.tables} app tables, ${state.members} members, migration history ${state.history ? 'present' : 'absent'}): restore needs a new project`,
        );
      // The psql that restores must reach the database just checked, not another one.
      const { argv, env } = targetPsql();
      const viaPsql = (await run([...argv, '-X', '-At', '-c', ID_SQL], { env })).trim();
      if (viaPsql !== targetId)
        throw new Error('--target-psql reaches a different database from --target-url: refusing');
    }

    before = await timed('snapshot source', () => snapshot(source));
    if (!verifyOnly) {
      dumpDir = await mkdtemp(path.join(tmpdir(), 'restore-drill-'));
      const files = await timed('dump', () => dump(dumpDir));
      await timed('restore', () => restore(files));
      cleanUp();
    }
    after = await timed('verify', () => snapshot(target));
  } finally {
    cleanUp();
    await source.end();
    await target.end();
  }
  const { problems, notes } = compare(before, after);

  if (opts['run-tests']) {
    // Only this child gets the target's URL. Supabase API settings are blanked so the storage
    // tests skip instead of writing to whatever project the shell points at.
    const env = { DATABASE_URL: targetUrl.toString() };
    for (const k of Object.keys(process.env)) if (k.startsWith('SUPABASE_')) env[k] = '';
    await timed('integration tests', () =>
      run(
        [
          'pnpm',
          '--dir',
          ROOT,
          '--filter',
          '@flatrimony/api',
          'exec',
          'vitest',
          'run',
          'test/integration',
        ],
        { env, inherit: true },
      ).catch(() => problems.push('integration tests failed (see their output above)')),
    );
  }

  const elapsed = Date.now() - started;
  const toUsable = restoreStarted ? Date.now() - restoreStarted : verifyOnly ? null : elapsed;
  if (toUsable !== null && toUsable > RTO_HOURS * 3_600_000)
    problems.push(`a usable copy took longer than the ${RTO_HOURS} h RTO`);
  const rows = (s) => s.tables.reduce((a, t) => a + t.rows, 0);
  const report = [
    `## Restore drill ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    '',
    `- Mode: ${verifyOnly ? 'verify a restored backup' : 'dump and restore'}`,
    `- Source: ${describe(sourceUrl)}; target: ${describe(targetUrl)}`,
    `- Tables: ${after.tables.length} (source ${before.tables.length}); rows: ${rows(after)} (source ${rows(before)})`,
    `- App objects compared by definition: ${Object.entries(after.objects)
      .map(([k, v]) => `${k} ${v.size}`)
      .join(', ')}`,
    `- Migrations: ${after.migrations?.length ?? 0}, latest ${after.migrations?.at(-1) ?? 'none'} (repo ${repoMigrations().at(-1)})`,
    `- Timings: ${Object.entries(timings)
      .map(([k, v]) => `${k} ${secs(v)}`)
      .join(', ')}; this run ${secs(elapsed)}`,
    toUsable === null
      ? '- RTO: not measured (pass --restore-started with the time the restore began)'
      : `- Time to a usable copy: ${secs(toUsable)} (RTO ${RTO_HOURS} h)`,
    `- Result: **${problems.length ? 'FAIL' : 'PASS'}**`,
    ...problems.map((p) => `  - problem: ${p}`),
    ...notes.map((n) => `  - note: ${n}`),
    '',
  ].join('\n');
  console.log(report);
  if (opts.report) await writeFile(opts.report, report);
  process.exitCode = problems.length ? 1 : 0;
}

main().catch((err) => {
  cleanUp();
  console.error(`restore drill failed: ${err.message}`);
  process.exit(1);
});

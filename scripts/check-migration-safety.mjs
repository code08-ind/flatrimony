#!/usr/bin/env node
/* eslint-disable no-console -- CLI script: output is the point. */
// Migration safety check (docs/03 §10.3 step 2, §11; T6.8). Production runs migrations before the
// new code, while the old code still serves, so a migration must be expand-only: it may add, never
// take away what the running version reads or writes.
//
//   node scripts/check-migration-safety.mjs [--base <git ref>] [--allow-contract]
//
// Looks at the migrations a branch adds or changes compared with --base (default origin/main):
//   - a migration that already exists must not change or disappear (docs/03 §11 rule 6: it may
//     have run in staging; write a new one);
//   - a new one must not drop, truncate, delete, rename or require anything (drop table/column/
//     function/type/view/extension, truncate, delete, rename, change a column's type, set not
//     null, add a required column without a default), DO blocks included, unless the pull request carries the `contract-migration` label (--allow-contract),
//     which says the release before it no longer uses what goes (expand → migrate → contract).
//   Not caught (review them by hand): new constraints or unique indexes on existing data, dropped
//   policies, revoked grants, newly enabled row-level security.
//
// Exit 1 with the reasons, 0 otherwise. CI passes --allow-contract when the label is set.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const MIGRATIONS = 'supabase/migrations/';

/**
 * Statements of a SQL file, lower-cased, without comments or string contents. Function bodies are
 * left out (they run later, when called); a DO block runs now, so its statements are included.
 */
export function statements(sql) {
  const out = [];
  let cur = '';
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    let m;
    if (rest.startsWith('--')) {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
    } else if (rest.startsWith('/*')) {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
    } else if ((m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest))) {
      const end = sql.indexOf(m[0], i + m[0].length);
      const body = sql.slice(i + m[0].length, end === -1 ? sql.length : end);
      if (/^\s*do\b/i.test(cur)) out.push(...statements(body).map(plpgsqlStatement));
      cur += ' $body$ ';
      i = end === -1 ? sql.length : end + m[0].length;
    } else if (/^[eE]'/.test(rest) && !/[A-Za-z0-9_]$/.test(cur)) {
      // An escape string: a backslash escapes the next character.
      let j = i + 2;
      while (j < sql.length && sql[j] !== "'")
        j += sql[j] === '\\' || (sql[j] === "'" && sql[j + 1] === "'") ? 2 : 1;
      cur += " '' ";
      i = j + 1;
    } else if (rest[0] === "'") {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
      cur += " '' ";
      i = j + 1;
    } else if (rest[0] === ';') {
      out.push(cur);
      cur = '';
      i += 1;
    } else {
      cur += rest[0];
      i += 1;
    }
  }
  out.push(cur);
  return out.map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean);
}

/** The SQL statement inside a PL/pgSQL line such as `begin if ... then alter table ...`. */
function plpgsqlStatement(s) {
  const parts = s.split(/\b(?:begin|then|else|loop)\b/);
  return parts.at(-1).trim();
}

/** `add column x ... not null` without a default: inserts from the running code would fail. */
function addsRequiredColumn(s) {
  if (!/^alter table\b/.test(s)) return false;
  return [...s.matchAll(/\badd (?:column )?(?:if not exists )?(?!constraint\b)[^,]*/g)].some(
    ([clause]) => /\bnot null\b/.test(clause) && !/\b(default|generated)\b/.test(clause),
  );
}

const RULES = [
  [
    /^drop (table|schema|type|domain|function|procedure|view|materialized view|sequence|extension|foreign table)\b/,
    'drops',
  ],
  [/^truncate\b/, 'truncates a table'],
  [/^delete from\b/, 'deletes rows'],
  [
    /^alter table\b.*\bdrop (column\b|(?!constraint\b|index\b|policy\b|trigger\b|default\b|not null\b|identity\b|expression\b)\w)/,
    'drops a column',
  ],
  [/^alter (table|type|view|materialized view|function|schema|sequence)\b.*\brename\b/, 'renames'],
  [/\balter column \S+ (set data )?type\b/, "changes a column's type"],
  [/\balter column \S+ set not null\b/, 'makes a column required'],
  [{ test: addsRequiredColumn }, 'adds a required column without a default'],
];

/** Why each statement of a new migration is not expand-only. */
export function findContractions(sql) {
  const found = [];
  for (const s of statements(sql))
    for (const [re, why] of RULES)
      if (re.test(s)) {
        found.push(`${why}: ${s.length > 120 ? `${s.slice(0, 117)}...` : s}`);
        break;
      }
  return found;
}

function main() {
  const { values } = parseArgs({
    options: {
      base: { type: 'string', default: 'origin/main' },
      'allow-contract': { type: 'boolean', default: false },
    },
  });
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const changes = git(
    'diff',
    '--name-status',
    '--no-renames',
    `${values.base}...HEAD`,
    '--',
    MIGRATIONS,
  )
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'));

  const problems = [];
  const contractions = [];
  for (const [status, file] of changes) {
    if (!file.endsWith('.sql')) continue;
    if (status !== 'A') {
      problems.push(
        `${file}: an existing migration was ${status === 'D' ? 'deleted' : 'changed'}; write a new migration instead (docs/03 §11)`,
      );
      continue;
    }
    for (const c of findContractions(readFileSync(path.join(root, file), 'utf8')))
      contractions.push(`${file}: ${c}`);
  }

  if (contractions.length && !values['allow-contract'])
    problems.push(
      ...contractions,
      'These are not expand-only: the running version may still use what they remove (docs/03 §11). Split the change over releases, or, if the release before this one no longer uses it, add the `contract-migration` label.',
    );
  else if (contractions.length)
    console.log(
      `contract-migration label set; accepted:\n${contractions.map((c) => `  ${c}`).join('\n')}`,
    );

  if (problems.length) {
    console.error(problems.map((p) => `migration safety: ${p}`).join('\n'));
    process.exit(1);
  }
  console.log(`migration safety: ${changes.length} migration change(s) checked, expand-only`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

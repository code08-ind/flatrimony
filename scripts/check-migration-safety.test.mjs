// node --test scripts/*.test.mjs (CI: setup-and-static)
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findContractions, statements } from './check-migration-safety.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('splits statements, ignoring comments, strings and function bodies', () => {
  const sql = `-- drop table x;
create function f() returns void language plpgsql as $$ begin delete from t; end $$;
/* truncate t; */ insert into t values ('a;b', 'it''s; drop table y');
comment on table t is 'drop table z';`;
  assert.deepEqual(statements(sql), [
    'create function f() returns void language plpgsql as $body$',
    "insert into t values ( '' , '' )",
    "comment on table t is ''",
  ]);
  assert.deepEqual(findContractions(sql), []);
});

test('flags what the running version may still use', () => {
  const cases = {
    'drop table public.old;': 'drops',
    'drop function if exists private.f(uuid);': 'drops',
    'truncate public.deck_cache;': 'truncates a table',
    'delete from public.areas where slug = $1;': 'deletes rows',
    'alter table public.profiles drop column bio;': 'drops a column',
    'alter table public.profiles drop bio;': 'drops a column',
    'alter table public.profiles rename column bio to about;': 'renames',
    'alter table public.profiles rename to people;': 'renames',
    "alter type public.report_reason rename value 'spam' to 'junk';": 'renames',
    'alter table public.profiles alter column bio type varchar(100);': "changes a column's type",
    'alter table public.profiles alter column bio set data type text;': "changes a column's type",
    'alter table public.profiles alter column bio set not null;': 'makes a column required',
    'alter table public.profiles add column city text not null;': 'adds a required column',
    'alter table public.profiles add column if not exists a int, add column city text not null;':
      'adds a required column',
    'drop extension pg_trgm;': 'drops',
    'do $$ begin if exists (select 1) then alter table public.t drop column c; end if; end $$;':
      'drops a column',
    'do $fn1$ begin truncate public.t; end $fn1$;': 'truncates a table',
  };
  for (const [sql, why] of Object.entries(cases)) {
    const found = findContractions(sql);
    assert.equal(found.length, 1, sql);
    assert.ok(found[0].startsWith(why), `${sql} → ${found[0]}`);
  }
});

test('lets expand-only changes through', () => {
  const sql = `
alter table public.profiles add column bio text;
alter table public.profiles drop constraint profiles_adult_chk;
alter table public.profiles add constraint profiles_adult_chk check (true) not valid;
alter table public.profiles alter column bio drop not null;
alter table public.profiles alter column bio set default '';`;
  assert.deepEqual(findContractions(sql), []);
  assert.deepEqual(findContractions('drop index public.messages_match_created_idx;'), []);
  assert.deepEqual(
    findContractions(
      "alter table public.t add column a text not null default '', add column b int;",
    ),
    [],
  );
  assert.deepEqual(findContractions('alter table public.t alter column g drop expression;'), []);
  assert.deepEqual(findContractions("select E'it\\'s; drop table x';"), []);
  assert.deepEqual(
    findContractions('create function f() returns void language sql as $f1$ delete from t; $f1$;'),
    [],
  );
  assert.deepEqual(findContractions('drop policy p on public.t; drop trigger tr on public.t;'), []);
  assert.deepEqual(
    findContractions(
      'revoke insert, update, delete, truncate on all tables in schema ref from anon;',
    ),
    [],
  );
});

test('every migration so far is expand-only, but one from before launch', () => {
  // 0015 added required columns to private.email_verifications while it was still empty, before
  // any release; the check runs only on new migrations, so it stays as it is.
  const known = { '20261127000015_email_verification.sql': 1 };
  const dir = path.join(root, 'supabase/migrations');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')))
    assert.equal(
      findContractions(readFileSync(path.join(dir, f), 'utf8')).length,
      known[f] ?? 0,
      f,
    );
});

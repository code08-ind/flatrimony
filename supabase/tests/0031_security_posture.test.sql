-- pgTAP: the database's security posture as a whole (T6.6; spec §7.3, §7.7; NFR-SEC-01, 02).
-- Per-table tests check who reads which rows; this one fails when a migration adds a table, grant,
-- function, policy or bucket that breaks the rules every table follows:
--   * RLS on every table in the schemas PostgREST exposes (public, ref, graphql_public);
--   * clients never write (every write goes through the API with the service role);
--   * anon reads only the reference data (ref), and nothing in public;
--   * a table clients can read has a policy saying which rows;
--   * the private and auth internals are not reachable;
--   * functions clients can call pin their search_path, and none runs as its owner
--     (SECURITY DEFINER would bypass RLS for whoever calls it through /rpc);
--   * views run as the caller (security_invoker), so RLS still applies;
--   * every storage bucket is private and no storage policy lets clients read objects directly.
-- Privileges are read with has_*_privilege (what a role can actually do, whoever granted it,
-- PUBLIC included). Not covered here: sequences (clients never insert) and column-level
-- encryption (field-crypto tests). Each check lists what breaks it, so a failure names it.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

create temporary table exposed on commit drop as
  select c.oid, n.nspname || '.' || c.relname as name, n.nspname as schema, c.relkind, c.relrowsecurity, c.reloptions
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'ref', 'graphql_public') and c.relkind in ('r', 'p', 'v', 'm', 'f');

create temporary table client_roles on commit drop as
  select unnest(array['anon', 'authenticated']) as role;

select is(
  (select coalesce(array_agg(name order by name), '{}') from exposed
    where relkind in ('r', 'p') and not relrowsecurity),
  '{}'::text[],
  'every table in the exposed schemas has row level security on');

select is(
  (select coalesce(array_agg(e.name || ' ' || r.role || ' ' || p.priv order by 1), '{}')
     from exposed e cross join client_roles r
     cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as p(priv)
    where has_table_privilege(r.role, e.oid, p.priv)
       or (p.priv in ('INSERT', 'UPDATE') and has_any_column_privilege(r.role, e.oid, p.priv))),
  '{}'::text[],
  'clients have no write privileges on any table (writes go through the API)');

select is(
  (select coalesce(array_agg(name order by name), '{}') from exposed
    where schema = 'public' and has_any_column_privilege('anon', oid, 'SELECT')),
  '{}'::text[],
  'anon reads nothing in public');

select is(
  (select coalesce(array_agg(e.name order by e.name), '{}') from exposed e
    where e.relkind in ('r', 'p')
      and (has_any_column_privilege('anon', e.oid, 'SELECT') or has_any_column_privilege('authenticated', e.oid, 'SELECT'))
      and not exists (select 1 from pg_policy p where p.polrelid = e.oid)),
  '{}'::text[],
  'every table clients can read has a policy saying which rows');

select ok(
  not has_schema_privilege('anon', 'private', 'usage')
    and not has_schema_privilege('authenticated', 'private', 'usage'),
  'clients cannot reach the private schema');

select is(
  (select coalesce(array_agg(n.nspname || '.' || c.relname order by n.nspname || '.' || c.relname), '{}')
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('auth', 'private')
      and c.relkind in ('r', 'p', 'v', 'm')
      and (has_any_column_privilege('anon', c.oid, 'SELECT') or has_any_column_privilege('authenticated', c.oid, 'SELECT'))),
  '{}'::text[],
  'no table or view in auth or private is readable by clients');

select is(
  (select coalesce(array_agg(n.nspname || '.' || p.proname order by n.nspname || '.' || p.proname), '{}')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'ref', 'graphql_public')
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
      -- pg_graphql's own resolver.
      and not (n.nspname = 'graphql_public' and p.proname = 'graphql')),
  '{}'::text[],
  'functions clients can call pin their search_path');

-- Allowed SECURITY DEFINER functions callable by clients: none today. Add one here only with a
-- reason (it must check the caller itself).
select is(
  (select coalesce(array_agg(n.nspname || '.' || p.proname order by n.nspname || '.' || p.proname), '{}')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'ref', 'graphql_public') and p.prosecdef
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  '{}'::text[],
  'no SECURITY DEFINER function in the exposed schemas is callable by clients');

select is(
  (select coalesce(array_agg(name order by name), '{}') from exposed
    where relkind = 'v'
      and not exists (select 1 from unnest(coalesce(reloptions, '{}')) o
                       where o in ('security_invoker=true', 'security_invoker=on', 'security_invoker=1'))),
  '{}'::text[],
  'views in the exposed schemas run as the caller (security_invoker)');

select is(
  (select coalesce(array_agg(id::text order by id::text), '{}') from storage.buckets where public),
  '{}'::text[],
  'every storage bucket is private (signed links only)');

select is(
  (select coalesce(array_agg(polname::text order by polname::text), '{}') from pg_policy
    where polrelid = 'storage.objects'::regclass
      and (polroles @> array['anon'::regrole::oid] or polroles @> array['authenticated'::regrole::oid]
           or polroles @> array[0::oid])),
  '{}'::text[],
  'no storage policy lets clients read or write objects directly');

select * from finish();
rollback;

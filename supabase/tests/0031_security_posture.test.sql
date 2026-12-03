-- pgTAP: the database's security posture as a whole (T6.6; spec §7.3, §7.7; NFR-SEC-01, 02).
-- Per-table tests check who reads which rows; this one fails when a migration adds a table, grant,
-- function or bucket that breaks the rules every table follows:
--   * RLS on every table in the schemas PostgREST exposes (public, ref);
--   * clients never write (every write goes through the API with the service role);
--   * anon reads only the reference data (ref), and nothing in public;
--   * a table clients can read has a policy saying which rows;
--   * the private and auth internals are not reachable;
--   * functions clients can call pin their search_path; none of them is SECURITY DEFINER for anon;
--   * views run as the caller (security_invoker), so RLS still applies;
--   * every storage bucket is private.
-- Each check lists what breaks it, so a failure names the table or function.
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

select is(
  (select coalesce(array_agg(n.nspname || '.' || c.relname order by 1), '{}')
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'ref') and c.relkind in ('r', 'p') and not c.relrowsecurity),
  '{}'::text[],
  'every table in public and ref has row level security on');

select is(
  (select coalesce(array_agg(distinct table_schema || '.' || table_name || ' ' || grantee || ' ' || privilege_type), '{}')
     from (
       select table_schema, table_name, grantee, privilege_type from information_schema.role_table_grants
       union all
       select table_schema, table_name, grantee, privilege_type from information_schema.role_column_grants
     ) g
    where g.table_schema in ('public', 'ref') and g.grantee in ('anon', 'authenticated', 'PUBLIC')
      and g.privilege_type not in ('SELECT')),
  '{}'::text[],
  'clients have no write privileges on any table (writes go through the API)');

select is(
  (select coalesce(array_agg(distinct table_name::text), '{}')
     from (
       select table_schema, table_name, grantee from information_schema.role_table_grants
       union all
       select table_schema, table_name, grantee from information_schema.role_column_grants
     ) g
    where g.table_schema = 'public' and g.grantee in ('anon', 'PUBLIC')),
  '{}'::text[],
  'anon reads nothing in public');

select is(
  (select coalesce(array_agg(distinct g.table_schema::text || '.' || g.table_name), '{}')
     from (
       select table_schema, table_name, grantee from information_schema.role_table_grants
       union all
       select table_schema, table_name, grantee from information_schema.role_column_grants
     ) g
    where g.table_schema in ('public', 'ref') and g.grantee in ('anon', 'authenticated')
      and not exists (
        select 1 from pg_policy p
         where p.polrelid = (quote_ident(g.table_schema) || '.' || quote_ident(g.table_name))::regclass)),
  '{}'::text[],
  'every table clients can read has a policy saying which rows');

select ok(
  not has_schema_privilege('anon', 'private', 'usage')
    and not has_schema_privilege('authenticated', 'private', 'usage'),
  'clients cannot reach the private schema');

select is(
  (select coalesce(array_agg(n.nspname || '.' || c.relname order by 1), '{}')
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('auth', 'private')
      and c.relkind in ('r', 'p', 'v', 'm')
      and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select'))),
  '{}'::text[],
  'no table or view in auth or private is readable by clients');

select is(
  (select coalesce(array_agg(n.nspname || '.' || p.proname order by 1), '{}')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'ref')
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  '{}'::text[],
  'functions clients can call pin their search_path');

select is(
  (select coalesce(array_agg(n.nspname || '.' || p.proname order by 1), '{}')
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'ref') and p.prosecdef
      and has_function_privilege('anon', p.oid, 'execute')),
  '{}'::text[],
  'no SECURITY DEFINER function in public or ref runs for anon');

select is(
  (select coalesce(array_agg(n.nspname || '.' || c.relname order by 1), '{}')
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'ref') and c.relkind in ('v', 'm')
      and not coalesce(c.reloptions @> array['security_invoker=true'], false)),
  '{}'::text[],
  'views in public and ref run as the caller (security_invoker)');

select is(
  (select coalesce(array_agg(id::text order by id), '{}') from storage.buckets where public),
  '{}'::text[],
  'every storage bucket is private (signed links only)');

select * from finish();
rollback;

-- pgTAP: 0068: the API's role stops statements after 15 seconds; payment events are kept until the
-- founder sets their days; the analytics cursor is server-only; a purchase knows when it was paid.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

select ok(
  exists (select 1 from pg_db_role_setting s
           join pg_roles r on r.oid = s.setrole
           join pg_database d on d.oid = s.setdatabase
          where r.rolname = current_user and d.datname = current_database()
            and 'statement_timeout=15s' = any (s.setconfig)),
  'statements of the API''s role stop after 15 seconds');
select is(
  (select value from ref.app_config where key = 'payments.event_retention_days'), 'null'::jsonb,
  'payment events are all kept until the days are set');
select is(
  (select is_public from ref.app_config where key = 'payments.event_retention_days'), false,
  'the setting is not for clients');
select ok(
  not has_table_privilege('authenticated', 'private.analytics_cursor', 'select')
  and not has_table_privilege('anon', 'private.analytics_cursor', 'select')
  and (select relrowsecurity from pg_class where oid = 'private.analytics_cursor'::regclass),
  'clients cannot reach the analytics cursor');
insert into private.analytics_cursor default values on conflict do nothing;
select throws_ok(
  $$insert into private.analytics_cursor (id) values (false)$$, '23514', null, 'there is one cursor');

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone)
values ('00000000-0000-4000-8000-000000006801', 'authenticated', 'authenticated', '919800006801');
insert into public.profiles (id, display_name, intent)
values ('00000000-0000-4000-8000-000000006801', 'M1', 'need_room');
set local session_replication_role = origin;
insert into public.purchases (user_id, product, amount_paise, provider, provider_order_id, idempotency_key)
values ('00000000-0000-4000-8000-000000006801', 'move_pass_30d', 29900, 'mock', 'o68', gen_random_uuid());
select is((select paid_at from public.purchases where provider_order_id = 'o68'), null, 'not paid yet');
update public.purchases set status = 'paid', provider_payment_id = 'p68',
       valid_from = now() + interval '1 day', valid_until = now() + interval '31 days'
 where provider_order_id = 'o68';
select is((select paid_at from public.purchases where provider_order_id = 'o68'), now(), 'stamped when paid');
update public.purchases set paid_at = now() - interval '1 day' where provider_order_id = 'o68';
update public.purchases set status = 'paid' where provider_order_id = 'o68';
select is((select paid_at from public.purchases where provider_order_id = 'o68'), now() - interval '1 day',
          'and never moved after');

select * from finish();
rollback;

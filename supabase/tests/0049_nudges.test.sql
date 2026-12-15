-- pgTAP: 0049 (FR-HOME-03): nudges are API-only, from the templates, with no sender column; the
-- daily quota stays within 3 and goes with the member; nudges go with the stay.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

select ok(
  not has_table_privilege('authenticated', 'public.nudges', 'select')
  and not has_table_privilege('anon', 'public.nudges', 'select')
  and not has_table_privilege('authenticated', 'private.nudge_quota', 'select'),
  'clients can neither read nor write nudges or the quota'
);
select is(
  (select array_agg(column_name::text order by column_name) from information_schema.columns
    where table_schema = 'public' and table_name = 'nudges'),
  array['created_at', 'id', 'stay_id', 'template'],
  'a nudge never records who sent it'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004901', 'authenticated', 'authenticated', '919800004901');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004901', 'A', 'need_room');
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000004910', 'active', '2026-12-01', now());

select throws_ok(
  $$insert into public.nudges (stay_id, template) values ('00000000-0000-4000-8000-000000004910', 'you_are_late')$$,
  '23514', null, 'only the templates'
);
select throws_ok(
  $$insert into private.nudge_quota (user_id, day, sent) values ('00000000-0000-4000-8000-000000004901', '2026-12-13', 4)$$,
  '23514', null, 'at most 3 a day'
);
insert into public.nudges (stay_id, template) values ('00000000-0000-4000-8000-000000004910', 'trash_out');
insert into private.nudge_quota (user_id, day, sent) values ('00000000-0000-4000-8000-000000004901', '2026-12-13', 1);
delete from public.stays where id = '00000000-0000-4000-8000-000000004910';
select is((select count(*)::int from public.nudges where stay_id = '00000000-0000-4000-8000-000000004910'),
  0, 'nudges go with the stay');
delete from public.profiles where id = '00000000-0000-4000-8000-000000004901';
select is((select count(*)::int from private.nudge_quota where user_id = '00000000-0000-4000-8000-000000004901'),
  0, 'the quota goes with the member');

select * from finish();
rollback;

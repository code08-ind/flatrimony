-- pgTAP: 0047 (FR-HOME-01): chores are API-only, titled, with a rotation of 1–12 members and the
-- turn inside it; one completion per member per due day; both go with the stay.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

select ok(
  not has_table_privilege('authenticated', 'public.chores', 'select')
  and not has_table_privilege('anon', 'public.chores', 'select')
  and not has_table_privilege('authenticated', 'public.chore_completions', 'insert'),
  'clients can neither read nor write chores'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004701', 'authenticated', 'authenticated', '919800004701');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004701', 'A', 'need_room');
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000004710', 'active', '2026-12-01', now());
insert into public.chores (id, stay_id, title, recurrence, rotation, next_due_on)
values ('00000000-0000-4000-8000-000000004720', '00000000-0000-4000-8000-000000004710', 'Dishes',
        'daily', array['00000000-0000-4000-8000-000000004701']::uuid[], '2026-12-13');

select throws_ok(
  $$update public.chores set title = '  ' where id = '00000000-0000-4000-8000-000000004720'$$,
  '23514', null, 'a chore has a title'
);
select throws_ok(
  $$update public.chores set rotation = '{}' where id = '00000000-0000-4000-8000-000000004720'$$,
  '23514', null, 'a rotation has someone in it'
);
select throws_ok(
  $$update public.chores set current_index = 1 where id = '00000000-0000-4000-8000-000000004720'$$,
  '23514', null, 'the turn stays inside the rotation'
);
insert into public.chore_completions (chore_id, user_id, due_on)
values ('00000000-0000-4000-8000-000000004720', '00000000-0000-4000-8000-000000004701', '2026-12-13');
select throws_ok(
  $$insert into public.chore_completions (chore_id, user_id, due_on)
    values ('00000000-0000-4000-8000-000000004720', '00000000-0000-4000-8000-000000004701', '2026-12-13')$$,
  '23505', null, 'one completion per member per due day'
);
delete from public.stays where id = '00000000-0000-4000-8000-000000004710';
select is((select count(*)::int from public.chores where id = '00000000-0000-4000-8000-000000004720'),
  0, 'chores go with the stay');
select is((select count(*)::int from public.chore_completions
            where chore_id = '00000000-0000-4000-8000-000000004720'), 0, 'and their completions');

select * from finish();
rollback;

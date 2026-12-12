-- pgTAP: 0040 (FR-PASS-03/04): review rounds are API-only; one round per stay, trigger and day;
-- confirmations and references are between members of the round, never about oneself; a reference
-- is 20–500 characters; everything goes with the stay.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

select ok(
  not has_table_privilege('authenticated', 'public.review_rounds', 'select')
  and not has_table_privilege('authenticated', 'public.habit_confirmations', 'select')
  and not has_table_privilege('authenticated', 'public.flatmate_references', 'select')
  and not has_table_privilege('anon', 'public.review_round_members', 'select'),
  'clients can neither read nor write review rounds'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004001', 'authenticated', 'authenticated', '919800004001'),
  ('00000000-0000-4000-8000-000000004002', 'authenticated', 'authenticated', '919800004002'),
  ('00000000-0000-4000-8000-000000004003', 'authenticated', 'authenticated', '919800004003');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004001', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000004002', 'B', 'need_room'),
  ('00000000-0000-4000-8000-000000004003', 'C', 'need_room');
set local session_replication_role = origin;

insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000004010', 'active', '2026-11-01', now());
insert into public.review_rounds (id, stay_id, trigger, due_on, reveal_at)
values ('00000000-0000-4000-8000-000000004020', '00000000-0000-4000-8000-000000004010', 'day_30', '2026-12-01', now() + interval '14 days');
insert into public.review_round_members (round_id, user_id) values
  ('00000000-0000-4000-8000-000000004020', '00000000-0000-4000-8000-000000004001'),
  ('00000000-0000-4000-8000-000000004020', '00000000-0000-4000-8000-000000004002');

select throws_ok(
  $$insert into public.review_rounds (stay_id, trigger, due_on, reveal_at)
    values ('00000000-0000-4000-8000-000000004010', 'day_30', '2026-12-01', now() + interval '14 days')$$,
  '23505', null, 'one round per stay, trigger and day'
);
select throws_ok(
  $$insert into public.review_rounds (stay_id, trigger, due_on, reveal_at)
    values ('00000000-0000-4000-8000-000000004010', 'weekly', '2026-12-02', now() + interval '14 days')$$,
  '23514', null, 'only the three triggers'
);
select lives_ok(
  $$insert into public.habit_confirmations (round_id, from_user, to_user, tag_id, verdict)
    values ('00000000-0000-4000-8000-000000004020', '00000000-0000-4000-8000-000000004001', '00000000-0000-4000-8000-000000004002', 'tidy', 'confirmed')$$,
  'a member confirms a habit for another member'
);
select throws_ok(
  $$insert into public.habit_confirmations (round_id, from_user, to_user, tag_id, verdict)
    values ('00000000-0000-4000-8000-000000004020', '00000000-0000-4000-8000-000000004001', '00000000-0000-4000-8000-000000004003', 'tidy', 'confirmed')$$,
  '23514', null, 'only about a member of the round'
);
select throws_ok(
  $$insert into public.habit_confirmations (round_id, from_user, to_user, tag_id, verdict)
    values ('00000000-0000-4000-8000-000000004020', '00000000-0000-4000-8000-000000004001', '00000000-0000-4000-8000-000000004001', 'tidy', 'confirmed')$$,
  '23514', null, 'never about oneself'
);
select throws_ok(
  $$insert into public.flatmate_references (round_id, from_user, to_user, body)
    values ('00000000-0000-4000-8000-000000004020', '00000000-0000-4000-8000-000000004001', '00000000-0000-4000-8000-000000004002', 'Too short')$$,
  '23514', null, 'a reference has at least 20 characters'
);
select lives_ok(
  $$insert into public.flatmate_references (round_id, from_user, to_user, body)
    values ('00000000-0000-4000-8000-000000004020', '00000000-0000-4000-8000-000000004002', '00000000-0000-4000-8000-000000004001', 'Kind, tidy and always on time with rent.')$$,
  'a reference between members'
);

delete from public.stays where id = '00000000-0000-4000-8000-000000004010';
select is(
  (select count(*)::int from public.habit_confirmations where round_id = '00000000-0000-4000-8000-000000004020')
  + (select count(*)::int from public.flatmate_references where round_id = '00000000-0000-4000-8000-000000004020')
  + (select count(*)::int from public.review_round_members where round_id = '00000000-0000-4000-8000-000000004020'),
  0, 'everything goes with the stay'
);

select * from finish();
rollback;

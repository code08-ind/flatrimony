-- pgTAP: 0039 (FR-PASS-02): stays are API-only; one stay per match; a member is in one stay at a
-- time; dates in order; the status matches its dates; a stay outlives its creator's account.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

select ok(
  not has_table_privilege('authenticated', 'public.stays', 'select')
  and not has_table_privilege('authenticated', 'public.stay_members', 'select')
  and not has_table_privilege('anon', 'public.stays', 'select')
  and not has_table_privilege('authenticated', 'public.stays', 'insert'),
  'clients can neither read nor write stays'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000003901', 'authenticated', 'authenticated', '919800003901'),
  ('00000000-0000-4000-8000-000000003902', 'authenticated', 'authenticated', '919800003902'),
  ('00000000-0000-4000-8000-000000003903', 'authenticated', 'authenticated', '919800003903');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000003901', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000003902', 'B', 'need_room'),
  ('00000000-0000-4000-8000-000000003903', 'C', 'need_room');
insert into public.matches (id, user_a, user_b, kind, score, breakdown, status) values
  ('00000000-0000-4000-8000-000000003910', '00000000-0000-4000-8000-000000003901', '00000000-0000-4000-8000-000000003902', 'person', 80, '{}', 'moving_in');
set local session_replication_role = origin;

insert into public.stays (id, origin_match_id, started_on, created_by) values
  ('00000000-0000-4000-8000-000000003920', '00000000-0000-4000-8000-000000003910', '2026-12-01', '00000000-0000-4000-8000-000000003901');
insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at) values
  ('00000000-0000-4000-8000-000000003920', '00000000-0000-4000-8000-000000003901', '2026-12-01', now()),
  ('00000000-0000-4000-8000-000000003920', '00000000-0000-4000-8000-000000003902', '2026-12-01', null);

select throws_ok(
  $$insert into public.stays (origin_match_id, started_on)
    values ('00000000-0000-4000-8000-000000003910', '2026-12-02')$$,
  '23505', null, 'one stay per match'
);

insert into public.stays (id, started_on) values ('00000000-0000-4000-8000-000000003921', '2026-12-01');
select throws_ok(
  $$insert into public.stay_members (stay_id, user_id, joined_on)
    values ('00000000-0000-4000-8000-000000003921', '00000000-0000-4000-8000-000000003901', '2026-12-01')$$,
  '23505', null, 'a member is in one stay at a time'
);
select lives_ok(
  $$insert into public.stay_members (stay_id, user_id, joined_on, left_on)
    values ('00000000-0000-4000-8000-000000003921', '00000000-0000-4000-8000-000000003901', '2026-11-01', '2026-11-20')$$,
  'a stay they left does not count'
);
select throws_ok(
  $$update public.stay_members set left_on = '2026-11-30'
     where stay_id = '00000000-0000-4000-8000-000000003920' and user_id = '00000000-0000-4000-8000-000000003902'$$,
  '23514', null, 'a member leaves on or after joining'
);
select throws_ok(
  $$update public.stays set status = 'active' where id = '00000000-0000-4000-8000-000000003920'$$,
  '23514', null, 'an active stay records when it was confirmed'
);
select throws_ok(
  $$update public.stays set status = 'ended', activated_at = now(), ended_on = '2026-11-30'
     where id = '00000000-0000-4000-8000-000000003920'$$,
  '23514', null, 'a stay ends on or after it started'
);

update public.stays set status = 'active', activated_at = now() where id = '00000000-0000-4000-8000-000000003920';
delete from auth.users where id = '00000000-0000-4000-8000-000000003901';
select is(
  (select created_by from public.stays where id = '00000000-0000-4000-8000-000000003920'),
  null, 'the stay outlives its creator''s account'
);
select is(
  (select count(*)::int from public.stay_members where stay_id = '00000000-0000-4000-8000-000000003920'),
  1, 'their membership goes with the account'
);

select * from finish();
rollback;

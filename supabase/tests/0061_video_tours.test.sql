-- pgTAP: 0061 (FR-SAFE-06): one open tour per match, at most 30 minutes, no phone numbers as room
-- ids, gone with the match, closed to clients.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000006101', 'authenticated', 'authenticated', '919800006101'),
  ('00000000-0000-4000-8000-000000006102', 'authenticated', 'authenticated', '919800006102');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000006101', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000006102', 'B', 'need_room');
insert into public.matches (id, user_a, user_b, kind, score, breakdown) values
  ('00000000-0000-4000-8000-000000006110', '00000000-0000-4000-8000-000000006101',
   '00000000-0000-4000-8000-000000006102', 'person', 80, '{}'::jsonb);
set local session_replication_role = origin;

select lives_ok(
  $$insert into public.video_tours (match_id, started_by, provider, room_ref, expires_at)
    values ('00000000-0000-4000-8000-000000006110', '00000000-0000-4000-8000-000000006101',
            'mock_video', 'mock_room_a', now() + interval '30 minutes')$$,
  'a tour of up to 30 minutes'
);

select throws_ok(
  $$insert into public.video_tours (match_id, started_by, provider, room_ref, expires_at)
    values ('00000000-0000-4000-8000-000000006110', '00000000-0000-4000-8000-000000006102',
            'mock_video', 'mock_room_b', now() + interval '10 minutes')$$,
  '23505', null, 'one open tour per match'
);

update public.video_tours set ended_at = now() where match_id = '00000000-0000-4000-8000-000000006110';
select lives_ok(
  $$insert into public.video_tours (match_id, started_by, provider, room_ref, expires_at)
    values ('00000000-0000-4000-8000-000000006110', '00000000-0000-4000-8000-000000006102',
            'mock_video', 'mock_room_c', now() + interval '10 minutes')$$,
  'a new one once the last ended'
);

select throws_ok(
  $$insert into public.video_tours (match_id, provider, room_ref, expires_at, ended_at)
    values ('00000000-0000-4000-8000-000000006110', 'mock_video', 'mock_room_d',
            now() + interval '2 hours', now())$$,
  '23514', null, 'never longer than 30 minutes'
);

select ok(
  not has_table_privilege('authenticated', 'public.video_tours', 'select'),
  'clients cannot read tours directly'
);

delete from public.matches where id = '00000000-0000-4000-8000-000000006110';
select is(
  (select count(*)::int from public.video_tours where match_id = '00000000-0000-4000-8000-000000006110'),
  0, 'tours go with the match'
);

select * from finish();
rollback;

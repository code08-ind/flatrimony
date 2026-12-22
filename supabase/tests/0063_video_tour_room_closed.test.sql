-- pgTAP: 0063 (FR-SAFE-06): a tour records when its provider room was closed (null until then);
-- the worker's work list index exists.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000006301', 'authenticated', 'authenticated', '919800006301'),
  ('00000000-0000-4000-8000-000000006302', 'authenticated', 'authenticated', '919800006302');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000006301', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000006302', 'B', 'need_room');
insert into public.matches (id, user_a, user_b, kind, score, breakdown) values
  ('00000000-0000-4000-8000-000000006310', '00000000-0000-4000-8000-000000006301',
   '00000000-0000-4000-8000-000000006302', 'person', 80, '{}'::jsonb);
set local session_replication_role = origin;

insert into public.video_tours (match_id, started_by, provider, room_ref, expires_at)
values ('00000000-0000-4000-8000-000000006310', '00000000-0000-4000-8000-000000006301',
        'hms', 'abcdef.123456', now() + interval '30 minutes');

select has_column('public', 'video_tours', 'room_closed_at', 'the close is recorded');
select is(
  (select room_closed_at from public.video_tours where room_ref = 'abcdef.123456'),
  null, 'null until the provider room is closed'
);
update public.video_tours set room_closed_at = now() where room_ref = 'abcdef.123456';
select isnt(
  (select room_closed_at from public.video_tours where room_ref = 'abcdef.123456'),
  null, 'closing is recorded'
);
select has_index('public', 'video_tours', 'video_tours_unclosed_idx', 'the sweep has its index');

select * from finish();
rollback;

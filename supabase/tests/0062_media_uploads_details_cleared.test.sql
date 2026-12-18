-- pgTAP: 0062 (a finished move-in photo keeps no personal data): the job clears `details` when it
-- finishes, which the row's check allows; a move-in photo still processing must carry them.
begin;
create extension if not exists pgtap with schema extensions;
select plan(2);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000006201', 'authenticated', 'authenticated', '919800006201');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000006201', 'A', 'need_room');
insert into public.stays (id, status, started_on, activated_at) values
  ('00000000-0000-4000-8000-000000006211', 'active', current_date, now());
insert into public.move_in_logs (id, stay_id) values
  ('00000000-0000-4000-8000-000000006212', '00000000-0000-4000-8000-000000006211');
set local session_replication_role = origin;

insert into private.media_uploads (id, user_id, move_in_log_id, details, kind, upload_key, final_key, position)
values ('00000000-0000-4000-8000-000000006240', '00000000-0000-4000-8000-000000006201',
        '00000000-0000-4000-8000-000000006212',
        '{"roomLabel":"Kitchen","takenAt":"2026-12-17T10:00:00Z"}'::jsonb, 'move_in_photo',
        '00000000-0000-4000-8000-000000006212/uploads/00000000-0000-4000-8000-000000006201/00000000-0000-4000-8000-000000006241',
        '00000000-0000-4000-8000-000000006212/00000000-0000-4000-8000-000000006242.webp', 0);

select lives_ok(
  $$update private.media_uploads set status = 'done', details = null, finished_at = now()
     where id = '00000000-0000-4000-8000-000000006240'$$,
  'a finished move-in photo can have no details'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, move_in_log_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000006201', '00000000-0000-4000-8000-000000006212', 'move_in_photo',
            '00000000-0000-4000-8000-000000006212/uploads/00000000-0000-4000-8000-000000006201/00000000-0000-4000-8000-000000006243',
            '00000000-0000-4000-8000-000000006212/00000000-0000-4000-8000-000000006244.webp', 0)$$,
  '23514', null, 'a move-in photo still processing carries its details'
);

select * from finish();
rollback;

-- pgTAP: 0059 (T1.14 media.process for chat and move-in photos; FR-BIO-07): a chat photo names its
-- match and message id (once per message), its keys in the match's folder and the sender's staging
-- folder; a move-in photo names its log and carries its details; the new error codes; rows go with
-- the match or the log.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000005901', 'authenticated', 'authenticated', '919800005901'),
  ('00000000-0000-4000-8000-000000005902', 'authenticated', 'authenticated', '919800005902');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000005901', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000005902', 'B', 'need_room');
insert into public.matches (id, user_a, user_b, kind, score, breakdown) values
  ('00000000-0000-4000-8000-000000005910', '00000000-0000-4000-8000-000000005901',
   '00000000-0000-4000-8000-000000005902', 'person', 80, '{}'::jsonb);
insert into public.stays (id, status, started_on, activated_at) values
  ('00000000-0000-4000-8000-000000005911', 'active', current_date, now());
insert into public.move_in_logs (id, stay_id) values
  ('00000000-0000-4000-8000-000000005912', '00000000-0000-4000-8000-000000005911');
set local session_replication_role = origin;

select lives_ok(
  $$insert into private.media_uploads (id, user_id, match_id, client_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005920', '00000000-0000-4000-8000-000000005901',
            '00000000-0000-4000-8000-000000005910', '00000000-0000-4000-8000-000000005921', 'chat_photo',
            '00000000-0000-4000-8000-000000005910/uploads/00000000-0000-4000-8000-000000005901/00000000-0000-4000-8000-000000005922',
            '00000000-0000-4000-8000-000000005910/00000000-0000-4000-8000-000000005923.webp', 0)$$,
  'a chat photo in the match''s folder, staged in the sender''s'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, match_id, client_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005901', '00000000-0000-4000-8000-000000005910',
            '00000000-0000-4000-8000-000000005921', 'chat_photo',
            '00000000-0000-4000-8000-000000005910/uploads/00000000-0000-4000-8000-000000005901/00000000-0000-4000-8000-000000005924',
            '00000000-0000-4000-8000-000000005910/00000000-0000-4000-8000-000000005925.webp', 0)$$,
  '23505', null, 'one queued photo per message id'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, match_id, client_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005901', '00000000-0000-4000-8000-000000005910',
            '00000000-0000-4000-8000-000000005926', 'chat_photo',
            '00000000-0000-4000-8000-000000005910/uploads/00000000-0000-4000-8000-000000005902/00000000-0000-4000-8000-000000005927',
            '00000000-0000-4000-8000-000000005910/00000000-0000-4000-8000-000000005928.webp', 0)$$,
  '23514', null, 'a chat photo is staged in its own sender''s folder'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, match_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005901', '00000000-0000-4000-8000-000000005910', 'chat_photo',
            '00000000-0000-4000-8000-000000005910/uploads/00000000-0000-4000-8000-000000005901/00000000-0000-4000-8000-000000005929',
            '00000000-0000-4000-8000-000000005910/00000000-0000-4000-8000-000000005930.webp', 0)$$,
  '23514', null, 'a chat photo carries its message id'
);

select lives_ok(
  $$insert into private.media_uploads (id, user_id, move_in_log_id, details, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005940', '00000000-0000-4000-8000-000000005901',
            '00000000-0000-4000-8000-000000005912',
            '{"roomLabel":"Kitchen","takenAt":"2026-12-17T10:00:00Z"}'::jsonb, 'move_in_photo',
            '00000000-0000-4000-8000-000000005912/uploads/00000000-0000-4000-8000-000000005901/00000000-0000-4000-8000-000000005941',
            '00000000-0000-4000-8000-000000005912/00000000-0000-4000-8000-000000005942.webp', 0)$$,
  'a move-in photo in the log''s folder, with its details'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, move_in_log_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005901', '00000000-0000-4000-8000-000000005912', 'move_in_photo',
            '00000000-0000-4000-8000-000000005912/uploads/00000000-0000-4000-8000-000000005901/00000000-0000-4000-8000-000000005943',
            '00000000-0000-4000-8000-000000005912/00000000-0000-4000-8000-000000005944.webp', 0)$$,
  '23514', null, 'a move-in photo carries its details'
);

update private.media_uploads set status = 'failed', error_code = 'explicit_content', finished_at = now()
 where id = '00000000-0000-4000-8000-000000005920';
select is(
  (select error_code from private.media_uploads where id = '00000000-0000-4000-8000-000000005920'),
  'explicit_content', 'a photo the automatic check refused says so'
);

delete from public.matches where id = '00000000-0000-4000-8000-000000005910';
select is(
  (select count(*)::int from private.media_uploads
    where match_id = '00000000-0000-4000-8000-000000005910'),
  0, 'chat uploads go with the match'
);

delete from public.move_in_logs where id = '00000000-0000-4000-8000-000000005912';
select is(
  (select count(*)::int from private.media_uploads
    where move_in_log_id = '00000000-0000-4000-8000-000000005912'),
  0, 'move-in uploads go with the log'
);

select * from finish();
rollback;

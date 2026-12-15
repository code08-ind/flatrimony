-- pgTAP: 0054 (T1.14 media.process): photos waiting to be processed are API-only; keys belong to
-- the member; a failure names its reason and a finished row has its time; rows go with the account.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

select ok(
  not has_table_privilege('authenticated', 'private.media_uploads', 'select')
  and not has_table_privilege('anon', 'private.media_uploads', 'insert'),
  'clients can neither read nor write uploads waiting to be processed'
);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000005401', 'authenticated', 'authenticated', '919800005401'),
  ('00000000-0000-4000-8000-000000005402', 'authenticated', 'authenticated', '919800005402');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000005401', 'A', 'need_room'),
  ('00000000-0000-4000-8000-000000005402', 'B', 'need_room');
set local session_replication_role = origin;

insert into private.media_uploads (id, user_id, kind, upload_key, final_key, position)
values ('00000000-0000-4000-8000-000000005410', '00000000-0000-4000-8000-000000005401',
        'profile_photo',
        '00000000-0000-4000-8000-000000005401/uploads/00000000-0000-4000-8000-000000005411',
        '00000000-0000-4000-8000-000000005401/00000000-0000-4000-8000-000000005412.webp', 0);
select is(
  (select status from private.media_uploads where id = '00000000-0000-4000-8000-000000005410'),
  'processing', 'a new upload is waiting to be processed'
);

select throws_ok(
  $$insert into private.media_uploads (user_id, kind, upload_key, final_key, position)
    values ('00000000-0000-4000-8000-000000005402', 'profile_photo',
            '00000000-0000-4000-8000-000000005401/uploads/00000000-0000-4000-8000-000000005421',
            '00000000-0000-4000-8000-000000005402/00000000-0000-4000-8000-000000005422.webp', 0)$$,
  '23514', null, 'an upload key names its own member'
);

select throws_ok(
  $$update private.media_uploads set status = 'failed', finished_at = now()
     where id = '00000000-0000-4000-8000-000000005410'$$,
  '23514', null, 'a failure says why'
);

select throws_ok(
  $$update private.media_uploads set status = 'done'
     where id = '00000000-0000-4000-8000-000000005410'$$,
  '23514', null, 'a finished upload has its time'
);

update private.media_uploads set status = 'failed', error_code = 'not_an_image', finished_at = now()
 where id = '00000000-0000-4000-8000-000000005410';
select is(
  (select error_code from private.media_uploads where id = '00000000-0000-4000-8000-000000005410'),
  'not_an_image', 'a failed upload keeps its reason'
);

delete from public.profiles where id = '00000000-0000-4000-8000-000000005401';
select is(
  (select count(*)::int from private.media_uploads
    where user_id = '00000000-0000-4000-8000-000000005401'),
  0, 'uploads go with the account'
);

select * from finish();
rollback;

-- pgTAP: 0065: a locked move-in log lets go of a purged member's name and of nothing else.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000006501', 'authenticated', 'authenticated', '919800006501');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000006501', 'A', 'need_room');
set local session_replication_role = origin;
insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000006510', 'active', current_date, now());
insert into public.move_in_logs (id, stay_id)
values ('00000000-0000-4000-8000-000000006511', '00000000-0000-4000-8000-000000006510');
insert into public.move_in_log_items (id, log_id, added_by, room_label, storage_key, sha256, taken_at)
values ('00000000-0000-4000-8000-000000006512', '00000000-0000-4000-8000-000000006511',
        '00000000-0000-4000-8000-000000006501', 'Kitchen', 'k', decode(repeat('00', 32), 'hex'), now());
update public.move_in_logs set locked_at = now(), content_hash = decode(repeat('00', 32), 'hex')
 where id = '00000000-0000-4000-8000-000000006511';

select throws_ok(
  $$update public.move_in_log_items set note = 'changed' where id = '00000000-0000-4000-8000-000000006512'$$,
  '23514', null, 'a locked item cannot change'
);
select throws_ok(
  $$update public.move_in_log_items set added_by = null, note = 'changed' where id = '00000000-0000-4000-8000-000000006512'$$,
  '23514', null, 'nor change along with the name'
);
select lives_ok(
  $$update public.move_in_log_items set added_by = null where id = '00000000-0000-4000-8000-000000006512'$$,
  'the name comes off'
);

select * from finish();
rollback;

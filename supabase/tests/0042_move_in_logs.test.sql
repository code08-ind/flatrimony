-- pgTAP: 0042 (FR-MOVE-01/02): move-in logs are API-only, one per stay; a locked log has a
-- 32-byte hash and its items cannot change; deleting the stay still removes everything.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

select ok(
  not has_table_privilege('authenticated', 'public.move_in_logs', 'select')
  and not has_table_privilege('authenticated', 'public.move_in_log_items', 'select')
  and not has_table_privilege('anon', 'public.move_in_log_signatures', 'select'),
  'clients can neither read nor write move-in logs'
);

insert into public.stays (id, status, started_on, activated_at)
values ('00000000-0000-4000-8000-000000004210', 'active', '2026-12-01', now());
insert into public.move_in_logs (id, stay_id)
values ('00000000-0000-4000-8000-000000004220', '00000000-0000-4000-8000-000000004210');

select throws_ok(
  $$insert into public.move_in_logs (stay_id) values ('00000000-0000-4000-8000-000000004210')$$,
  '23505', null, 'one log per stay'
);
insert into public.move_in_log_items (id, log_id, room_label, storage_key, sha256, taken_at)
values ('00000000-0000-4000-8000-000000004230', '00000000-0000-4000-8000-000000004220', 'Kitchen',
        'k/1.webp', extensions.digest('a', 'sha256'), now());
select throws_ok(
  $$insert into public.move_in_log_items (log_id, room_label, storage_key, sha256, taken_at)
    values ('00000000-0000-4000-8000-000000004220', 'Hall', 'k/2.webp', '\x00'::bytea, now())$$,
  '23514', null, 'a photo hash is 32 bytes'
);
select throws_ok(
  $$update public.move_in_logs set locked_at = now() where id = '00000000-0000-4000-8000-000000004220'$$,
  '23514', null, 'a locked log has its hash'
);
update public.move_in_logs set locked_at = now(), content_hash = extensions.digest('items', 'sha256')
 where id = '00000000-0000-4000-8000-000000004220';
select throws_ok(
  $$update public.move_in_log_items set note = 'changed' where id = '00000000-0000-4000-8000-000000004230'$$,
  '23514', null, 'a locked log''s items cannot change'
);
select throws_ok(
  $$insert into public.move_in_log_items (log_id, room_label, storage_key, sha256, taken_at)
    values ('00000000-0000-4000-8000-000000004220', 'Hall', 'k/3.webp', extensions.digest('b', 'sha256'), now())$$,
  '23514', null, 'nor can items be added'
);
delete from public.stays where id = '00000000-0000-4000-8000-000000004210';
select is(
  (select count(*)::int from public.move_in_log_items where log_id = '00000000-0000-4000-8000-000000004220'),
  0, 'deleting the stay removes the log and its items'
);

select * from finish();
rollback;

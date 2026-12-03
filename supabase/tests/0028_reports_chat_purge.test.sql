-- pgTAP: reports and the chat purge marker (T5.8, migration 0028).
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000028a1', 'authenticated', 'authenticated', '919600002801'),
  ('00000000-0000-4000-8000-0000000028b2', 'authenticated', 'authenticated', '919600002802');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000028a1', 'Asha', 'need_room'),
  ('00000000-0000-4000-8000-0000000028b2', 'Rohan', 'need_room');
insert into public.matches (id, user_a, user_b, kind, score, breakdown) values
  ('00000000-0000-4000-8000-0000000028c1', '00000000-0000-4000-8000-0000000028a1',
   '00000000-0000-4000-8000-0000000028b2', 'person', 80, '{}');

select lives_ok($$insert into public.reports (id, reporter_id, target_type, target_id, target_user_id, match_id, reason, priority)
  values ('00000000-0000-4000-8000-0000000028d1', '00000000-0000-4000-8000-0000000028a1', 'user',
          '00000000-0000-4000-8000-0000000028b2', '00000000-0000-4000-8000-0000000028b2',
          '00000000-0000-4000-8000-0000000028c1', 'harassment', 1)$$, '1. a report from a chat');
select throws_ok($$insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason)
  values ('00000000-0000-4000-8000-0000000028a1', 'user', '00000000-0000-4000-8000-0000000028b2',
          '00000000-0000-4000-8000-0000000028b2', 'spam')$$,
  '23505', null, '2. one open report per reporter and target');
select throws_ok($$insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason)
  values ('00000000-0000-4000-8000-0000000028a1', 'user', '00000000-0000-4000-8000-0000000028a1',
          '00000000-0000-4000-8000-0000000028a1', 'spam')$$,
  '23514', null, '3. never oneself');
select throws_ok($$update public.reports set status = 'actioned'
  where id = '00000000-0000-4000-8000-0000000028d1'$$, '23514', null, '4. a closed report says when');
select lives_ok($$update public.reports set status = 'dismissed', resolved_at = now()
  where id = '00000000-0000-4000-8000-0000000028d1'$$, '5. closed with its time');
select lives_ok($$insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason)
  values ('00000000-0000-4000-8000-0000000028a1', 'user', '00000000-0000-4000-8000-0000000028b2',
          '00000000-0000-4000-8000-0000000028b2', 'spam')$$, '6. a new report once the last one closed');
select throws_ok($$update public.matches set chat_purged_at = now()
  where id = '00000000-0000-4000-8000-0000000028c1'$$, '23514', null, '7. only a closed chat is purged');
select ok(has_table_privilege('authenticated', 'public.reports', 'select') = false,
  '8. clients never read reports directly');

select * from finish();
rollback;

-- pgTAP: notification settings and push state (T5.7, migration 0027).
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000027a1', 'authenticated', 'authenticated', '919600002701');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000027a1', 'Asha', 'need_room');

select lives_ok($$insert into public.notification_settings (user_id, muted_categories)
  values ('00000000-0000-4000-8000-0000000027a1', '{messages,listings}')$$,
  '1. settings with muted categories and the default quiet hours');
select is((select quiet_start::text || '-' || quiet_end::text from public.notification_settings
  where user_id = '00000000-0000-4000-8000-0000000027a1'), '23:00:00-08:00:00',
  '2. quiet hours default to 11 PM to 8 AM');
select throws_ok($$update public.notification_settings set muted_categories = '{safety}'$$,
  '23514', null, '3. safety cannot be muted');
select throws_ok($$update public.notification_settings set quiet_end = quiet_start$$,
  '23514', null, '4. quiet hours start and end differ');
select throws_ok($$update public.notification_settings set quiet_start = '23:15'$$,
  '23514', null, '5. quiet hours are on the half hour');

insert into public.notifications (id, user_id, type, title_key) values
  ('00000000-0000-4000-8000-0000000027b1', '00000000-0000-4000-8000-0000000027a1',
   'match.created', 'notifications.match.created');
select is((select push_state from public.notifications where id = '00000000-0000-4000-8000-0000000027b1'),
  null, '6. a new notification waits for the worker');
select throws_ok($$update public.notifications set push_state = 'sent'
  where id = '00000000-0000-4000-8000-0000000027b1'$$,
  '23514', null, '7. a push state comes with its time');
select throws_ok($$update public.notifications set push_state = 'delivered', pushed_at = now()
  where id = '00000000-0000-4000-8000-0000000027b1'$$,
  '23514', null, '8. only the known push states');
select ok(has_table_privilege('authenticated', 'public.notification_settings', 'select') = false,
  '9. clients never read settings directly (the API serves them)');

select * from finish();
rollback;

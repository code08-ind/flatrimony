-- pgTAP: the review hold and broker risk scores (T6.4, migration 0030).
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000030a1', 'authenticated', 'authenticated', '919600003001'),
  ('00000000-0000-4000-8000-0000000030b2', 'authenticated', 'authenticated', '919600003002');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000030a1', 'Asha', 'have_room');
insert into private.staff_roles (user_id, role) values ('00000000-0000-4000-8000-0000000030b2', 'moderator');

select is((select value from ref.app_config where key = 'broker_risk.pause_threshold'), '60'::jsonb,
  '1. the threshold is 60 (migration 0058; it was null until the founder chose)');
select ok((select not is_public from ref.app_config where key = 'broker_risk.pause_threshold'),
  '2. the threshold is not shown to clients');

select lives_ok($$insert into private.moderation_actions (target_user, action, reason, actor_role, details)
  values ('00000000-0000-4000-8000-0000000030a1', 'pause', 'Automatic pause', 'system', '{"score": 90}')$$,
  '3. the system pauses an account');
select ok((select is_paused and review_hold_at is not null from public.profiles
            where id = '00000000-0000-4000-8000-0000000030a1'), '4. a pause holds the account');
select throws_ok($$update public.profiles set is_paused = false where id = '00000000-0000-4000-8000-0000000030a1'$$,
  '23514', null, '5. the member cannot unpause while held');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_role, expires_at)
  values ('00000000-0000-4000-8000-0000000030a1', 'pause', 'x', 'system', now() + interval '1 day')$$,
  '23514', null, '6. a pause has no end date');
select lives_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000030a1', 'restore', 'Reviewed', '00000000-0000-4000-8000-0000000030b2',
          'moderator')$$, '7. a moderator restores it');
select ok((select not is_paused and review_hold_at is null from public.profiles
            where id = '00000000-0000-4000-8000-0000000030a1'), '8. a restore lifts the hold');

select throws_ok($$insert into private.broker_risk (user_id, score, signals)
  values ('00000000-0000-4000-8000-0000000030a1', -1, 0)$$, '23514', null, '9. scores are not negative');
select ok(not has_table_privilege('authenticated', 'private.broker_risk', 'select')
  and not has_table_privilege('anon', 'private.broker_risk', 'select'), '10. clients never read scores');

select * from finish();
rollback;

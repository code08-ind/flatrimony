-- pgTAP: staff roles, moderation actions and appeals (T6.1, migration 0029).
begin;
create extension if not exists pgtap with schema extensions;
select plan(47);

-- a1 member, b2 member, c3 admin (founder), d4 moderator, e5 second moderator
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-0000000029a1', 'authenticated', 'authenticated', '919600002901'),
  ('00000000-0000-4000-8000-0000000029b2', 'authenticated', 'authenticated', '919600002902'),
  ('00000000-0000-4000-8000-0000000029c3', 'authenticated', 'authenticated', '919600002903'),
  ('00000000-0000-4000-8000-0000000029d4', 'authenticated', 'authenticated', '919600002904'),
  ('00000000-0000-4000-8000-0000000029e5', 'authenticated', 'authenticated', '919600002905');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000029a1', 'Asha', 'need_room'),
  ('00000000-0000-4000-8000-0000000029b2', 'Rohan', 'need_room');

-- Staff roles
select lives_ok($$insert into private.staff_roles (user_id, role)
  values ('00000000-0000-4000-8000-0000000029c3', 'admin')$$, '1. the first admin is granted with SQL');
select is((select raw_app_meta_data ->> 'role' from auth.users where id = '00000000-0000-4000-8000-0000000029c3'),
  'admin', '2. the role is mirrored into app_metadata');
select is((select count(*)::int from private.audit_log
            where action = 'admin.staff.grant' and target_id = '00000000-0000-4000-8000-0000000029c3'),
  1, '3. the grant is audited');
select throws_ok($$insert into private.staff_roles (user_id, role, granted_by)
  values ('00000000-0000-4000-8000-0000000029e5', 'moderator', '00000000-0000-4000-8000-0000000029a1')$$,
  '23514', null, '4. only an admin grants roles');
select lives_ok($$insert into private.staff_roles (user_id, role, granted_by) values
  ('00000000-0000-4000-8000-0000000029d4', 'moderator', '00000000-0000-4000-8000-0000000029c3'),
  ('00000000-0000-4000-8000-0000000029e5', 'moderator', '00000000-0000-4000-8000-0000000029c3')$$,
  '5. an admin grants moderators');
select throws_ok($$insert into private.staff_roles (user_id, role)
  values ('00000000-0000-4000-8000-0000000029a1', 'owner')$$, '23514', null, '6. only moderator or admin');
select is(private.staff_role('00000000-0000-4000-8000-0000000029d4'), 'moderator', '7. staff_role reads the role');
select is(private.staff_role('00000000-0000-4000-8000-0000000029a1'), null, '8. members have no staff role');

-- Moderation actions
select lives_ok($$insert into private.moderation_actions (id, target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029f1', '00000000-0000-4000-8000-0000000029b2', 'warn',
          'Asked for a visit fee', '00000000-0000-4000-8000-0000000029d4', 'moderator')$$,
  '9. a moderator warns a member');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029b2', 'warn', 'x', '00000000-0000-4000-8000-0000000029d4', 'admin')$$,
  '23514', null, '10. a staff member acts only as the role they hold');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029b2', 'warn', 'x', '00000000-0000-4000-8000-0000000029a1', 'moderator')$$,
  '23514', null, '11. members cannot act');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029b2', 'warn', '  ', '00000000-0000-4000-8000-0000000029d4', 'moderator')$$,
  '23514', null, '12. every action has a reason');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029b2', 'suspend', 'x', '00000000-0000-4000-8000-0000000029d4', 'moderator')$$,
  '23514', null, '13. a suspension has an end');
select lives_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role, expires_at)
  values ('00000000-0000-4000-8000-0000000029b2', 'suspend', 'Second warning', '00000000-0000-4000-8000-0000000029d4',
          'moderator', now() + interval '7 days')$$, '14. a time-boxed suspension');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029b2', 'remove_content', 'x', '00000000-0000-4000-8000-0000000029d4', 'moderator')$$,
  '23514', null, '15. a removal names its content');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029b2', 'warn', 'x', '00000000-0000-4000-8000-0000000029d4', 'system')$$,
  '23514', null, '16. a system action has no actor');
select lives_ok($$insert into private.moderation_actions (id, target_user, action, reason, actor_role, details)
  values ('00000000-0000-4000-8000-0000000029f2', '00000000-0000-4000-8000-0000000029b2', 'warn',
          'Automatic', 'system', '{"score": 70}')$$, '17. a system action');
select throws_ok($$update private.moderation_actions set reason = 'changed'
  where id = '00000000-0000-4000-8000-0000000029f1'$$, '23514', null, '18. actions are never rewritten');
select throws_ok($$update private.moderation_actions set reviewed_at = now(), reviewed_by = '00000000-0000-4000-8000-0000000029a1'
  where id = '00000000-0000-4000-8000-0000000029f2'$$, '23514', null, '19. staff review system actions');
select lives_ok($$update private.moderation_actions set reviewed_at = now(), reviewed_by = '00000000-0000-4000-8000-0000000029e5'
  where id = '00000000-0000-4000-8000-0000000029f2'$$, '20. a moderator reviews a system action');
select throws_ok($$update private.moderation_actions set reviewed_at = now(), reviewed_by = '00000000-0000-4000-8000-0000000029d4'
  where id = '00000000-0000-4000-8000-0000000029f1'$$, '23514', null, '21. only system actions are reviewed');

-- Appeals
select throws_ok($$insert into public.appeals (user_id, action_id, message)
  values ('00000000-0000-4000-8000-0000000029a1', '00000000-0000-4000-8000-0000000029f1', 'Not me')$$,
  '23514', null, '22. only the acted-on member appeals');
select lives_ok($$insert into public.appeals (id, user_id, action_id, message)
  values ('00000000-0000-4000-8000-0000000029aa', '00000000-0000-4000-8000-0000000029b2',
          '00000000-0000-4000-8000-0000000029f1', 'I only asked about the deposit')$$, '23. a member appeals');
select throws_ok($$insert into public.appeals (user_id, action_id, message)
  values ('00000000-0000-4000-8000-0000000029b2', '00000000-0000-4000-8000-0000000029f1', 'Again')$$,
  '23505', null, '24. once per action');
select throws_ok($$update public.appeals set status = 'dismissed', resolved_at = now(),
  resolver_id = '00000000-0000-4000-8000-0000000029d4' where id = '00000000-0000-4000-8000-0000000029aa'$$,
  '23514', null, '25. not decided by the moderator who acted');
select lives_ok($$update public.appeals set status = 'dismissed', resolved_at = now(),
  resolver_id = '00000000-0000-4000-8000-0000000029e5' where id = '00000000-0000-4000-8000-0000000029aa'$$,
  '26. decided by another moderator');

-- Removing a role clears the claim; clients see none of it
delete from private.staff_roles where user_id = '00000000-0000-4000-8000-0000000029e5';
select ok((select not (raw_app_meta_data ? 'role') from auth.users where id = '00000000-0000-4000-8000-0000000029e5')
  and exists (select 1 from private.audit_log where action = 'admin.staff.revoke'
               and target_id = '00000000-0000-4000-8000-0000000029e5'),
  '27. removing a role clears app_metadata and is audited');
select ok(not has_table_privilege('authenticated', 'public.appeals', 'select')
  and not has_table_privilege('anon', 'public.appeals', 'select')
  and not has_schema_privilege('authenticated', 'private', 'usage'),
  '28. clients read none of it');

-- Review and QA follow-ups
select is((select count(*)::int from private.audit_log where target_id = '00000000-0000-4000-8000-0000000029d4'), 1, '29. (one grant row for d4 so far)');
insert into private.staff_roles (user_id, role, granted_by) values ('00000000-0000-4000-8000-0000000029d4', 'admin', '00000000-0000-4000-8000-0000000029c3')
  on conflict (user_id) do nothing;
select ok((select raw_app_meta_data ->> 'role' from auth.users where id = '00000000-0000-4000-8000-0000000029d4') = 'moderator'
  and (select count(*)::int from private.audit_log where target_id = '00000000-0000-4000-8000-0000000029d4') = 1,
  '30. an upsert that writes nothing changes no claim and audits nothing');
set local app.actor_id = '00000000-0000-4000-8000-0000000029d4';
select throws_ok($$update private.staff_roles set role = 'admin' where user_id = '00000000-0000-4000-8000-0000000029d4'$$,
  '23514', null, '31. a moderator cannot change roles');
set local app.actor_id = '00000000-0000-4000-8000-0000000029c3';
select lives_ok($$update private.staff_roles set role = 'admin' where user_id = '00000000-0000-4000-8000-0000000029d4'$$, '32. an admin promotes');
select ok(exists (select 1 from private.audit_log where action = 'admin.staff.change' and target_id = '00000000-0000-4000-8000-0000000029d4'::text
  and actor_id = '00000000-0000-4000-8000-0000000029c3' and actor_role = 'admin')
  and (select granted_by from private.staff_roles where user_id = '00000000-0000-4000-8000-0000000029d4') = '00000000-0000-4000-8000-0000000029c3',
  '33. the change names the admin who made it');
select lives_ok($$update private.staff_roles set role = 'moderator' where user_id = '00000000-0000-4000-8000-0000000029d4'$$, '34. and demotes');
select throws_ok($$delete from private.staff_roles where user_id = '00000000-0000-4000-8000-0000000029c3'$$, '23514', null,
  '35. the last admin stays');
set local app.actor_id = '';

select throws_ok($$delete from private.moderation_actions where id = '00000000-0000-4000-8000-0000000029f1'$$, '23514', null,
  '36. actions are not deleted');
select throws_ok($$truncate private.moderation_actions cascade$$, '23514', null, '37. nor truncated');
select throws_ok($$update private.moderation_actions set actor_id = null where id = '00000000-0000-4000-8000-0000000029f1'$$, '23514', null,
  '38. an actor is cleared only with their account');
select ok(exists (select 1 from private.audit_log where action = 'moderation.action.warn'
  and actor_id = '00000000-0000-4000-8000-0000000029d4' and target_id = '00000000-0000-4000-8000-0000000029b2'::text), '39. actions are audited');
select throws_ok($$update private.moderation_actions set reviewed_at = now(), reviewed_by = '00000000-0000-4000-8000-0000000029d4'
  where id = '00000000-0000-4000-8000-0000000029f2'$$, '23514', null, '40. reviewed once');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_role)
  values (null, 'warn', 'x', 'system')$$, '23514', null, '41. an action is about a member');

insert into public.profiles (id, display_name, intent) values ('00000000-0000-4000-8000-0000000029d4', 'Dev', 'need_room');
select throws_ok($$insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029d4', 'restore', 'x', '00000000-0000-4000-8000-0000000029d4', 'moderator')$$, '23514', null, '42. never on oneself');
insert into private.moderation_actions (id, target_user, action, reason, actor_id, actor_role)
  values ('00000000-0000-4000-8000-0000000029f3', '00000000-0000-4000-8000-0000000029b2', 'restore', 'Appeal upheld', '00000000-0000-4000-8000-0000000029c3', 'admin');
select throws_ok($$insert into public.appeals (user_id, action_id, message) values ('00000000-0000-4000-8000-0000000029b2', '00000000-0000-4000-8000-0000000029f3', 'x')$$,
  '23514', null, '43. a restore is not appealed');
select throws_ok($$insert into public.appeals (user_id, action_id, message, status, resolved_at, resolver_id)
  values ('00000000-0000-4000-8000-0000000029b2', '00000000-0000-4000-8000-0000000029f2', 'x', 'dismissed', now(), '00000000-0000-4000-8000-0000000029c3')$$, '23514', null, '44. an appeal starts open');
insert into public.appeals (id, user_id, action_id, message) values ('00000000-0000-4000-8000-0000000029ab', '00000000-0000-4000-8000-0000000029b2', '00000000-0000-4000-8000-0000000029f2', 'Not a broker');
select throws_ok($$update public.appeals set status = 'actioned', resolved_at = now() where id = '00000000-0000-4000-8000-0000000029ab'$$,
  '23514', null, '45. a decision says who decided');
select throws_ok($$update public.appeals set resolution_note = 'rewritten' where id = '00000000-0000-4000-8000-0000000029aa'$$,
  '23514', null, '46. a decided appeal stays decided');

-- Deleting the member keeps their actions (without them) and removes their appeals.
delete from auth.users where id = '00000000-0000-4000-8000-0000000029b2';
select ok((select count(*)::int from private.moderation_actions where id in ('00000000-0000-4000-8000-0000000029f1', '00000000-0000-4000-8000-0000000029f2') and target_user is null) = 2
  and not exists (select 1 from public.appeals where id in ('00000000-0000-4000-8000-0000000029aa', '00000000-0000-4000-8000-0000000029ab')),
  '47. a deleted member''s actions stay, their appeals go');

select * from finish();
rollback;

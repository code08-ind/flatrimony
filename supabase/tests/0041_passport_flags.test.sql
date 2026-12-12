-- pgTAP: 0041 (FR-PASS-06): removing a flagged Passport item is recorded as remove_content on a
-- `reference`; other content types stay as they were.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

set local session_replication_role = replica;
insert into auth.users (id, aud, role, phone) values
  ('00000000-0000-4000-8000-000000004101', 'authenticated', 'authenticated', '919800004101');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-000000004101', 'A', 'need_room');
set local session_replication_role = origin;

select lives_ok(
  $$insert into private.moderation_actions (target_user, action, reason, actor_role, content_type, content_id)
    values ('00000000-0000-4000-8000-000000004101', 'remove_content', 'Abusive reference', 'system',
            'reference', '00000000-0000-4000-8000-000000004110')$$,
  'a Passport item can be removed'
);
select throws_ok(
  $$insert into private.moderation_actions (target_user, action, reason, actor_role, content_type, content_id)
    values ('00000000-0000-4000-8000-000000004101', 'remove_content', 'x', 'system', 'review', '00000000-0000-4000-8000-000000004111')$$,
  '23514', null, 'only the known content types'
);
select throws_ok(
  $$insert into private.moderation_actions (target_user, action, reason, actor_role)
    values ('00000000-0000-4000-8000-000000004101', 'remove_content', 'x', 'system')$$,
  '23514', null, 'a removal names its content'
);

select * from finish();
rollback;

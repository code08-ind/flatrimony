-- pgTAP: 0032 (T6.2): identity bans name their action; an appeal's restore lifts a review hold only
-- when the appeal was against the pause itself.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

insert into auth.users (id, aud, role) values
  ('00000000-0000-4000-8000-0000000032a1', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000032b1', 'authenticated', 'authenticated');
insert into public.profiles (id, display_name, intent) values
  ('00000000-0000-4000-8000-0000000032b1', 'Held', 'have_room');
insert into private.staff_roles (user_id, role) values ('00000000-0000-4000-8000-0000000032a1', 'admin');

select has_column('private', 'banned_identities', 'action_id', 'a banned hash names the ban that made it');

-- Held for review, and warned.
insert into private.moderation_actions (id, target_user, action, reason, actor_role)
values ('00000000-0000-4000-8000-0000000032c1', '00000000-0000-4000-8000-0000000032b1', 'pause', 'risk', 'system');
select set_config('app.actor_id', '00000000-0000-4000-8000-0000000032a1', true);
insert into private.moderation_actions (id, target_user, action, reason, actor_id, actor_role)
values ('00000000-0000-4000-8000-0000000032c2', '00000000-0000-4000-8000-0000000032b1', 'warn', 'spam',
        '00000000-0000-4000-8000-0000000032a1', 'admin');
select ok((select review_hold_at is not null from public.profiles where id = '00000000-0000-4000-8000-0000000032b1'),
  'the pause holds the account');

-- An appeal against the warning, upheld: the hold stays.
insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role, details)
values ('00000000-0000-4000-8000-0000000032b1', 'restore', 'warning overturned',
        '00000000-0000-4000-8000-0000000032a1', 'admin', '{"appealOf": "00000000-0000-4000-8000-0000000032c2"}');
select ok((select review_hold_at is not null from public.profiles where id = '00000000-0000-4000-8000-0000000032b1'),
  'restoring after an appeal against a warning keeps the review hold');

-- An appeal against the pause itself, upheld: the hold goes.
insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role, details)
values ('00000000-0000-4000-8000-0000000032b1', 'restore', 'pause overturned',
        '00000000-0000-4000-8000-0000000032a1', 'admin', '{"appealOf": "00000000-0000-4000-8000-0000000032c1"}');
select ok((select review_hold_at is null from public.profiles where id = '00000000-0000-4000-8000-0000000032b1'),
  'restoring after an appeal against the pause lifts the hold');

-- A plain account restore (a review) still lifts a new hold.
insert into private.moderation_actions (target_user, action, reason, actor_role)
values ('00000000-0000-4000-8000-0000000032b1', 'pause', 'risk again', 'system');
insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
values ('00000000-0000-4000-8000-0000000032b1', 'restore', 'reviewed',
        '00000000-0000-4000-8000-0000000032a1', 'admin');
select ok((select review_hold_at is null from public.profiles where id = '00000000-0000-4000-8000-0000000032b1'),
  'an account restore without an appeal lifts the hold, as before');

select * from finish();
rollback;

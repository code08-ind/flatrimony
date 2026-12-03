-- 0029 — Moderation actions, staff roles and appeals (T6.1; FR-ADM-01..05, PRD §9; docs/04 §6.9,
-- §7, §15.23; docs/05 §3, §8.13, §8.21).
--
-- Most of what the admin app works on exists already: reports (0028), bans by identity hash (0007),
-- broker signals (0022), the append-only audit log (0024), devices and consents (0008), blocks
-- (0016), rate limits and idempotency keys. This adds the three pieces it still lacks:
--
--   private.staff_roles         who is a moderator or an admin (docs/05 §3): the source of truth the
--                               admin API checks (T6.2), so taking a role away works at once. A
--                               trigger mirrors it into the account's `app_metadata.role` (the JWT
--                               claim docs/05 names, for the admin app) and audits every grant,
--                               change and removal with the admin who made it.
--   private.moderation_actions  every warning, removal, suspension, ban and restore, with its reason
--                               and who took it (FR-ADM-03: a reason always, and an audit entry;
--                               PRD §9's ladder). The worker's automatic actions (T6.4) are `system`
--                               actions that wait for one human review. Never rewritten or deleted
--                               (only the retention purge may delete, like the audit log).
--   public.appeals              a member appeals an action taken on their account, once (PRD §9.4),
--                               decided by a staff member other than the one who acted.
--
-- Who is acting: staff changes made by the API name the acting admin in `app.actor_id` (set local)
-- or, for a grant, in `granted_by`; a change without one is the founder's SQL and is audited as
-- `system`. Staff rows are read FOR SHARE while checked, so a role cannot be taken away under an
-- action in flight.
--
-- None of them is readable or writable by clients (RLS on, no grants): the API and the worker only.

-- ---------------------------------------------------------------------------
-- Staff roles
-- ---------------------------------------------------------------------------
create table private.staff_roles (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  role        text not null,
  -- The admin who last set the role; null when the founder set it with SQL (the first admin).
  granted_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint staff_roles_role_chk check (role in ('moderator', 'admin')),
  constraint staff_roles_not_self_chk check (granted_by is null or granted_by <> user_id)
);

alter table private.staff_roles enable row level security;
revoke all on private.staff_roles from public, anon, authenticated;

comment on table private.staff_roles is
  'Moderators and admins (docs/05 §3), checked by the admin API; mirrored into app_metadata.role.';

-- The staff role of an account, or null. For the API and the worker; not callable by clients.
create or replace function private.staff_role(p_user uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.role from private.staff_roles s where s.user_id = p_user
$$;
revoke execute on function private.staff_role(uuid) from public, anon, authenticated;

-- The same, holding the staff row FOR SHARE until the transaction ends: a check made with it cannot
-- be undone by a concurrent revoke or demotion. Triggers only.
create or replace function private.lock_staff_role(p_user uuid) returns text
language sql
volatile
security definer
set search_path = ''
as $$
  select s.role from private.staff_roles s where s.user_id = p_user for share
$$;
revoke execute on function private.lock_staff_role(uuid) from public, anon, authenticated;

-- The acting staff member the API named for this transaction (`set local app.actor_id`), or null.
create or replace function private.current_actor() returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(current_setting('app.actor_id', true), '')::uuid
$$;
revoke execute on function private.current_actor() from public, anon, authenticated;

-- Before a write: who may grant, change or remove a role; the last admin stays.
create or replace function private.check_staff_role() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.current_actor();
begin
  if tg_op = 'INSERT' then
    actor := coalesce(new.granted_by, actor);
  end if;
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    raise exception 'staff_role_immutable' using errcode = '23514',
      detail = 'A staff role keeps its account';
  end if;
  if actor is not null and private.lock_staff_role(actor) is distinct from 'admin' then
    raise exception 'staff_grant_not_admin' using errcode = '23514',
      detail = 'Only an admin grants, changes or removes staff roles';
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.role = 'admin'
     and (tg_op = 'DELETE' or new.role <> 'admin')
     and exists (select 1 from auth.users u where u.id = old.user_id)
     and not exists (select 1 from private.staff_roles s
                      where s.role = 'admin' and s.user_id <> old.user_id) then
    raise exception 'staff_last_admin' using errcode = '23514',
      detail = 'The last admin cannot be removed';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'INSERT' or new.role is distinct from old.role then
    -- Whoever set the role (the FK's set-null on a deleted granter changes nothing else).
    new.granted_by := actor;
    new.updated_at := now();
  elsif new.granted_by is not null and new.granted_by is distinct from old.granted_by then
    raise exception 'staff_granter_immutable' using errcode = '23514',
      detail = 'The granter changes only with the role';
  end if;
  return new;
end $$;
revoke execute on function private.check_staff_role() from public, anon, authenticated;

-- After a write that happened: mirror the role into app_metadata and audit it.
create or replace function private.sync_staff_role() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := case when tg_op = 'DELETE' then private.current_actor() else new.granted_by end;
begin
  if tg_op = 'UPDATE' and new.role is not distinct from old.role then
    return new;
  end if;
  if tg_op = 'DELETE' then
    -- (When the account itself is being deleted there is no app_metadata left to clear.)
    update auth.users set raw_app_meta_data = raw_app_meta_data - 'role' where id = old.user_id;
  else
    update auth.users
       set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', new.role)
     where id = new.user_id;
  end if;
  insert into private.audit_log (actor_id, actor_role, action, target_type, target_id, metadata)
  values (actor, case when actor is null then 'system' else 'admin' end,
          case tg_op when 'INSERT' then 'admin.staff.grant'
                     when 'UPDATE' then 'admin.staff.change'
                     else 'admin.staff.revoke' end,
          'user', coalesce(new.user_id, old.user_id)::text,
          jsonb_build_object('role', coalesce(new.role, old.role)));
  return null;
end $$;
revoke execute on function private.sync_staff_role() from public, anon, authenticated;

create trigger staff_roles_check
  before insert or update or delete on private.staff_roles
  for each row execute function private.check_staff_role();
create trigger staff_roles_sync
  after insert or update or delete on private.staff_roles
  for each row execute function private.sync_staff_role();

-- ---------------------------------------------------------------------------
-- Moderation actions
-- ---------------------------------------------------------------------------
create table private.moderation_actions (
  id           uuid primary key default gen_random_uuid(),
  -- The member acted on; null once their account is deleted (the action stays for the record).
  target_user  uuid references public.profiles(id) on delete set null,
  action       public.mod_action not null,
  reason       text not null,
  -- The report it answers, if any.
  report_id    uuid references public.reports(id) on delete set null,
  -- The content a removal (or its restore) is about.
  content_type text,
  content_id   uuid,
  -- Who acted: a staff member (as the role they held), or the system (the worker, T6.4).
  actor_id     uuid references auth.users(id) on delete set null,
  actor_role   text not null,
  expires_at   timestamptz,                       -- suspensions only (PRD §9: 7 days)
  -- Ids and rule names only (e.g. the risk score behind an automatic pause); never personal data.
  details      jsonb not null default '{}',
  -- A system action waits for a human: who looked at it and when.
  reviewed_by  uuid references auth.users(id) on delete set null,
  reviewed_at  timestamptz,
  created_at   timestamptz not null default now(),
  constraint moderation_actions_action_chk check (action <> 'none'),
  constraint moderation_actions_reason_chk check (char_length(btrim(reason)) between 1 and 1000),
  constraint moderation_actions_actor_chk check (actor_role in ('moderator', 'admin', 'system')),
  -- The system has no account; a staff actor's id goes only if their account is deleted.
  constraint moderation_actions_system_chk check (actor_role <> 'system' or actor_id is null),
  constraint moderation_actions_not_self_chk check (actor_id is null or target_user is null or actor_id <> target_user),
  constraint moderation_actions_suspend_chk check (
    (action = 'suspend') = (expires_at is not null) and (expires_at is null or expires_at > created_at)),
  constraint moderation_actions_content_chk check (
    (content_type is null) = (content_id is null)
    and (content_type is null or content_type in ('listing', 'message', 'photo'))
    and (action <> 'remove_content' or content_id is not null)),
  constraint moderation_actions_details_chk check (
    jsonb_typeof(details) = 'object' and pg_column_size(details) <= 2000),
  constraint moderation_actions_review_chk check (
    (reviewed_at is null or (actor_role = 'system' and reviewed_at >= created_at))
    and (reviewed_by is null or reviewed_at is not null))
);
create index moderation_actions_target_idx on private.moderation_actions (target_user, created_at desc)
  where target_user is not null;
create index moderation_actions_report_idx on private.moderation_actions (report_id)
  where report_id is not null;
-- The admin app's queue of automatic actions waiting for a human (members still there).
create index moderation_actions_review_idx on private.moderation_actions (created_at)
  where actor_role = 'system' and reviewed_at is null and target_user is not null;

alter table private.moderation_actions enable row level security;
revoke all on private.moderation_actions from public, anon, authenticated;

comment on table private.moderation_actions is
  'Every moderation action with its reason and actor (FR-ADM-03, PRD §9), audited. Never rewritten; system actions await review.';

-- A staff actor acts as the role they hold, never on themselves; an action is about a member
-- (a content removal or restore may name only the content); it is taken now. Afterwards a system
-- action is reviewed once, by staff, and nothing else changes: ids are cleared only when what they
-- point at is deleted. Deletes need the retention purge's flag (as the audit log, 0024).
create or replace function private.check_moderation_action() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('DELETE', 'TRUNCATE') then
    if tg_op = 'DELETE' and current_setting('app.audit_purge', true) = 'on' then
      return old;
    end if;
    raise exception 'moderation_action_kept' using errcode = '23514',
      detail = 'Moderation actions are kept for the record';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    if new.actor_role <> 'system' and new.actor_role is distinct from private.lock_staff_role(new.actor_id) then
      raise exception 'moderation_actor_not_staff' using errcode = '23514',
        detail = 'A staff action is taken by a staff member holding that role';
    end if;
    if new.target_user is null and not (new.action in ('remove_content', 'restore') and new.content_id is not null) then
      raise exception 'moderation_target_required' using errcode = '23514',
        detail = 'An action is about a member (or, for content, names the content)';
    end if;
    if new.reviewed_at is not null or new.reviewed_by is not null then
      raise exception 'moderation_review_later' using errcode = '23514',
        detail = 'An action is reviewed after it is taken';
    end if;
    return new;
  end if;
  if new.id is distinct from old.id
     or new.action is distinct from old.action
     or new.reason is distinct from old.reason
     or new.content_type is distinct from old.content_type
     or new.content_id is distinct from old.content_id
     or new.actor_role is distinct from old.actor_role
     or new.expires_at is distinct from old.expires_at
     or new.details is distinct from old.details
     or new.created_at is distinct from old.created_at
     or (new.target_user is distinct from old.target_user
         and (new.target_user is not null or exists (select 1 from public.profiles p where p.id = old.target_user)))
     or (new.report_id is distinct from old.report_id
         and (new.report_id is not null or exists (select 1 from public.reports r where r.id = old.report_id)))
     or (new.actor_id is distinct from old.actor_id
         and (new.actor_id is not null or exists (select 1 from auth.users u where u.id = old.actor_id))) then
    raise exception 'moderation_action_immutable' using errcode = '23514',
      detail = 'A moderation action is never rewritten';
  end if;
  if old.reviewed_at is not null then
    if new.reviewed_at is distinct from old.reviewed_at
       or (new.reviewed_by is distinct from old.reviewed_by
           and (new.reviewed_by is not null or exists (select 1 from auth.users u where u.id = old.reviewed_by))) then
      raise exception 'moderation_already_reviewed' using errcode = '23514',
        detail = 'An action is reviewed once';
    end if;
  elsif new.reviewed_at is not null then
    if new.reviewed_by is null or private.lock_staff_role(new.reviewed_by) is null then
      raise exception 'moderation_reviewer_not_staff' using errcode = '23514',
        detail = 'A staff member reviews an automatic action';
    end if;
    new.reviewed_at := now();
  end if;
  return new;
end $$;
revoke execute on function private.check_moderation_action() from public, anon, authenticated;

-- Every action and review goes to the audit log (FR-ADM-03), ids only.
create or replace function private.audit_moderation_action() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into private.audit_log (actor_id, actor_role, action, target_type, target_id, metadata)
    values (new.actor_id, new.actor_role, 'moderation.action.' || new.action::text, 'user',
            new.target_user::text,
            jsonb_strip_nulls(jsonb_build_object('actionId', new.id, 'reportId', new.report_id,
              'contentType', new.content_type, 'contentId', new.content_id)));
  elsif old.reviewed_at is null and new.reviewed_at is not null then
    insert into private.audit_log (actor_id, actor_role, action, target_type, target_id, metadata)
    values (new.reviewed_by, private.staff_role(new.reviewed_by), 'moderation.action.review', 'user',
            new.target_user::text, jsonb_build_object('actionId', new.id));
  end if;
  return null;
end $$;
revoke execute on function private.audit_moderation_action() from public, anon, authenticated;

create trigger moderation_actions_check
  before insert or update or delete on private.moderation_actions
  for each row execute function private.check_moderation_action();
create trigger moderation_actions_no_truncate
  before truncate on private.moderation_actions
  for each statement execute function private.check_moderation_action();
create trigger moderation_actions_audit
  after insert or update on private.moderation_actions
  for each row execute function private.audit_moderation_action();

-- ---------------------------------------------------------------------------
-- Appeals
-- ---------------------------------------------------------------------------
create table public.appeals (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles(id) on delete cascade,
  action_id       uuid not null references private.moderation_actions(id) on delete cascade,
  message         text not null,
  status          public.report_status not null default 'open',
  resolver_id     uuid references auth.users(id) on delete set null,
  resolution_note text,
  created_at      timestamptz not null default now(),
  resolved_at     timestamptz,
  constraint appeals_message_chk check (char_length(btrim(message)) between 1 and 1000),
  constraint appeals_note_chk check (resolution_note is null or char_length(resolution_note) <= 2000),
  constraint appeals_resolved_chk check (
    (status in ('actioned', 'dismissed')) = (resolved_at is not null)
    and (resolved_at is null or resolved_at >= created_at)),
  -- Never decided by the member who appealed.
  constraint appeals_not_self_chk check (resolver_id is null or resolver_id <> user_id),
  -- Once per action (PRD §9.4).
  constraint appeals_once unique (action_id)
);
create index appeals_queue_idx on public.appeals (status, created_at) where status in ('open', 'in_review');
create index appeals_user_idx on public.appeals (user_id, created_at desc);

alter table public.appeals enable row level security;
revoke all on public.appeals from anon, authenticated;

comment on table public.appeals is
  'Appeals of moderation actions, once each (PRD §9.4), decided by a different staff member. API only.';

-- An appeal is new and open, the acted-on member's own, of a real action (not a restore). It keeps
-- its member, action and words. It is decided (now) by a staff member other than the one who acted
-- (PRD §9.4), and a decision stands: status, decider, note and time are then fixed.
create or replace function private.check_appeal() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  a private.moderation_actions;
begin
  select * into a from private.moderation_actions m where m.id = new.action_id;
  if tg_op = 'INSERT' then
    new.created_at := now();
    if new.status <> 'open' or new.resolver_id is not null or new.resolved_at is not null
       or new.resolution_note is not null then
      raise exception 'appeal_starts_open' using errcode = '23514',
        detail = 'An appeal starts open';
    end if;
    if a.target_user is distinct from new.user_id or a.action = 'restore' then
      raise exception 'appeal_not_own_action' using errcode = '23514',
        detail = 'A member appeals an action taken on their own account';
    end if;
    return new;
  end if;
  if new.user_id is distinct from old.user_id or new.action_id is distinct from old.action_id
     or new.message is distinct from old.message or new.created_at is distinct from old.created_at then
    raise exception 'appeal_immutable' using errcode = '23514',
      detail = 'An appeal keeps its member, action and message';
  end if;
  if old.status in ('actioned', 'dismissed') then
    if new.status is distinct from old.status or new.resolved_at is distinct from old.resolved_at
       or new.resolution_note is distinct from old.resolution_note
       or (new.resolver_id is distinct from old.resolver_id
           and (new.resolver_id is not null or exists (select 1 from auth.users u where u.id = old.resolver_id))) then
      raise exception 'appeal_decided' using errcode = '23514',
        detail = 'A decided appeal stays decided';
    end if;
    return new;
  end if;
  if new.resolver_id is not null then
    if private.lock_staff_role(new.resolver_id) is null then
      raise exception 'appeal_resolver_not_staff' using errcode = '23514',
        detail = 'Staff decide appeals';
    end if;
    if new.resolver_id = a.actor_id then
      raise exception 'appeal_same_moderator' using errcode = '23514',
        detail = 'An appeal is decided by someone other than who took the action';
    end if;
  end if;
  if new.status in ('actioned', 'dismissed') then
    if new.resolver_id is null then
      raise exception 'appeal_needs_resolver' using errcode = '23514',
        detail = 'A decided appeal says who decided it';
    end if;
    new.resolved_at := now();
  end if;
  return new;
end $$;
revoke execute on function private.check_appeal() from public, anon, authenticated;

create trigger appeals_check
  before insert or update on public.appeals
  for each row execute function private.check_appeal();

-- Decisions go to the audit log, ids only.
create or replace function private.audit_appeal() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status not in ('actioned', 'dismissed') and new.status in ('actioned', 'dismissed') then
    insert into private.audit_log (actor_id, actor_role, action, target_type, target_id, metadata)
    values (new.resolver_id, private.staff_role(new.resolver_id), 'moderation.appeal.decide', 'user',
            new.user_id::text,
            jsonb_build_object('appealId', new.id, 'actionId', new.action_id, 'outcome', new.status));
  end if;
  return null;
end $$;
revoke execute on function private.audit_appeal() from public, anon, authenticated;

create trigger appeals_audit
  after update on public.appeals
  for each row execute function private.audit_appeal();

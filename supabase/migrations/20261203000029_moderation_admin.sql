-- 0029 — Moderation actions, staff roles and appeals (T6.1; FR-ADM-01..05, PRD §9; docs/04 §6.9,
-- §7, §15.23; docs/05 §3, §8.13, §8.21).
--
-- Most of what the admin app works on exists already: reports (0028), bans by identity hash (0007),
-- broker signals (0022), the append-only audit log (0024), devices and consents (0008), blocks
-- (0016), rate limits and idempotency keys. This adds the three pieces it still lacks:
--
--   private.staff_roles         who is a moderator or an admin (docs/05 §3). The API checks this
--                               table on every admin request, so taking a role away works at once;
--                               a trigger mirrors it into the account's `app_metadata.role` (the
--                               JWT claim docs/05 names, read by the admin app) and writes every
--                               grant, change and removal to the audit log.
--   private.moderation_actions  every warning, removal, suspension, ban and restore, with its reason
--                               and who took it (FR-ADM-03: a reason always; PRD §9's ladder). The
--                               worker's automatic actions (T6.4) are `system` actions that wait
--                               for a human review (`reviewed_at`). Rows are never rewritten.
--   public.appeals              a member appeals an action taken on their account, once (PRD §9.4),
--                               decided by a different staff member from the one who acted.
--
-- None of them is readable or writable by clients (RLS on, no grants): the API and the worker only.

-- ---------------------------------------------------------------------------
-- Staff roles
-- ---------------------------------------------------------------------------
create table private.staff_roles (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  role        text not null,
  -- The admin who granted it; null when the founder grants it with SQL (the first admin).
  granted_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint staff_roles_role_chk check (role in ('moderator', 'admin')),
  constraint staff_roles_not_self_chk check (granted_by is null or granted_by <> user_id)
);

alter table private.staff_roles enable row level security;
revoke all on private.staff_roles from public, anon, authenticated;

comment on table private.staff_roles is
  'Moderators and admins (docs/05 §3). The API checks it on every admin request; mirrored into app_metadata.role.';

-- The staff role of an account, or null. For the API and the worker (BYPASSRLS roles read the table
-- directly too); not callable by clients.
create or replace function private.staff_role(p_user uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select s.role from private.staff_roles s where s.user_id = p_user
$$;
revoke execute on function private.staff_role(uuid) from public, anon, authenticated;

-- A grant comes from an admin (or from SQL, with no granter); the role is mirrored into the
-- account's app_metadata so the next JWT carries it; every change is audited.
create or replace function private.sync_staff_role() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('INSERT', 'UPDATE') then
    if new.granted_by is not null
       and (tg_op = 'INSERT' or new.granted_by is distinct from old.granted_by) then
      if not exists (select 1 from private.staff_roles s
                      where s.user_id = new.granted_by and s.role = 'admin') then
        raise exception 'staff_grant_not_admin' using errcode = '23514',
          detail = 'Only an admin grants staff roles';
      end if;
    end if;
    if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
      raise exception 'staff_role_immutable' using errcode = '23514',
        detail = 'A staff role keeps its account';
    end if;
    new.updated_at := now();
    update auth.users
       set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                               || jsonb_build_object('role', new.role)
     where id = new.user_id;
    if tg_op = 'INSERT' or new.role is distinct from old.role then
      insert into private.audit_log (actor_id, actor_role, action, target_type, target_id, metadata)
      values (new.granted_by, case when new.granted_by is null then 'system' else 'admin' end,
              case when tg_op = 'INSERT' then 'admin.staff.grant' else 'admin.staff.change' end,
              'user', new.user_id::text, jsonb_build_object('role', new.role));
    end if;
    return new;
  end if;
  -- DELETE (also when the account itself is deleted: then there is no app_metadata left to clear).
  update auth.users
     set raw_app_meta_data = raw_app_meta_data - 'role'
   where id = old.user_id;
  insert into private.audit_log (actor_id, actor_role, action, target_type, target_id, metadata)
  values (null, 'system', 'admin.staff.revoke', 'user', old.user_id::text,
          jsonb_build_object('role', old.role));
  return old;
end $$;
revoke execute on function private.sync_staff_role() from public, anon, authenticated;

create trigger staff_roles_sync_ins_upd
  before insert or update on private.staff_roles
  for each row execute function private.sync_staff_role();
create trigger staff_roles_sync_del
  after delete on private.staff_roles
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
  constraint moderation_actions_suspend_chk check (
    (action = 'suspend') = (expires_at is not null) and (expires_at is null or expires_at > created_at)),
  constraint moderation_actions_content_chk check (
    (content_type is null) = (content_id is null)
    and (content_type is null or content_type in ('listing', 'message', 'photo'))
    and (action <> 'remove_content' or content_id is not null)),
  constraint moderation_actions_details_chk check (
    jsonb_typeof(details) = 'object' and pg_column_size(details) <= 2000),
  constraint moderation_actions_review_chk check (
    reviewed_at is null or (actor_role = 'system' and reviewed_at >= created_at))
);
create index moderation_actions_target_idx on private.moderation_actions (target_user, created_at desc)
  where target_user is not null;
create index moderation_actions_report_idx on private.moderation_actions (report_id)
  where report_id is not null;
-- The admin app's queue of automatic actions waiting for a human.
create index moderation_actions_review_idx on private.moderation_actions (created_at)
  where actor_role = 'system' and reviewed_at is null;

alter table private.moderation_actions enable row level security;
revoke all on private.moderation_actions from public, anon, authenticated;

comment on table private.moderation_actions is
  'Every moderation action with its reason and actor (FR-ADM-03, PRD §9). Never rewritten; system actions await review.';

-- A staff actor acts as the role they hold; a system action is reviewed once, by staff; nothing else
-- changes after the fact (the account purge may still clear `target_user`, a deleted report or
-- staff account its id).
create or replace function private.check_moderation_action() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.actor_role <> 'system' and new.actor_role is distinct from private.staff_role(new.actor_id) then
      raise exception 'moderation_actor_not_staff' using errcode = '23514',
        detail = 'A staff action is taken by a staff member holding that role';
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
     or (new.target_user is distinct from old.target_user and new.target_user is not null)
     or (new.report_id is distinct from old.report_id and new.report_id is not null)
     or (new.actor_id is distinct from old.actor_id and new.actor_id is not null) then
    raise exception 'moderation_action_immutable' using errcode = '23514',
      detail = 'A moderation action is never rewritten';
  end if;
  if old.reviewed_at is not null and (new.reviewed_at is distinct from old.reviewed_at
       or (new.reviewed_by is distinct from old.reviewed_by and new.reviewed_by is not null)) then
    raise exception 'moderation_already_reviewed' using errcode = '23514',
      detail = 'An action is reviewed once';
  end if;
  if old.reviewed_at is null and new.reviewed_at is not null
     and (new.reviewed_by is null or private.staff_role(new.reviewed_by) is null) then
    raise exception 'moderation_reviewer_not_staff' using errcode = '23514',
      detail = 'A staff member reviews an automatic action';
  end if;
  if old.reviewed_at is null and new.reviewed_at is null and new.reviewed_by is not null then
    raise exception 'moderation_review_time' using errcode = '23514',
      detail = 'A review says when';
  end if;
  return new;
end $$;
revoke execute on function private.check_moderation_action() from public, anon, authenticated;

create trigger moderation_actions_check
  before insert or update on private.moderation_actions
  for each row execute function private.check_moderation_action();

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
  -- Once per action (PRD §9.4).
  constraint appeals_once unique (action_id)
);
create index appeals_queue_idx on public.appeals (status, created_at) where status in ('open', 'in_review');
create index appeals_user_idx on public.appeals (user_id, created_at desc);

alter table public.appeals enable row level security;
revoke all on public.appeals from anon, authenticated;

comment on table public.appeals is
  'Appeals of moderation actions, once each (PRD §9.4), decided by a different staff member. API only.';

-- An appeal is the acted-on member's own, of a real action (not a restore); it is decided by a staff
-- member other than the one who acted (PRD §9.4), and keeps its member, action and words.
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
    if a.target_user is distinct from new.user_id or a.action = 'restore' then
      raise exception 'appeal_not_own_action' using errcode = '23514',
        detail = 'A member appeals an action taken on their own account';
    end if;
  elsif new.user_id is distinct from old.user_id or new.action_id is distinct from old.action_id
        or new.message is distinct from old.message or new.created_at is distinct from old.created_at then
    raise exception 'appeal_immutable' using errcode = '23514',
      detail = 'An appeal keeps its member, action and message';
  elsif old.status in ('actioned', 'dismissed') and new.status is distinct from old.status then
    raise exception 'appeal_decided' using errcode = '23514',
      detail = 'A decided appeal stays decided';
  end if;
  if new.resolver_id is not null and (tg_op = 'INSERT' or new.resolver_id is distinct from old.resolver_id) then
    if private.staff_role(new.resolver_id) is null then
      raise exception 'appeal_resolver_not_staff' using errcode = '23514',
        detail = 'Staff decide appeals';
    end if;
    if new.resolver_id = a.actor_id then
      raise exception 'appeal_same_moderator' using errcode = '23514',
        detail = 'An appeal is decided by someone other than who took the action';
    end if;
  end if;
  if new.status in ('actioned', 'dismissed') and new.resolver_id is null
     and (tg_op = 'INSERT' or old.status not in ('actioned', 'dismissed')) then
    raise exception 'appeal_needs_resolver' using errcode = '23514',
      detail = 'A decided appeal says who decided it';
  end if;
  return new;
end $$;
revoke execute on function private.check_appeal() from public, anon, authenticated;

create trigger appeals_check
  before insert or update on public.appeals
  for each row execute function private.check_appeal();

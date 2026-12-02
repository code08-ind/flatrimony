-- 0027 — Notification settings and push delivery (T5.7; FR-NOTIF-01..04; docs/05 §8.14, §10;
-- docs/04 §15.21).
--
-- public.notification_settings: what a member does not want pushed (by category) and their quiet
--   hours (default 11 PM–8 AM, India time). Safety is not a category here: it is always pushed,
--   quiet hours or not (FR-NOTIF-03). No row means the defaults.
-- public.notifications gains its push state: the worker pushes each new notification once to the
--   member's devices, holds it through quiet hours, and records how it went. The in-app centre
--   shows every notification whatever its push state.

create table public.notification_settings (
  user_id          uuid primary key references public.profiles(id) on delete cascade,
  muted_categories text[] not null default '{}',
  quiet_hours      boolean not null default true,
  quiet_start      time not null default '23:00',
  quiet_end        time not null default '08:00',
  updated_at       timestamptz not null default now(),
  constraint notification_settings_categories_chk check (
    muted_categories <@ array['matches', 'messages', 'meetups', 'listings', 'account']::text[]
    and cardinality(muted_categories) <= 5),
  constraint notification_settings_quiet_chk check (quiet_start <> quiet_end),
  -- On the half hour (the app's picker moves in 30-minute steps).
  constraint notification_settings_step_chk check (
    extract(second from quiet_start) = 0 and extract(second from quiet_end) = 0
    and extract(minute from quiet_start) in (0, 30) and extract(minute from quiet_end) in (0, 30))
);

-- API and worker only (docs/04 §5): RLS on, nothing granted to clients.
alter table public.notification_settings enable row level security;
revoke all on public.notification_settings from anon, authenticated;

alter table public.notifications
  -- null: not decided yet. sent: pushed to at least one device. Otherwise why not: the member muted
  -- its category, has no device with a push token, read it before it went, it waited too long
  -- (quiet hours or the worker down), or every try failed.
  add column push_state       text,
  add column push_attempts    smallint not null default 0,
  add column push_claimed_at  timestamptz,
  add column pushed_at        timestamptz,
  add constraint notifications_push_state_chk check (
    push_state is null or push_state in ('sent', 'muted', 'no_device', 'read', 'expired', 'failed')),
  add constraint notifications_pushed_chk check ((push_state is null) = (pushed_at is null)),
  add constraint notifications_push_attempts_chk check (push_attempts between 0 and 10);

-- Notifications made before push existed are never pushed late.
update public.notifications set push_state = 'expired', pushed_at = now() where push_state is null;

-- The worker's scan: undecided notifications, oldest first.
create index notifications_push_pending_idx on public.notifications (created_at)
  where push_state is null;
-- The unread badge.
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;
-- Devices that can receive a push, per member.
create index devices_push_idx on public.devices (user_id) where push_token is not null;

-- FR-HOME-01 (v1.2): the chore rota of a stay. Each chore has a recurrence and an ordered rotation
-- of members; the one at `current_index` is up next, for `next_due_on`. Done moves the turn on and
-- the date forward; a skip moves that member to the end of the rotation (the next one takes it).
--
-- docs/04 §6.8, with these changes: `created_by` (set null when that account is purged); the
-- rotation holds 1–12 members and `current_index` stays inside it; a completion records who did
-- it (or skipped it) for which due day, once per member per day.
-- API-only: RLS on, no client grants.
create table public.chores (
  id            uuid primary key default gen_random_uuid(),
  stay_id       uuid not null references public.stays (id) on delete cascade,
  title         text not null,
  recurrence    public.chore_recurrence not null,
  rotation      uuid[] not null,
  current_index smallint not null default 0,
  next_due_on   date not null,
  is_active     boolean not null default true,
  created_by    uuid references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now(),
  constraint chores_title_chk check (char_length(btrim(title)) between 1 and 60),
  constraint chores_rotation_chk check (cardinality(rotation) between 1 and 12),
  constraint chores_index_chk check (current_index >= 0 and current_index < cardinality(rotation))
);
create index chores_stay_idx on public.chores (stay_id) where is_active;

create table public.chore_completions (
  id           uuid primary key default gen_random_uuid(),
  chore_id     uuid not null references public.chores (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  due_on       date not null,
  completed_at timestamptz not null default now(),
  skipped      boolean not null default false,
  unique (chore_id, due_on, user_id)
);
create index chore_completions_user_idx on public.chore_completions (user_id);

alter table public.chores enable row level security;
alter table public.chore_completions enable row level security;
revoke all on public.chores, public.chore_completions from public, anon, authenticated;

comment on table public.chores is 'FR-HOME-01: a recurring chore of a stay with its rotation of members';
comment on table public.chore_completions is 'FR-HOME-01: who did (or skipped) a chore for which due day';

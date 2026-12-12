-- FR-PASS-03/04 (v1.1): review rounds on a stay. 30 days after a stay starts, when a member moves
-- out, and every 6 months, each member of the round confirms or disputes habit tags for each other
-- member and may write a private reference (20–500 characters). Double-blind: nobody sees the
-- others' inputs until everyone in the round has submitted or 14 days pass (reveal_at).
--
-- docs/04 §6.8, with these changes:
--   * `due_on`: the day the round is for (start + 30, the move-out day, start + 6n months); one
--     round per stay, trigger and day;
--   * `review_round_members`: who the round is for (the stay's members on that day, including the
--     one moving out) and when each submitted; "everyone submitted" is read from it;
--   * confirmations and references are between members of the same round (a trigger checks);
--   * references are shown after the reveal unless a moderator removed them (FR-PASS-06 flags,
--     next); `moderation_status` starts `pending`.
-- API-only: RLS on, no client grants.
create table public.review_rounds (
  id          uuid primary key default gen_random_uuid(),
  stay_id     uuid not null references public.stays (id) on delete cascade,
  trigger     text not null,
  due_on      date not null,
  opened_at   timestamptz not null default now(),
  reveal_at   timestamptz not null,
  revealed_at timestamptz,
  constraint review_rounds_trigger_chk check (trigger in ('day_30', 'move_out', 'six_months')),
  constraint review_rounds_reveal_chk check (reveal_at > opened_at),
  unique (stay_id, trigger, due_on)
);
-- The worker reveals rounds whose time has come.
create index review_rounds_unrevealed_idx on public.review_rounds (reveal_at)
  where revealed_at is null;

create table public.review_round_members (
  round_id     uuid not null references public.review_rounds (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  submitted_at timestamptz,
  primary key (round_id, user_id)
);
create index review_round_members_user_idx on public.review_round_members (user_id);

create table public.habit_confirmations (
  id           uuid primary key default gen_random_uuid(),
  round_id     uuid not null references public.review_rounds (id) on delete cascade,
  from_user    uuid not null references public.profiles (id) on delete cascade,
  to_user      uuid not null references public.profiles (id) on delete cascade,
  tag_id       text not null references ref.habit_tags (id),
  verdict      public.confirmation_verdict not null,
  submitted_at timestamptz not null default now(),
  is_hidden    boolean not null default false,
  unique (round_id, from_user, to_user, tag_id),
  constraint habit_confirmations_not_self_chk check (from_user <> to_user)
);
create index habit_confirmations_to_user_idx on public.habit_confirmations (to_user)
  where is_hidden = false;

create table public.flatmate_references (
  id                uuid primary key default gen_random_uuid(),
  round_id          uuid not null references public.review_rounds (id) on delete cascade,
  from_user         uuid not null references public.profiles (id) on delete cascade,
  to_user           uuid not null references public.profiles (id) on delete cascade,
  body              text not null,
  moderation_status public.moderation_status not null default 'pending',
  submitted_at      timestamptz not null default now(),
  unique (round_id, from_user, to_user),
  constraint flatmate_references_not_self_chk check (from_user <> to_user),
  constraint flatmate_references_body_chk check (char_length(body) between 20 and 500)
);
create index flatmate_references_to_user_idx on public.flatmate_references (to_user);

-- Both people in a confirmation or reference are members of its round.
create function private.review_inputs_members_chk() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if (select count(*) from public.review_round_members
       where round_id = new.round_id and user_id in (new.from_user, new.to_user)) <> 2 then
    raise exception 'both people must be members of the round' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger habit_confirmations_members before insert or update on public.habit_confirmations
  for each row execute function private.review_inputs_members_chk();
create trigger flatmate_references_members before insert or update on public.flatmate_references
  for each row execute function private.review_inputs_members_chk();

alter table public.review_rounds enable row level security;
alter table public.review_round_members enable row level security;
alter table public.habit_confirmations enable row level security;
alter table public.flatmate_references enable row level security;
revoke all on public.review_rounds, public.review_round_members, public.habit_confirmations,
  public.flatmate_references from public, anon, authenticated;

comment on table public.review_rounds is 'FR-PASS-03/04: a review round on a stay, double-blind until reveal';
comment on table public.review_round_members is 'FR-PASS-03: who a review round is for, and when each submitted';
comment on table public.habit_confirmations is 'FR-PASS-03: a member confirms or disputes a habit tag for another';
comment on table public.flatmate_references is 'FR-PASS-03: a private reference (20–500 characters), shown to matches after reveal';

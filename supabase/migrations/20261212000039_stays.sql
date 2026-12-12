-- FR-PASS-02 (v1.1): a Stay. When a match is "Rishta pakka" (moving_in), either member starts a
-- stay with a start date; the other confirms and it becomes active. A member leaves with a date;
-- when fewer than two remain the stay ends. Past stays feed the Flatmate Passport (FR-PASS-05);
-- review rounds (FR-PASS-03/04) come in a later migration.
--
-- docs/04 §6.8, with these additions:
--   * one stay per match (`origin_match_id` unique) and one open membership per member: a member is
--     in at most one stay they have not left;
--   * dates in order: a stay ends on or after it started, a member leaves on or after joining;
--   * an ended stay has an end date, an active one none, and both were confirmed (`activated_at`);
--     the API leaves every member when a stay ends;
--   * `created_by` survives its member's purge (set null), so the others keep the stay.
-- API-only: RLS on, no client grants (the API checks membership and returns 404 otherwise).
create table public.stays (
  id              uuid primary key default gen_random_uuid(),
  listing_id      uuid references public.listings (id) on delete set null,
  origin_match_id uuid references public.matches (id) on delete set null,
  status          public.stay_status not null default 'pending_confirmation',
  started_on      date not null,
  ended_on        date,
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  activated_at    timestamptz,
  constraint stays_dates_chk check (ended_on is null or ended_on >= started_on),
  constraint stays_status_chk check (
    (status = 'pending_confirmation' and ended_on is null and activated_at is null)
    or (status = 'active' and ended_on is null and activated_at is not null)
    or (status = 'ended' and ended_on is not null and activated_at is not null))
);
create unique index stays_origin_match_key on public.stays (origin_match_id)
  where origin_match_id is not null;

create table public.stay_members (
  stay_id      uuid not null references public.stays (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  joined_on    date not null,
  left_on      date,
  confirmed_at timestamptz,
  primary key (stay_id, user_id),
  constraint stay_members_dates_chk check (left_on is null or left_on >= joined_on)
);
-- One stay at a time: a member who has not left one cannot be in another.
create unique index stay_members_user_open_key on public.stay_members (user_id)
  where left_on is null;

alter table public.stays enable row level security;
alter table public.stay_members enable row level security;
revoke all on public.stays, public.stay_members from public, anon, authenticated;

comment on table public.stays is 'FR-PASS-02: a stay started from a moving_in match';
comment on table public.stay_members is 'FR-PASS-02: who lives in a stay, when they joined, confirmed and left';

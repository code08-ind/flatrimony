-- FR-HOME-03 (v1.2): anonymous nudges from templates ("Dishes are pending"), sent to everyone else
-- living in the stay; at most 3 a day per member.
--
-- docs/04 §6.8, as designed: a nudge never stores who sent it. The daily limit is kept apart, in
-- private.nudge_quota: how many nudges a member sent on a day (India time), never which ones.
-- API-only: RLS on, no client grants.
create table public.nudges (
  id         uuid primary key default gen_random_uuid(),
  stay_id    uuid not null references public.stays (id) on delete cascade,
  template   text not null,
  created_at timestamptz not null default now(),
  constraint nudges_template_chk check (
    template in ('dishes_pending', 'trash_out', 'bill_due', 'quiet_hours', 'cleaning_turn')
  )
);
create index nudges_stay_idx on public.nudges (stay_id, created_at desc);

create table private.nudge_quota (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day     date not null,
  sent    smallint not null,
  primary key (user_id, day),
  constraint nudge_quota_sent_chk check (sent between 1 and 3)
);

alter table public.nudges enable row level security;
alter table private.nudge_quota enable row level security;
revoke all on public.nudges from public, anon, authenticated;
revoke all on private.nudge_quota from public, anon, authenticated;

comment on table public.nudges is 'FR-HOME-03: an anonymous nudge to a stay (the sender is never stored)';
comment on table private.nudge_quota is 'FR-HOME-03: nudges a member sent on a day (count only), for the limit of 3';

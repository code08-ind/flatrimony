-- 0067 — Leaving, replacing and removing a housemate; home chat reports; refunds in one place
-- (FR-PASS-02, FR-REPL-01..03, FR-CHAT-06, FR-CHAT-10, FR-PAY-04; docs/04 §6.8, §15.52).
--
--   * Moving out on a later day is a plan (`stay_members.leaving_on`): the member keeps the home
--     until that day is over, then the worker applies it. Everything that asks "do they live here"
--     (`left_on is null`) is unchanged.
--   * A replacement everyone approved answers for themselves (`replacement_answers`): they join only
--     once they say yes, verified.
--   * Housemates can agree to remove someone (`stay_removal_votes`); an admin can do it too.
--   * A message in the home chat can be removed by a moderator (`stay_messages.deleted_at`).
--   * Leaving a stay and refunding a purchase are one function each, used by the API and the worker.
--
-- Expand-only: new columns, tables and functions.

alter table public.stay_members
  add column leaving_on date,
  add constraint stay_members_leaving_chk
    check (leaving_on is null or (left_on is null and leaving_on >= joined_on));
create index stay_members_leaving_idx on public.stay_members (leaving_on)
  where leaving_on is not null;
comment on column public.stay_members.leaving_on is
  'FR-PASS-02: the day they plan to move out; they live there until it is over';

create table public.replacement_answers (
  request_id   uuid not null references public.replacement_requests (id) on delete cascade,
  candidate_id uuid not null references public.profiles (id) on delete cascade,
  accepted     boolean not null,
  decided_at   timestamptz not null default now(),
  primary key (request_id, candidate_id)
);
create index replacement_answers_candidate_idx on public.replacement_answers (candidate_id);
comment on table public.replacement_answers is
  'FR-REPL-02: the chosen candidate''s own answer; they join only after a yes';

create table public.stay_removal_votes (
  stay_id    uuid not null references public.stays (id) on delete cascade,
  target_id  uuid not null references public.profiles (id) on delete cascade,
  voter_id   uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (stay_id, target_id, voter_id),
  constraint stay_removal_votes_not_self_chk check (target_id <> voter_id)
);
create index stay_removal_votes_target_idx on public.stay_removal_votes (target_id);
create index stay_removal_votes_voter_idx on public.stay_removal_votes (voter_id);
comment on table public.stay_removal_votes is
  'FR-PASS-02: housemates who want a member removed; everyone else living there must agree';

alter table public.replacement_answers enable row level security;
alter table public.stay_removal_votes enable row level security;
revoke all on public.replacement_answers, public.stay_removal_votes from public, anon, authenticated;

alter table public.stay_messages add column deleted_at timestamptz;
comment on column public.stay_messages.deleted_at is
  'FR-CHAT-10: removed by a moderator; hidden from the home, kept for moderators';

-- A member leaves an active stay on a day. p_reveal_days: opens a move-out review round for the
-- people who lived together (null: none). With fewer than two left the stay ends that day.
create function private.leave_stay(p_stay uuid, p_user uuid, p_day date, p_reveal_days integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  others  uuid[];
  lived   uuid[];
  ending  boolean;
  round   uuid;
  req     record;
  chore   record;
  turns   uuid[];
  turn    integer;
begin
  perform 1 from public.stays where id = p_stay and status = 'active' for update;
  if not found then
    return;
  end if;
  update public.stay_members
     set left_on = greatest(joined_on, p_day), leaving_on = null
   where stay_id = p_stay and user_id = p_user and left_on is null;
  if not found then
    return;
  end if;
  select coalesce(array_agg(user_id), '{}') into others
    from public.stay_members where stay_id = p_stay and left_on is null;
  ending := cardinality(others) < 2;

  if p_reveal_days is not null then
    -- Not the person who took their place: those two never lived together.
    select coalesce(array_agg(u), '{}') into lived
      from unnest(others || p_user) as u
     where not exists (select 1 from public.replacement_requests r
                        where r.stay_id = p_stay and r.status = 'filled'
                          and r.leaving_user = p_user and r.accepted_candidate = u);
    if cardinality(lived) >= 2 then
      insert into public.review_rounds (stay_id, trigger, due_on, reveal_at)
      values (p_stay, 'move_out', p_day, now() + make_interval(days => p_reveal_days))
      on conflict (stay_id, trigger, due_on) do nothing
      returning id into round;
      if round is not null then
        insert into public.review_round_members (round_id, user_id)
        select round, u from unnest(lived) as u;
        insert into public.notifications (user_id, type, title_key, params, deep_link)
        select p.id, 'stay.review_open', 'notifications.stay.reviewOpen',
               jsonb_build_object('roundId', round::text), 'flatrimony://review'
          from public.profiles p where p.id = any(lived) and p.deleted_at is null;
      end if;
    end if;
  end if;

  -- Someone who left without a replacement, or a stay that ends, is not looking for one any more.
  -- A draft made for it goes too; a published listing stays its owner's.
  for req in
    select id, listing_id from public.replacement_requests
     where stay_id = p_stay and status = 'open' and (ending or leaving_user = p_user)
     for update
  loop
    update public.replacement_requests set status = 'cancelled', decided_at = now()
     where id = req.id;
    update public.listings set status = 'removed', deleted_at = now()
     where id = req.listing_id and status = 'draft' and deleted_at is null;
  end loop;

  delete from public.stay_removal_votes
   where stay_id = p_stay and (ending or p_user in (target_id, voter_id));

  if ending then
    -- Fewer than two remain: the stay ends that day, and the last member leaves with it.
    update public.stay_members set left_on = greatest(joined_on, p_day), leaving_on = null
     where stay_id = p_stay and left_on is null;
    update public.stays set status = 'ended', ended_on = greatest(started_on, p_day)
     where id = p_stay;
  else
    -- The others keep sharing chores without them (FR-HOME-01). The turn stays with whoever was
    -- next: an earlier member's removal shifts it back by one.
    for chore in
      select id, rotation, current_index from public.chores
       where stay_id = p_stay and is_active and p_user = any(rotation)
       for update
    loop
      turns := array_remove(chore.rotation, p_user);
      if cardinality(turns) = 0 then
        update public.chores set is_active = false where id = chore.id;
      else
        turn := case when array_position(chore.rotation, p_user) - 1 < chore.current_index
                     then chore.current_index - 1 else chore.current_index end;
        if turn >= cardinality(turns) then
          turn := 0;
        end if;
        update public.chores set rotation = turns, current_index = turn where id = chore.id;
      end if;
    end loop;
  end if;
  insert into public.notifications (user_id, type, title_key, params, deep_link)
  select u, case when ending then 'stay.ended' else 'stay.member_left' end,
         case when ending then 'notifications.stay.ended' else 'notifications.stay.memberLeft' end,
         jsonb_build_object('stayId', p_stay::text), 'flatrimony://stay'
    from unnest(others) as u;
end $$;

-- Moves out everyone whose planned day is over. Stays another run is working on are left to it.
create function private.apply_due_leaves(p_today date, p_reveal_days integer, p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  due  record;
  done integer := 0;
begin
  for due in
    select sm.stay_id, sm.user_id, sm.leaving_on
      from public.stay_members sm
      join public.stays s on s.id = sm.stay_id and s.status = 'active'
     where sm.left_on is null and sm.leaving_on < p_today
     order by sm.leaving_on, sm.stay_id, sm.user_id
     limit p_limit
  loop
    perform 1 from public.stays where id = due.stay_id for update skip locked;
    continue when not found;
    -- Changed or called off since it was read.
    perform 1 from public.stay_members
      where stay_id = due.stay_id and user_id = due.user_id and left_on is null
        and leaving_on = due.leaving_on;
    continue when not found;
    perform private.leave_stay(due.stay_id, due.user_id, due.leaving_on, p_reveal_days);
    done := done + 1;
  end loop;
  return done;
end $$;

-- Ends a paid purchase after its money went back. False when it was not paid (or already refunded).
create function private.refund_purchase(p_purchase uuid, p_reason text, p_by uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  pu public.purchases;
begin
  update public.purchases
     set status = 'refunded', refunded_at = now(), refund_reason = p_reason, refunded_by = p_by
   where id = p_purchase and status = 'paid'
  returning * into pu;
  if not found then
    return false;
  end if;
  -- Passes (or boosts of the same listing) bought on top of it start that much earlier: without
  -- this, refunding the first of two would leave the member with its time as well.
  update public.purchases later
     set valid_from = later.valid_from - (pu.valid_until - greatest(pu.valid_from, now())),
         valid_until = later.valid_until - (pu.valid_until - greatest(pu.valid_from, now()))
   where later.user_id = pu.user_id and later.product = pu.product and later.status = 'paid'
     and later.listing_id is not distinct from pu.listing_id
     and later.valid_from >= pu.valid_until
     and pu.valid_until > greatest(pu.valid_from, now());
  if pu.product = 'listing_boost_7d' and pu.listing_id is not null then
    update public.listings set boost_until = (
      select max(valid_until) from public.purchases
       where listing_id = pu.listing_id and product = 'listing_boost_7d' and status = 'paid')
     where id = pu.listing_id;
  end if;
  return true;
end $$;

revoke execute on function private.leave_stay(uuid, uuid, date, integer) from public, anon, authenticated;
revoke execute on function private.apply_due_leaves(date, integer, integer) from public, anon, authenticated;
revoke execute on function private.refund_purchase(uuid, text, uuid) from public, anon, authenticated;

-- 0025 — Meet-up reminders and "Still interested?" (T5.5; FR-MEET-02, 03; docs/04 §11).
--
-- The worker's tick reminds both members 24 hours and 1 hour before an accepted meet-up
-- (FR-MEET-02), and 2 hours after it marks it completed and asks both, privately, "Still
-- interested?" (FR-MEET-03). Each step is recorded on the meet-up, in the same statement that does
-- it, so two workers at once (or a retry) never send it twice.

alter table public.meetups
  add column reminded_day_at  timestamptz,
  add column reminded_hour_at timestamptz,
  add column completed_at     timestamptz,
  add constraint meetups_completed_chk check ((status = 'completed') = (completed_at is not null));

-- Reminders: accepted meet-ups by start time.
create index meetups_reminders_idx on public.meetups (starts_at)
  where status = 'accepted' and (reminded_day_at is null or reminded_hour_at is null);
-- Proposals nobody answered before their time.
create index meetups_stale_proposals_idx on public.meetups (starts_at) where status = 'proposed';

-- Account deletion with an answered meet-up (T5.5 E2E): deleting a member removes their matches and
-- those matches' meet-ups, and sets the meet-ups' responded_by to null on the way. 0021's trigger
-- then looked for the match's members, found none, and refused, so the deletion failed. Same rules,
-- except that an update whose match is already gone (that cascade) is let through.
create or replace function private.check_meetup() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  a uuid;
  b uuid;
begin
  if tg_op = 'UPDATE' and (new.match_id is distinct from old.match_id
                           or new.proposed_by is distinct from old.proposed_by
                           or new.created_at is distinct from old.created_at) then
    raise exception 'meetup_immutable' using errcode = '23514',
      detail = 'A meet-up keeps its match, proposer and creation time';
  end if;
  select m.user_a, m.user_b into a, b from public.matches m where m.id = new.match_id;
  -- Its match is gone: an account deletion is removing the match and this meet-up with it (the
  -- deleted member's responded_by is set to null on the way). Let the cascade through.
  if tg_op = 'UPDATE' and a is null then
    return new;
  end if;
  if new.proposed_by is distinct from a and new.proposed_by is distinct from b then
    raise exception 'not_match_member' using errcode = '23514',
      detail = 'Only the two members of a match can propose a meet-up in it';
  end if;
  if tg_op = 'INSERT' and (new.status <> 'proposed' or new.starts_at <= now()) then
    raise exception 'meetup_proposal' using errcode = '23514',
      detail = 'A meet-up starts as a proposal for a time ahead';
  end if;
  if tg_op = 'INSERT' and exists (
    select 1 from public.matches m where m.id = new.match_id and m.status = 'closed') then
    raise exception 'match_closed' using errcode = '23514',
      detail = 'A closed match takes no new meet-ups';
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status and not (
       (old.status = 'proposed' and new.status in ('accepted', 'declined', 'cancelled'))
    or (old.status = 'accepted' and new.status in ('cancelled', 'completed'))) then
    raise exception 'meetup_status' using errcode = '23514',
      detail = 'A meet-up moves from proposed to accepted, declined or cancelled, then to cancelled or completed';
  end if;
  -- An answer names who gave it (the column becomes null only if that account is deleted later).
  if tg_op = 'UPDATE' and new.status is distinct from old.status
     and new.status in ('accepted', 'declined') and new.responded_by is null then
    raise exception 'meetup_answer' using errcode = '23514',
      detail = 'An accepted or declined meet-up names who answered';
  end if;
  if new.responded_by is not null and new.responded_by is distinct from a
     and new.responded_by is distinct from b then
    raise exception 'not_match_member' using errcode = '23514',
      detail = 'Only the other member of the match answers a meet-up';
  end if;
  if cardinality(new.checked_in_by) > 0 and new.status not in ('accepted', 'completed') then
    raise exception 'meetup_check_in' using errcode = '23514',
      detail = 'Check-ins happen on an accepted meet-up';
  end if;
  if exists (select 1 from unnest(new.checked_in_by) u where u is distinct from a and u is distinct from b)
     or cardinality(new.checked_in_by) <> (select count(distinct u) from unnest(new.checked_in_by) u) then
    raise exception 'meetup_check_in' using errcode = '23514',
      detail = 'Only the two members check in, once each';
  end if;
  return new;
end $$;

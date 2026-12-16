-- 0057 — Showing your room in a person match (T5.4 follow-up; FR-CHAT-03, FR-LST-06; docs/04
-- §15.48, docs/05 §8.9).
--
-- Two members can match as people (a person match), not through a room. When one of them has a
-- room listed, they had no way to show it in that chat or share its address. Now the room's owner
-- can show one of their live rooms there (a room card in the chat); the address then follows the
-- room match's rule (FR-LST-06): the other member asks, the owner shares, both are needed.
--
-- public.match_rooms: at most one room per person match, shown by its owner (a member of the
-- match), live when shown, and allowed for the other member: a women-only room only to a
-- DigiLocker-verified woman, a men-only room only to a verified man (founder rule: women-only
-- spaces are visible only to verified women). It cannot be taken back or swapped (like a shared
-- number); it goes with the match or the listing.
--
-- Expand-only: a new table, and the address checks of 0024 also accept such a room.

create table public.match_rooms (
  match_id    uuid primary key references public.matches(id) on delete cascade,
  listing_id  uuid not null references public.listings(id) on delete cascade,
  shared_by   uuid not null references public.profiles(id) on delete cascade,
  shared_at   timestamptz not null default now()
);
create index match_rooms_listing_idx on public.match_rooms (listing_id);
create index match_rooms_shared_by_idx on public.match_rooms (shared_by);

create or replace function private.check_match_room() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  other_gender public.verified_gender;
  rule public.gender_preference;
begin
  if tg_op = 'UPDATE' then
    raise exception 'match_room_final' using errcode = '23514',
      detail = 'A room shown in a match stays as it was';
  end if;
  select case when m.user_a = new.shared_by then ob.verified_gender else oa.verified_gender end
    into other_gender
    from public.matches m
    join public.profiles oa on oa.id = m.user_a
    join public.profiles ob on ob.id = m.user_b
   where m.id = new.match_id and m.kind = 'person' and m.status <> 'closed'
     and new.shared_by in (m.user_a, m.user_b);
  if not found then
    raise exception 'match_room_member' using errcode = '23514',
      detail = 'A room is shown in an open person match by one of its members';
  end if;
  if not exists (
    select 1 from public.listings l
     where l.id = new.listing_id and l.owner_id = new.shared_by
       and l.status = 'active' and l.deleted_at is null) then
    raise exception 'match_room_listing' using errcode = '23514',
      detail = 'Only the owner''s own live room can be shown';
  end if;
  select r.gender_rule into rule from public.listing_rules r where r.listing_id = new.listing_id;
  if (rule = 'female_only' and other_gender is distinct from 'female')
     or (rule = 'male_only' and other_gender is distinct from 'male') then
    raise exception 'match_room_gender' using errcode = '23514',
      detail = 'This room is for the other gender only';
  end if;
  return new;
end $$;
revoke execute on function private.check_match_room() from public, anon, authenticated;

create trigger match_rooms_check
  before insert or update on public.match_rooms
  for each row execute function private.check_match_room();

alter table public.match_rooms enable row level security;
revoke all on public.match_rooms from anon, authenticated;

-- The address of a room match's own room, or of the room shown in a person match: asked for by
-- the match's other member (never the owner).
create or replace function private.check_address_request() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.matches m
      join public.listings l on l.id = new.listing_id
     where m.id = new.match_id
       and (   (m.kind = 'room' and m.listing_id = new.listing_id)
            or (m.kind = 'person' and exists (
                  select 1 from public.match_rooms mr
                   where mr.match_id = m.id and mr.listing_id = new.listing_id)))
       and l.owner_id <> new.requested_by and new.requested_by in (m.user_a, m.user_b)) then
    raise exception 'address_request_member' using errcode = '23514',
      detail = 'Only the match''s other member asks for that room''s address';
  end if;
  return new;
end $$;

-- ...and shared by that room's owner (a member of the match).
create or replace function private.check_address_share() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.matches m
      join public.listings l on l.id = new.listing_id
     where m.id = new.match_id
       and (   (m.kind = 'room' and m.listing_id = new.listing_id)
            or (m.kind = 'person' and exists (
                  select 1 from public.match_rooms mr
                   where mr.match_id = m.id and mr.listing_id = new.listing_id)))
       and l.owner_id = new.shared_by and new.shared_by in (m.user_a, m.user_b)) then
    raise exception 'address_share_owner' using errcode = '23514',
      detail = 'Only the room''s owner shares its address';
  end if;
  return new;
end $$;

comment on table public.match_rooms is
  'The room its owner showed in a person match (docs/04 §15.48). API-only.';

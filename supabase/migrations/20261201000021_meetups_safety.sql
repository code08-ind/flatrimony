-- 0021 — Meet-ups and safety (T5.1; docs/04 §6.7, §7, §12, §13; FR-MEET-01..03, FR-SAFE-01..03).
--
--   public.meetups                   Pehli Mulaqat: a meet-up or flat visit proposed in a match's chat
--   public.trusted_contacts          up to 3 people a member's safety alerts go to
--   public.safety_sessions           live location sharing during a visit, or an SOS (≤ 3 hours)
--   private.safety_location_points   the shared points, deleted when the session ends (job safety.purge)
--
-- The API writes all of it. Members read their matches' meet-ups (RLS, Realtime); trusted contacts,
-- sessions and points never reach a client directly: the API serves them, and the public share page
-- is opened with a token whose SHA-256 is all that is stored. Differences from the §6.7 sketch:
--   * a meet-up is proposed by one of the match's members for a time ahead, keeps its match and
--     proposer, and is answered by the other member (who and when are recorded); its status moves
--     only forward (proposed → accepted, declined or cancelled; accepted → cancelled or completed),
--     and check-ins (by members, once each) happen only on an accepted one;
--   * a flat visit has no point: the flat's exact location is shared only through the audited
--     address share (FR-LST-06), never through the meet-up;
--   * members read a match's meet-ups only while it is open (an unmatch or a block hides them,
--     FR-CHAT-06, 07), as for its messages;
--   * a trusted contact's phone is AES-256-GCM in the API (docs/04 §13: version 1 ‖ iv ‖ data ‖ tag),
--     its name is display text, and a member has at most 3 (trigger, FR-SAFE-01);
--   * a session's token hash is a SHA-256 (32 bytes); it ends after it starts and lasts at most
--     3 hours (FR-SAFE-02); a visit session's meet-up is one of the member's own matches'.

-- ---------------------------------------------------------------------------
-- Meet-ups (FR-MEET-01)
-- ---------------------------------------------------------------------------
create table public.meetups (
  id             uuid primary key default gen_random_uuid(),
  match_id       uuid not null references public.matches(id) on delete cascade,
  proposed_by    uuid not null references public.profiles(id) on delete cascade,
  starts_at      timestamptz not null,
  place_name     text not null,
  place_location extensions.geography(Point, 4326),
  is_flat_visit  boolean not null default false,
  status         public.meetup_status not null default 'proposed',
  responded_at   timestamptz,
  -- The member who accepted or declined: never the proposer.
  responded_by   uuid references public.profiles(id) on delete set null,
  -- v1.1 check-in: who said they arrived.
  checked_in_by  uuid[] not null default '{}',
  created_at     timestamptz not null default now(),
  constraint meetups_place_name_chk check (
    char_length(place_name) between 1 and 120 and public.is_display_text(place_name)),
  -- Proposed: not answered yet. Accepted or declined: answered, at that time.
  constraint meetups_responded_chk check (
    (status = 'proposed' and responded_at is null and responded_by is null)
    or (status in ('accepted', 'declined') and responded_at is not null)
    or status in ('cancelled', 'completed')),
  constraint meetups_responder_chk check (responded_by is null or responded_by <> proposed_by),
  -- A flat visit's place is the flat: its exact point is shared only by the address share.
  constraint meetups_flat_visit_chk check (not is_flat_visit or place_location is null),
  constraint meetups_responded_after_chk check (responded_at is null or responded_at >= created_at),
  constraint meetups_checked_in_chk check (
    cardinality(checked_in_by) <= 2 and array_position(checked_in_by, null) is null)
);
create index meetups_match_idx on public.meetups (match_id, starts_at desc);
-- Reminders 24 h and 1 h before (FR-MEET-02) and "Still interested?" after (FR-MEET-03).
create index meetups_upcoming_idx on public.meetups (starts_at) where status = 'accepted';
create index meetups_proposed_by_idx on public.meetups (proposed_by);
create index meetups_responded_by_idx on public.meetups (responded_by) where responded_by is not null;

-- Proposed by a member for a time ahead and answered by the other; statuses move forward only;
-- check-ins by members, once each, on an accepted meet-up; a meet-up keeps its match and proposer.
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
revoke execute on function private.check_meetup() from public, anon, authenticated;

create trigger meetups_check
  before insert or update on public.meetups
  for each row execute function private.check_meetup();

alter table public.meetups enable row level security;
revoke all on public.meetups from anon, authenticated;
grant select on public.meetups to authenticated;

create policy meetups_select_member on public.meetups for select to authenticated
  using (exists (
    select 1 from public.matches m
     where m.id = meetups.match_id and public.uid() in (m.user_a, m.user_b)
       and m.status <> 'closed'));

-- ---------------------------------------------------------------------------
-- Trusted contacts (FR-SAFE-01)
-- ---------------------------------------------------------------------------
create table public.trusted_contacts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  name        text not null,
  -- E.164, AES-256-GCM in the API: version (1) ‖ iv (12) ‖ ciphertext ‖ tag (16).
  phone_enc   bytea not null,
  phone_last4 text not null,
  created_at  timestamptz not null default now(),
  constraint trusted_contacts_name_chk check (
    char_length(name) between 1 and 60 and public.is_display_text(name)),
  constraint trusted_contacts_phone_enc_chk check (
    octet_length(phone_enc) >= 1 + 12 + 1 + 16 and get_byte(phone_enc, 0) = 1),
  constraint trusted_contacts_last4_chk check (phone_last4 ~ '^[0-9]{4}$')
);
create index trusted_contacts_user_idx on public.trusted_contacts (user_id);

-- At most 3 per member (FR-SAFE-01). The member's row is locked first, so two adds at once cannot
-- both pass the count.
create or replace function private.trusted_contacts_limit() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.profiles p where p.id = new.user_id for no key update;
  if (select count(*) from public.trusted_contacts t
       where t.user_id = new.user_id and t.id <> new.id) >= 3 then
    raise exception 'trusted_contacts_limit' using errcode = '23514',
      detail = 'A member has at most 3 trusted contacts';
  end if;
  return new;
end $$;
revoke execute on function private.trusted_contacts_limit() from public, anon, authenticated;

create trigger trusted_contacts_limit
  before insert or update of user_id on public.trusted_contacts
  for each row execute function private.trusted_contacts_limit();

alter table public.trusted_contacts enable row level security;
revoke all on public.trusted_contacts from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Safety sessions and their points (FR-SAFE-02, 03)
-- ---------------------------------------------------------------------------
create table public.safety_sessions (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles(id) on delete cascade,
  type             public.safety_session_type not null,
  meetup_id        uuid references public.meetups(id) on delete set null,
  -- SHA-256 of the 32-byte token in the link sent to trusted contacts; the token is never stored.
  share_token_hash bytea not null unique,
  started_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  ended_at         timestamptz,
  constraint safety_sessions_token_chk check (octet_length(share_token_hash) = 32),
  constraint safety_sessions_expiry_chk check (
    expires_at > started_at and expires_at <= started_at + interval '3 hours'),
  constraint safety_sessions_ended_chk check (ended_at is null or ended_at >= started_at)
);
create index safety_sessions_user_idx on public.safety_sessions (user_id, started_at desc);
-- The expiry task ends live sessions past expires_at, then safety.purge deletes their points.
create index safety_sessions_live_idx on public.safety_sessions (expires_at) where ended_at is null;
create index safety_sessions_meetup_idx on public.safety_sessions (meetup_id) where meetup_id is not null;

-- A session belongs to its member for good; its meet-up is one of that member's matches'.
create or replace function private.check_safety_session() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.user_id is distinct from old.user_id
                           or new.share_token_hash is distinct from old.share_token_hash
                           or new.started_at is distinct from old.started_at) then
    raise exception 'safety_session_immutable' using errcode = '23514',
      detail = 'A safety session keeps its member, token and start';
  end if;
  if new.meetup_id is not null
     and (tg_op = 'INSERT' or new.meetup_id is distinct from old.meetup_id)
     and not exists (
       select 1 from public.meetups mu join public.matches m on m.id = mu.match_id
        where mu.id = new.meetup_id and new.user_id in (m.user_a, m.user_b)) then
    raise exception 'not_match_member' using errcode = '23514',
      detail = 'A safety session can only name a meet-up of the member''s own match';
  end if;
  if tg_op = 'INSERT' and new.meetup_id is not null and exists (
    select 1 from public.meetups mu join public.matches m on m.id = mu.match_id
     where mu.id = new.meetup_id and m.status = 'closed') then
    raise exception 'match_closed' using errcode = '23514',
      detail = 'A safety session cannot start for a closed match''s meet-up';
  end if;
  if tg_op = 'UPDATE' and old.ended_at is not null and (new.ended_at is distinct from old.ended_at
                                                        or new.expires_at is distinct from old.expires_at) then
    raise exception 'safety_session_immutable' using errcode = '23514',
      detail = 'An ended session stays ended, as it was';
  end if;
  return new;
end $$;
revoke execute on function private.check_safety_session() from public, anon, authenticated;

create trigger safety_sessions_check
  before insert or update on public.safety_sessions
  for each row execute function private.check_safety_session();

alter table public.safety_sessions enable row level security;
revoke all on public.safety_sessions from anon, authenticated;

-- Points are kept only while the session is live (docs/04 §12): safety.purge deletes them at most
-- 5 minutes after it ends or expires. The private schema is never exposed to clients.
create table private.safety_location_points (
  session_id   uuid not null references public.safety_sessions(id) on delete cascade,
  recorded_at  timestamptz not null,
  location     extensions.geography(Point, 4326) not null,
  accuracy_m   real,
  primary key (session_id, recorded_at),
  constraint safety_points_accuracy_chk check (accuracy_m is null or (accuracy_m >= 0 and accuracy_m <= 100000))
);
-- RLS on with no policies as well (docs/04 §7: every table), so a mistaken grant still shows nothing.
alter table private.safety_location_points enable row level security;
revoke all on private.safety_location_points from public, anon, authenticated;

-- Points are added only while the session is live (not ended, not expired), recorded during it (a
-- few minutes' slack for a phone's batch), and never changed afterwards.
create or replace function private.check_safety_point() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'safety_point_immutable' using errcode = '23514',
      detail = 'A recorded location point is never changed';
  end if;
  if not exists (
    select 1 from public.safety_sessions s
     where s.id = new.session_id and s.ended_at is null and s.expires_at > now()
       and new.recorded_at between s.started_at - interval '5 minutes' and now() + interval '1 minute') then
    raise exception 'safety_session_over' using errcode = '23514',
      detail = 'Location points are only recorded during a live session';
  end if;
  return new;
end $$;
revoke execute on function private.check_safety_point() from public, anon, authenticated;

create trigger safety_points_live
  before insert or update on private.safety_location_points
  for each row execute function private.check_safety_point();

-- ---------------------------------------------------------------------------
-- Realtime: meet-up proposals and answers reach both apps live (RLS applies). Trusted contacts and
-- safety sessions stay out: they are never readable by clients.
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.meetups;
  end if;
end $$;

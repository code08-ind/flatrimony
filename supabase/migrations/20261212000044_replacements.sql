-- FR-REPL-01..03 (v1.1): the replacement finder. A member moving out of an active stay starts a
-- request with their move-out date; the stay's listing (if any) is copied as a draft they own and
-- finish in the listing editor. People who like that listing are candidates; every remaining member
-- approves or rejects each one. When all approve, the candidate joins the stay and the leaving
-- member's membership ends on the move-out date.
--
-- docs/04 §6.8, with these changes:
--   * one open request per stay; `decided_at` when filled or cancelled;
--   * `leaving_user` and `accepted_candidate` are set null when an account is purged (the stay's
--     history stays);
--   * approvals carry who decided and are unique per request, candidate and approver.
-- API-only: RLS on, no client grants.
create table public.replacement_requests (
  id                 uuid primary key default gen_random_uuid(),
  stay_id            uuid not null references public.stays (id) on delete cascade,
  leaving_user       uuid references public.profiles (id) on delete set null,
  listing_id         uuid references public.listings (id) on delete set null,
  move_out_on        date not null,
  status             public.replacement_status not null default 'open',
  accepted_candidate uuid references public.profiles (id) on delete set null,
  created_at         timestamptz not null default now(),
  decided_at         timestamptz,
  constraint replacement_requests_decided_chk check ((status = 'open') = (decided_at is null)),
  constraint replacement_requests_filled_chk check (status <> 'filled' or accepted_candidate is not null)
);
create unique index replacement_requests_open_key on public.replacement_requests (stay_id)
  where status = 'open';
create index replacement_requests_listing_idx on public.replacement_requests (listing_id)
  where status = 'open';

create table public.replacement_approvals (
  request_id   uuid not null references public.replacement_requests (id) on delete cascade,
  candidate_id uuid not null references public.profiles (id) on delete cascade,
  approver_id  uuid not null references public.profiles (id) on delete cascade,
  verdict      public.approval_verdict not null,
  decided_at   timestamptz not null default now(),
  primary key (request_id, candidate_id, approver_id),
  constraint replacement_approvals_not_self_chk check (candidate_id <> approver_id)
);

-- FR-LST-01 still holds: only someone living in the flat lists a room. A member moving out of a
-- stay with an open replacement request is such a person, whatever their profile's intent: they
-- may own (and publish) the listing for their own room.
create function public.lists_own_room(uid uuid, lid uuid) returns boolean
  language sql stable security definer
  set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = uid and p.intent = 'have_room')
      or exists (select 1 from public.replacement_requests r
                  join public.stay_members sm on sm.stay_id = r.stay_id and sm.user_id = uid
                 where r.leaving_user = uid and r.status = 'open'
                   and (r.listing_id is null or r.listing_id = lid))
$$;
revoke execute on function public.lists_own_room(uuid, uuid) from public, anon, authenticated;

create or replace function public.listing_owner_has_room() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.lists_own_room(new.owner_id, new.id) then
    raise exception 'listing_owner_not_have_room' using errcode = '23514',
      detail = 'Only have_room members (or a member replacing themselves) create listings (FR-LST-01)';
  end if;
  return new;
end $$;

create or replace function public.assert_listing_complete(lid uuid, check_owner boolean) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.listings;
  photos int;
  videos int;
begin
  select * into l from public.listings where id = lid;
  if not found or l.status not in ('pending_review', 'active') or l.deleted_at is not null then
    return;
  end if;
  if not exists (select 1 from public.listing_rules r where r.listing_id = lid) then
    raise exception 'listing_incomplete' using errcode = '23514', detail = 'rules';
  end if;
  if not exists (select 1 from public.listing_costs c where c.listing_id = lid) then
    raise exception 'listing_incomplete' using errcode = '23514', detail = 'costs';
  end if;
  select count(*) filter (where kind = 'photo' and moderation_status <> 'rejected'),
         count(*) filter (where kind = 'walkthrough_video' and moderation_status <> 'rejected')
    into photos, videos
    from public.listing_media m where m.listing_id = lid;
  if photos < 3 then
    raise exception 'listing_incomplete' using errcode = '23514', detail = 'photos';
  end if;
  if videos <> 1 then
    raise exception 'listing_incomplete' using errcode = '23514', detail = 'video';
  end if;
  if check_owner and not (
       exists (select 1 from public.profiles p where p.id = l.owner_id and p.is_identity_verified)
       and public.lists_own_room(l.owner_id, lid)) then
    raise exception 'listing_incomplete' using errcode = '23514', detail = 'owner';
  end if;
end $$;

alter table public.replacement_requests enable row level security;
alter table public.replacement_approvals enable row level security;
revoke all on public.replacement_requests, public.replacement_approvals from public, anon, authenticated;

comment on table public.replacement_requests is 'FR-REPL-01: a member moving out looks for a replacement; the remaining members approve';
comment on table public.replacement_approvals is 'FR-REPL-02: each remaining member''s verdict on each candidate';

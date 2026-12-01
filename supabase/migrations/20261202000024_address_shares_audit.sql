-- 0024 — Address shares and the audit log (T5.4; docs/04 §6.9; FR-LST-06, FR-CHAT-03).
--
--   public.address_shares   a room's owner showed one match the exact address and pin (FR-LST-06:
--                           hidden until shared; discovery shows the area and a ~500 m point)
--   private.audit_log       who did what with personal data or as staff, append-only
--
-- The API writes both and serves the shared address; neither table is readable by clients.
-- Differences from the §6.9 sketch: an address share is for the room match's own room, by that
-- room's owner, one of the match's members (trigger); the audit log carries no personal data in
-- `metadata` (ids and event names only) and cannot be changed or deleted, only purged with the
-- account as docs/04 §12 says.

create table public.address_shares (
  match_id    uuid not null references public.matches(id) on delete cascade,
  listing_id  uuid not null references public.listings(id) on delete cascade,
  shared_by   uuid not null references public.profiles(id) on delete cascade,
  shared_at   timestamptz not null default now(),
  primary key (match_id, listing_id)
);
create index address_shares_listing_idx on public.address_shares (listing_id);
create index address_shares_shared_by_idx on public.address_shares (shared_by);

-- The room match's own room, shared by its owner (a member of the match).
create or replace function private.check_address_share() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.matches m
      join public.listings l on l.id = m.listing_id
     where m.id = new.match_id and m.kind = 'room' and l.id = new.listing_id
       and l.owner_id = new.shared_by and new.shared_by in (m.user_a, m.user_b)) then
    raise exception 'address_share_owner' using errcode = '23514',
      detail = 'Only the room''s owner shares its address, with a match for that room';
  end if;
  return new;
end $$;
revoke execute on function private.check_address_share() from public, anon, authenticated;

create trigger address_shares_check
  before insert or update on public.address_shares
  for each row execute function private.check_address_share();

alter table public.address_shares enable row level security;
revoke all on public.address_shares from anon, authenticated;

create table private.audit_log (
  id          bigserial primary key,
  actor_id    uuid,
  actor_role  text not null,
  action      text not null,
  target_type text,
  target_id   text,
  -- Ids and event names only: never names, phones, addresses or message text.
  metadata    jsonb not null default '{}',
  ip_hash     bytea,
  created_at  timestamptz not null default now(),
  constraint audit_log_role_chk check (actor_role in ('user', 'moderator', 'admin', 'system')),
  constraint audit_log_action_chk check (action ~ '^[a-z]+(\.[a-z_]+)+$' and char_length(action) <= 64),
  constraint audit_log_metadata_chk check (
    jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 2000),
  constraint audit_log_ip_hash_chk check (ip_hash is null or octet_length(ip_hash) = 32)
);
create index audit_log_actor_idx on private.audit_log (actor_id, created_at desc) where actor_id is not null;
create index audit_log_target_idx on private.audit_log (target_type, target_id);

alter table private.audit_log enable row level security;
revoke all on private.audit_log from public, anon, authenticated;

-- Append-only (docs/04 §8.6): rows are never changed; only an account purge removes a user's rows,
-- and that runs as the table owner.
create or replace function private.audit_log_append_only() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log_append_only' using errcode = '23514',
    detail = 'The audit log is append-only';
end $$;
revoke execute on function private.audit_log_append_only() from public, anon, authenticated;

create trigger audit_log_no_update
  before update on private.audit_log
  for each row execute function private.audit_log_append_only();

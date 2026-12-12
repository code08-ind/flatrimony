-- FR-MOVE-01/02 (v1.1): the move-in log of a stay. Members add photos per room or item (when
-- each was taken, and where if they chose to add it) with a short note; every member living there
-- signs; once all have signed it is locked: read-only, with a SHA-256 over its items (tamper
-- evidence). Photos are in the private bucket `move-in-logs`, re-encoded by the API (no EXIF);
-- each item keeps the SHA-256 of the stored photo.
--
-- docs/04 §6.8, with these changes:
--   * one log per stay;
--   * an item records who added it (`added_by`); sha256 is exactly 32 bytes;
--   * a locked log has its hash and the reverse; its items cannot change (a trigger);
--   * `created_by` survives its member's purge (set null).
-- API-only: RLS on, no client grants.
create table public.move_in_logs (
  id           uuid primary key default gen_random_uuid(),
  stay_id      uuid not null unique references public.stays (id) on delete cascade,
  created_by   uuid references public.profiles (id) on delete set null,
  locked_at    timestamptz,
  content_hash bytea,
  created_at   timestamptz not null default now(),
  constraint move_in_logs_lock_chk check ((locked_at is null) = (content_hash is null)),
  constraint move_in_logs_hash_chk check (content_hash is null or octet_length(content_hash) = 32)
);

create table public.move_in_log_items (
  id          uuid primary key default gen_random_uuid(),
  log_id      uuid not null references public.move_in_logs (id) on delete cascade,
  added_by    uuid references public.profiles (id) on delete set null,
  room_label  text not null,
  note        text,
  storage_key text not null unique,
  sha256      bytea not null,
  taken_at    timestamptz not null,
  location    extensions.geography(Point, 4326),
  created_at  timestamptz not null default now(),
  constraint move_in_log_items_room_chk check (char_length(btrim(room_label)) between 1 and 40),
  constraint move_in_log_items_note_chk check (note is null or char_length(note) <= 300),
  constraint move_in_log_items_sha_chk check (octet_length(sha256) = 32)
);
create index move_in_log_items_log_idx on public.move_in_log_items (log_id, created_at);

create table public.move_in_log_signatures (
  log_id    uuid not null references public.move_in_logs (id) on delete cascade,
  user_id   uuid not null references public.profiles (id) on delete cascade,
  signed_at timestamptz not null default now(),
  primary key (log_id, user_id)
);

-- A locked log is read-only: its items cannot be added, changed or removed (except with the
-- whole stay, when its member accounts are purged).
create function private.move_in_log_items_locked_chk() returns trigger
  language plpgsql
  set search_path = ''
as $$
declare
  log uuid := coalesce(new.log_id, old.log_id);
begin
  if exists (select 1 from public.move_in_logs where id = log and locked_at is not null) then
    raise exception 'the move-in log is locked' using errcode = '23514';
  end if;
  return coalesce(new, old);
end;
$$;
create trigger move_in_log_items_locked before insert or update or delete on public.move_in_log_items
  for each row execute function private.move_in_log_items_locked_chk();

alter table public.move_in_logs enable row level security;
alter table public.move_in_log_items enable row level security;
alter table public.move_in_log_signatures enable row level security;
revoke all on public.move_in_logs, public.move_in_log_items, public.move_in_log_signatures
  from public, anon, authenticated;

comment on table public.move_in_logs is 'FR-MOVE-01/02: a stay''s move-in log, locked with a SHA-256 once every member signed';
comment on table public.move_in_log_items is 'FR-MOVE-01: a photo of a room or item, with when it was taken and an optional place and note';
comment on table public.move_in_log_signatures is 'FR-MOVE-02: who signed the move-in log';

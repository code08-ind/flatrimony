-- 0031 — Data exports (T6.5; FR-PRIV-01; docs/05 §8.15; docs/04 §12, §15.25).
--
-- private.data_exports: a member asks for their data; the worker builds it (a JSON file with what
-- Flatrimony holds about them, and copies of their photos) in the private `data-exports` bucket
-- under <user_id>/<export_id>/, then marks it ready. The member downloads it through short-lived
-- signed links (24 hours); the files are deleted 7 days after they are ready. One export at a time
-- per member. Account deletion (FR-PRIV-02) needs no table: the profile's deleted_at hides the
-- account at once and the worker's `account.purge` job (private.jobs) deletes it 30 days later.

create table private.data_exports (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  status      text not null default 'pending',
  -- What the export holds: [{ "path": "<user_id>/<export_id>/data.json", "kind": "data" | "photo", "bytes": n }]
  files       jsonb not null default '[]',
  created_at  timestamptz not null default now(),
  ready_at    timestamptz,
  expires_at  timestamptz,
  constraint data_exports_status_chk check (status in ('pending', 'ready', 'failed', 'expired')),
  constraint data_exports_ready_chk check ((status in ('ready', 'expired')) = (ready_at is not null)),
  constraint data_exports_expiry_chk check ((ready_at is null) = (expires_at is null)
                                            and (expires_at is null or expires_at > ready_at)),
  constraint data_exports_files_chk check (jsonb_typeof(files) = 'array')
);
-- One export in progress per member.
create unique index data_exports_pending_idx on private.data_exports (user_id) where status = 'pending';
create index data_exports_user_idx on private.data_exports (user_id, created_at desc);
-- The daily clean-up of exports past their 7 days.
create index data_exports_expiry_idx on private.data_exports (expires_at) where status = 'ready';

alter table private.data_exports enable row level security;
revoke all on private.data_exports from public, anon, authenticated;

comment on table private.data_exports is
  'Data exports (T6.5, FR-PRIV-01): built by the worker into the data-exports bucket, ready for 7 days.';

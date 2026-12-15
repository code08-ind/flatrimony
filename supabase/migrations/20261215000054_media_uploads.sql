-- 0054 — Photo processing off the request path (T1.14 `media.process`; docs/04 §11, §15.46).
--
-- Confirming an uploaded photo used to download, decode and re-encode it inside the request. Now
-- the API records the upload here and answers at once (202); its own background runner claims
-- the row (FOR UPDATE SKIP LOCKED, so several API instances never take the same one), processes
-- the image and stores the photo, then marks the row done or failed. The app polls the row's
-- status. The API runs these (not the worker, whose tick is every 5 minutes): a member waits
-- seconds, not minutes, for their photo.
--
-- Expand-only: a new table. Only the API reads or writes it (no client grants).

create table private.media_uploads (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  kind         text not null,
  -- The uploaded original ('<user>/uploads/<uuid>'), still with its metadata: removed as soon as it
  -- is processed or given up, and by the upload sweep if it is ever left behind.
  upload_key   text not null unique,
  -- Where the processed photo goes, and which slot it fills.
  final_key    text not null unique,
  position     smallint not null,
  status       text not null default 'processing',
  -- Why it failed, as the photo checks name it (never the image or its metadata).
  error_code   text,
  attempts     smallint not null default 0,
  run_after    timestamptz not null default now(),
  locked_at    timestamptz,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz,
  constraint media_uploads_kind_chk check (kind in ('profile_photo')),
  constraint media_uploads_status_chk check (status in ('processing', 'done', 'failed')),
  constraint media_uploads_position_chk check (position between 0 and 5),
  constraint media_uploads_upload_key_chk
    check (upload_key ~ ('^' || user_id::text || '/uploads/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
  constraint media_uploads_final_key_chk
    check (final_key ~ ('^' || user_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$')),
  constraint media_uploads_error_chk check (
    (status = 'failed') = (error_code is not null)
    and (error_code is null
         or error_code in ('unsupported_format', 'not_an_image', 'animated', 'too_large',
                           'upload_missing', 'processing_failed'))),
  constraint media_uploads_finished_chk check ((status = 'processing') = (finished_at is null)),
  constraint media_uploads_lock_chk check (locked_at is null or status = 'processing'),
  constraint media_uploads_attempts_chk check (attempts between 0 and 20)
);

-- The runner's claim: ready rows, oldest first.
create index media_uploads_ready_idx on private.media_uploads (run_after)
  where status = 'processing' and locked_at is null;
-- Locks left by an instance that stopped mid-photo.
create index media_uploads_locked_idx on private.media_uploads (locked_at)
  where locked_at is not null;
-- A member's own rows (status polling, account deletion cascade).
create index media_uploads_user_idx on private.media_uploads (user_id, created_at desc);
-- Finished rows are purged after a day.
create index media_uploads_finished_idx on private.media_uploads (finished_at)
  where finished_at is not null;

alter table private.media_uploads enable row level security;
revoke all on private.media_uploads from public, anon, authenticated;

comment on table private.media_uploads is
  'Uploaded photos waiting to be processed by the API''s background runner (docs/04 §15.46). Never exposed to clients.';

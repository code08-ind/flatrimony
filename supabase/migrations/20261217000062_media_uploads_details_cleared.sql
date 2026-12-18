-- 0062 — A finished move-in photo keeps no personal data (docs/04 §15.46).
--
-- 0059 required `details` (room, note, time taken, optional place) on every move-in photo row. The
-- media runner now clears `details` when a job finishes, done or failed, so a row waiting a day
-- for deletion no longer holds what the member typed or where the photo was taken. The check
-- therefore asks for `details` only while the row is still processing.
--
-- Expand-only: the new check allows everything the old one did, and more.

alter table private.media_uploads drop constraint media_uploads_kind_chk;
alter table private.media_uploads add constraint media_uploads_kind_chk check (
  (kind = 'profile_photo' and listing_id is null and match_id is null and move_in_log_id is null)
  or (kind = 'listing_photo' and listing_id is not null and match_id is null and move_in_log_id is null)
  or (kind = 'chat_photo' and match_id is not null and client_id is not null
      and listing_id is null and move_in_log_id is null)
  or (kind = 'move_in_photo' and move_in_log_id is not null
      and (details is not null or status <> 'processing')
      and listing_id is null and match_id is null));

comment on column private.media_uploads.details is
  'A move-in photo''s room, note, time taken and optional place, until the job finishes (then null).';

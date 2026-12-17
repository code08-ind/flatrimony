-- 0059 — Chat and move-in photos processed off the request path too (T1.14 `media.process`;
-- docs/04 §15.46), and the automatic photo check's refusal (FR-BIO-07).
--
-- `private.media_uploads` (0054, 0055) gains two kinds:
--   * chat_photo: a photo sent in a chat. Its keys live in the match's folder of `chat-images`
--     (`<match>/uploads/<sender>/<uuid>` → `<match>/<uuid>.webp`); `client_id` is the message's own
--     id from the app, so the job sends it once however often it runs.
--   * move_in_photo: a move-in log photo. Its keys live in the log's folder of `move-in-photos`
--     (`<log>/uploads/<member>/<uuid>` → `<log>/<uuid>.webp`); `details` holds what the member
--     typed (room, note), when it was taken and, if they chose, where — until the job adds it to
--     the log. Rows go a day after they finish.
-- `result_id` names what the job made (the message or the log item), for the app's next read.
--
-- New error codes: `explicit_content` (the automatic photo check refused it: FR-BIO-07),
-- `not_allowed` (the chat closed, or the member can no longer add to the log, before the photo was
-- ready) and `log_full` (the move-in log already holds its 60 photos).
--
-- Expand-only: nullable columns, indexes, and checks that allow more than before.

alter table private.media_uploads
  add column match_id uuid references public.matches(id) on delete cascade,
  add column move_in_log_id uuid references public.move_in_logs(id) on delete cascade,
  add column client_id uuid,
  add column details jsonb,
  add column result_id uuid;

create index media_uploads_match_idx on private.media_uploads (match_id)
  where match_id is not null;
create index media_uploads_move_in_log_idx on private.media_uploads (move_in_log_id)
  where move_in_log_id is not null;
-- One queued photo per chat message id.
create unique index media_uploads_chat_client_uq on private.media_uploads (match_id, client_id)
  where kind = 'chat_photo';

alter table private.media_uploads drop constraint media_uploads_kind_chk;
alter table private.media_uploads add constraint media_uploads_kind_chk check (
  (kind = 'profile_photo' and listing_id is null and match_id is null and move_in_log_id is null)
  or (kind = 'listing_photo' and listing_id is not null and match_id is null and move_in_log_id is null)
  or (kind = 'chat_photo' and match_id is not null and client_id is not null
      and listing_id is null and move_in_log_id is null)
  or (kind = 'move_in_photo' and move_in_log_id is not null and details is not null
      and listing_id is null and match_id is null));

alter table private.media_uploads drop constraint media_uploads_position_chk;
alter table private.media_uploads add constraint media_uploads_position_chk check (
  position between 0 and (case kind when 'listing_photo' then 11
                                    when 'profile_photo' then 5
                                    else 0 end));

-- Keys live in the member's folder (profile), the listing's (listing), or the match's or the log's
-- with the member's own staging folder (chat, move-in).
alter table private.media_uploads drop constraint media_uploads_upload_key_chk;
alter table private.media_uploads add constraint media_uploads_upload_key_chk check (
  case
    when kind in ('chat_photo', 'move_in_photo') then
      upload_key ~ ('^' || coalesce(match_id, move_in_log_id)::text || '/uploads/' || user_id::text
                    || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    else
      upload_key ~ ('^' || coalesce(listing_id, user_id)::text
                    || '/uploads/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  end);
alter table private.media_uploads drop constraint media_uploads_final_key_chk;
alter table private.media_uploads add constraint media_uploads_final_key_chk check (
  final_key ~ ('^' || coalesce(listing_id, match_id, move_in_log_id, user_id)::text
               || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$'));

alter table private.media_uploads drop constraint media_uploads_error_chk;
alter table private.media_uploads add constraint media_uploads_error_chk check (
  (status = 'failed') = (error_code is not null)
  and (error_code is null
       or error_code in ('unsupported_format', 'not_an_image', 'animated', 'too_large',
                         'upload_missing', 'processing_failed', 'listing_unavailable',
                         'explicit_content', 'not_allowed', 'log_full')));

alter table private.media_uploads add constraint media_uploads_result_chk check (
  result_id is null or status = 'done');

comment on column private.media_uploads.match_id is
  'The chat a chat photo is sent in (kind chat_photo).';
comment on column private.media_uploads.move_in_log_id is
  'The move-in log a move-in photo goes to (kind move_in_photo).';
comment on column private.media_uploads.client_id is
  'A chat photo''s message id from the app: the job sends it once.';
comment on column private.media_uploads.details is
  'A move-in photo''s room, note, time taken and optional place, until the job adds it.';
comment on column private.media_uploads.result_id is
  'What the job made: the chat message or the move-in log item.';

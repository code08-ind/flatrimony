-- 0055 — Listing photos processed off the request path too (T1.14 `media.process`; docs/04 §15.46).
--
-- `private.media_uploads` (0054) gains listing photos: a row names its listing, its keys live in the
-- listing's folder of `listing-photos`, and it fills one of the listing's 12 photo slots. The API's
-- runner adds the processed photo with the same write as before, whose transaction runs the
-- automatic listing checks (T3.8): a photo is never on a listing before it has been checked.
--
-- Expand-only: a nullable column, an index, and checks that allow more than before.

alter table private.media_uploads
  add column listing_id uuid references public.listings(id) on delete cascade;

create index media_uploads_listing_idx on private.media_uploads (listing_id)
  where listing_id is not null;

alter table private.media_uploads drop constraint media_uploads_kind_chk;
alter table private.media_uploads add constraint media_uploads_kind_chk check (
  (kind = 'profile_photo' and listing_id is null)
  or (kind = 'listing_photo' and listing_id is not null));

alter table private.media_uploads drop constraint media_uploads_position_chk;
alter table private.media_uploads add constraint media_uploads_position_chk check (
  position between 0 and (case kind when 'listing_photo' then 11 else 5 end));

-- Keys live in the member's folder (profile photos) or the listing's (listing photos).
alter table private.media_uploads drop constraint media_uploads_upload_key_chk;
alter table private.media_uploads add constraint media_uploads_upload_key_chk check (
  upload_key ~ ('^' || coalesce(listing_id, user_id)::text
                || '/uploads/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'));
alter table private.media_uploads drop constraint media_uploads_final_key_chk;
alter table private.media_uploads add constraint media_uploads_final_key_chk check (
  final_key ~ ('^' || coalesce(listing_id, user_id)::text
               || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$'));

-- `listing_unavailable`: the listing was deleted or can no longer be edited before the photo was ready.
alter table private.media_uploads drop constraint media_uploads_error_chk;
alter table private.media_uploads add constraint media_uploads_error_chk check (
  (status = 'failed') = (error_code is not null)
  and (error_code is null
       or error_code in ('unsupported_format', 'not_an_image', 'animated', 'too_large',
                         'upload_missing', 'processing_failed', 'listing_unavailable')));

comment on column private.media_uploads.listing_id is
  'The listing a listing photo belongs to (kind listing_photo); null for profile photos.';

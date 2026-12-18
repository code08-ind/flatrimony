# Supabase Storage: profile, listing and move-in log photos (T2.10, T3.4, T12.1)

Profile photos live in the private bucket `profile-photos` (docs/04 §7.1), listing photos in the
private bucket `listing-photos` (`<listing_id>/<uuid>.webp`, docs/04 §8.4; walkthrough videos go to
R2, T3.6). Locally the buckets come from `supabase/config.toml`; create them once with:

```bash
pnpm exec supabase seed buckets
```

## Staging and production

Do this once per Supabase project (dashboard → Storage → New bucket, or the SQL below as the project
owner). Never make the bucket public.

| Setting            | Value                      |
| ------------------ | -------------------------- |
| Name / id          | `profile-photos`           |
| Public             | **No**                     |
| File size limit    | 8 MB                       |
| Allowed MIME types | `image/jpeg`, `image/webp` |

And for listing photos: `listing-photos`, not public, 8 MB, `image/jpeg` and `image/webp` (originals are uploaded under `<listing_id>/uploads/`; the API re-encodes them as WebP and deletes the original).

And for move-in log photos (v1.1, FR-MOVE-01): `move-in-logs`, with the same settings: not public, 8 MB, `image/jpeg` and `image/webp`.

- Originals are uploaded under `<log_id>/uploads/<user_id>/`.
- The API re-encodes each one as `<log_id>/<uuid>.webp` with no metadata, and deletes the original.

And for photos sent in chats (FR-CHAT-02): `chat-images`, with the same settings.

- Originals are uploaded under `<match_id>/uploads/<sender_id>/`.
- The API re-encodes each one as `<match_id>/<uuid>.webp` with no metadata, and deletes the original.
- The worker's chat purge (`chats.purge`) deletes a purged chat's photos; it needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` too.

```sql
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-photos', 'profile-photos', false, 8388608, array['image/jpeg', 'image/webp'])
on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('listing-photos', 'listing-photos', false, 8388608, array['image/jpeg', 'image/webp'])
on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('move-in-logs', 'move-in-logs', false, 8388608, array['image/jpeg', 'image/webp'])
on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-images', 'chat-images', false, 8388608, array['image/jpeg', 'image/webp'])
on conflict (id) do nothing;
```

Add **no** storage policies for `anon` or `authenticated`: only the API reaches the bucket, with the
service-role key, and hands out signed upload URLs (2 h, Supabase default) and signed view URLs (1 h).

The API needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (Secret Manager). Without them the
photo routes answer 503.

## Check

1. `GET /storage/v1/bucket` with the service-role key lists `profile-photos`, `listing-photos`, `move-in-logs` and `chat-images`, all with `public: false`.
2. Reading `/storage/v1/object/profile-photos/<any key>` with the anon key fails.
3. Upload a photo through the app and confirm `Me.photos[0].url` opens and the file has no EXIF.

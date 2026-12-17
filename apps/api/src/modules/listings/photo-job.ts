/**
 * Listing photos processed off the request path (T1.14 `media.process`; docs/04 §15.46,
 * docs/05 §8.6). `POST /listings/{id}/media` (kind photo) queues the upload and answers 202; the
 * API's media runner then runs this job: download the original, check and re-encode it (EXIF and
 * the flat's GPS removed), store the WebP and put it on the listing with the same write as before.
 *
 * That write (`putPhoto`) runs the automatic listing checks in its own transaction (T3.8): the
 * duplicate-photo check sees the new photo's hash as it is added, and a live listing with a finding
 * goes to review in that same transaction. So a photo is never on a listing before it is checked;
 * a photo still processing is simply not on the listing yet (it does not count towards the 3
 * photos a listing needs to go live).
 */
import type { FastifyBaseLogger } from 'fastify';
import { ImageError, processPhoto, withImageSlot } from '../../lib/image.js';
import { judgePhoto, type ImageModerator } from '../../lib/image-moderation.js';
import type { MediaJob } from '../../lib/media-runner.js';
import type { PhotoStorage } from '../../lib/photo-storage.js';
import { sha256 } from '../../lib/video-storage.js';
import type { ListingRepository } from './repository.js';

export function listingPhotoJob(deps: {
  repo: Pick<ListingRepository, 'putPhoto'>;
  photos: PhotoStorage;
  log: FastifyBaseLogger;
  /** The automatic photo check (FR-BIO-07); null: none (the vendor is Blocked). */
  moderator?: ImageModerator | null;
}): MediaJob {
  const { repo, photos, log } = deps;
  const remove = (keys: string[]) =>
    photos
      .remove(keys)
      .catch((err: unknown) =>
        log.warn({ err: (err as Error).name }, 'listing photo cleanup failed'),
      );

  return async (row) => {
    if (!row.listingId) return { status: 'failed', code: 'processing_failed' };
    const original = await photos.download(row.uploadKey);
    if (!original) return { status: 'failed', code: 'upload_missing' };
    let processed;
    try {
      processed = await withImageSlot(() => processPhoto(original));
    } catch (err) {
      if (err instanceof ImageError) {
        await remove([row.uploadKey]);
        return { status: 'failed', code: err.reason };
      }
      throw err;
    }
    if ((await judgePhoto(deps.moderator ?? null, processed)).refused) {
      await remove([row.uploadKey]);
      return { status: 'failed', code: 'explicit_content' };
    }
    await photos.upload(row.finalKey, processed.webp, 'image/webp');
    let saved: Awaited<ReturnType<ListingRepository['putPhoto']>>;
    try {
      saved = await repo.putPhoto(row.userId, row.listingId, {
        key: row.finalKey,
        position: row.position,
        sha256: sha256(processed.webp),
        phash: processed.phash,
        width: processed.width,
        height: processed.height,
      });
    } catch (err) {
      await remove([row.finalKey]);
      throw err;
    }
    if (saved.result !== 'ok') {
      // Deleted, or no longer editable (removed by moderators, say) while the photo was processed.
      await remove([row.finalKey, row.uploadKey]);
      return { status: 'failed', code: 'listing_unavailable' };
    }
    await remove([...(saved.replaced ? [saved.replaced.key] : []), row.uploadKey]);
    return { status: 'done' };
  };
}

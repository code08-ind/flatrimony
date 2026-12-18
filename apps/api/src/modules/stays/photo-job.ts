/**
 * Move-in log photos processed off the request path (T1.14 `media.process`; docs/04 §15.46,
 * docs/05 §8.17). `POST /move-in-logs/{id}/items` with `Prefer: respond-async` queues the upload
 * with what the member typed and answers 202; the API's media runner then runs this job: download
 * the original, check and re-encode it (EXIF/GPS removed), pass the automatic photo check, store
 * the WebP with its SHA-256 and add the item (which clears the signatures, as before). The app
 * polls `GET /move-in-logs/{id}/photo-uploads/{uploadId}`; `resultId` is the item.
 *
 * The log is checked again when the photo is ready: locked, the stay no longer active, or the
 * member gone ends the upload as `not_allowed`; a full log as `log_full`.
 */
import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { ImageError, processPhoto, withImageSlot } from '../../lib/image.js';
import { judgePhoto, type ImageModerator } from '../../lib/image-moderation.js';
import type { MediaJob } from '../../lib/media-runner.js';
import type { PhotoStorage } from '../../lib/photo-storage.js';
import type { MoveInRepository } from './move-in-repository.js';

/** What the member typed, kept with the queued upload (validated when it was queued). */
export const MoveInPhotoDetails = z
  .object({
    roomLabel: z.string().min(1),
    note: z.string().nullable(),
    takenAt: z.string(),
    location: z.object({ lat: z.number(), lng: z.number() }).nullable(),
  })
  .strict();
export type MoveInPhotoDetails = z.infer<typeof MoveInPhotoDetails>;

export function moveInPhotoJob(deps: {
  repo: Pick<MoveInRepository, 'writable' | 'addItem'>;
  store: PhotoStorage;
  log: FastifyBaseLogger;
  moderator?: ImageModerator | null;
}): MediaJob {
  const { repo, store, log } = deps;
  const remove = (keys: string[]) =>
    store
      .remove(keys)
      .catch((err: unknown) =>
        log.warn({ err: (err as Error).name }, 'move-in photo cleanup failed'),
      );

  return async (row) => {
    const details = MoveInPhotoDetails.safeParse(row.details);
    if (!row.moveInLogId || !details.success)
      return { status: 'failed', code: 'processing_failed' };
    const logId = row.moveInLogId;
    if ((await repo.writable(logId, row.userId)).status !== 'ok') {
      await remove([row.uploadKey]);
      return { status: 'failed', code: 'not_allowed' };
    }
    const original = await store.download(row.uploadKey);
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
    await store.upload(row.finalKey, processed.webp, 'image/webp');
    const d = details.data;
    let out;
    try {
      out = await repo.addItem(logId, row.userId, {
        storageKey: row.finalKey,
        sha256: createHash('sha256').update(processed.webp).digest(),
        roomLabel: d.roomLabel,
        note: d.note,
        takenAt: new Date(d.takenAt),
        location: d.location,
      });
    } catch (err) {
      // An earlier try already added this very photo (its key is unique) but did not get to
      // report: it is done, and the stored photo stays (it is the item's).
      if ((err as { code?: string }).code === '23505') {
        await remove([row.uploadKey]);
        return { status: 'done' };
      }
      await remove([row.finalKey]);
      throw err;
    }
    if (out.status !== 'ok') {
      await remove([row.finalKey, row.uploadKey]);
      return { status: 'failed', code: out.status === 'full' ? 'log_full' : 'not_allowed' };
    }
    await remove([row.uploadKey]);
    const item = out.log.items.find((i) => i.storageKey === row.finalKey);
    return { status: 'done', ...(item ? { resultId: item.id } : {}) };
  };
}

/**
 * Photos processed off the request path (T1.14 `media.process`; docs/04 §15.46, docs/05 §8.3,
 * §8.6): the queue for profile and listing photos, and the profile photo job (the listing photo
 * job is in modules/listings/photo-job.ts).
 *
 * `POST /me/photos` queues the upload here and answers 202; the API's media runner
 * (lib/media-runner.ts) then runs `profilePhotoJob`: download the original, check and re-encode it
 * (EXIF/GPS removed), store the WebP, add it to the profile at its position and remove the
 * original. The app polls `GET /me/photo-uploads/{id}`.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from '../../lib/db.js';
import { ImageError, processPhoto, withImageSlot } from '../../lib/image.js';
import type { MediaErrorCode, MediaJob, MediaKind, MediaRunner } from '../../lib/media-runner.js';
import type { PhotoStorage } from '../../lib/photo-storage.js';
import type { MeRepository } from './repository.js';

export interface MediaUploadStatus {
  id: string;
  status: 'processing' | 'done' | 'failed';
  position: number;
  errorCode: MediaErrorCode | null;
}

export interface MediaUploadsRepository {
  /**
   * Queues an upload for processing; its processed photo goes to `finalKey`. With `listingId` it is
   * a photo of that listing (the caller's), otherwise a profile photo.
   */
  queue(
    userId: string,
    upload: { uploadKey: string; finalKey: string; position: number; listingId?: string },
  ): Promise<string>;
  /**
   * The member's own upload, or null (someone else's, purged, or never existed). With `listingId`
   * only that listing's photos; without it only profile photos.
   */
  status(userId: string, id: string, listingId?: string): Promise<MediaUploadStatus | null>;
}

export function pgMediaUploads(db: Database): MediaUploadsRepository {
  return {
    async queue(userId, upload) {
      const row = await sql<{ id: string }>`
        insert into private.media_uploads (user_id, listing_id, kind, upload_key, final_key, position)
        values (${userId}, ${upload.listingId ?? null},
                ${upload.listingId ? 'listing_photo' : 'profile_photo'},
                ${upload.uploadKey}, ${upload.finalKey}, ${upload.position})
        on conflict (upload_key) do update set upload_key = excluded.upload_key
        returning id`.execute(db);
      return row.rows[0]!.id;
    },
    async status(userId, id, listingId) {
      const { rows } = await sql<{
        id: string;
        status: MediaUploadStatus['status'];
        position: number;
        error_code: MediaErrorCode | null;
      }>`select id, status, position, error_code from private.media_uploads
          where id = ${id} and user_id = ${userId}
            and listing_id is not distinct from ${listingId ?? null}::uuid`.execute(db);
      const r = rows[0];
      return r
        ? { id: r.id, status: r.status, position: r.position, errorCode: r.error_code }
        : null;
    },
  };
}

/** A fresh key for the processed photo: '<user>/<uuid>.webp'. */
export const finalPhotoKey = (userId: string) => `${userId}/${randomUUID()}.webp`;

/**
 * The job: what the confirm request used to do inline. The original (with its metadata) is removed
 * once the photo is stored, or when the image itself is refused; a passing failure (storage down)
 * keeps it so the next try can read it, and the runner gives up after 3 tries.
 */
export function profilePhotoJob(deps: {
  repo: Pick<MeRepository, 'addPhoto' | 'listPhotos'>;
  photos: PhotoStorage;
  log: FastifyBaseLogger;
}): MediaJob {
  const { repo, photos, log } = deps;
  const removeOriginal = (key: string) =>
    photos
      .remove([key])
      .catch((err: unknown) => log.warn({ err: (err as Error).name }, 'photo cleanup failed'));

  return async (row) => {
    const original = await photos.download(row.uploadKey);
    if (!original) return { status: 'failed', code: 'upload_missing' };
    let processed;
    try {
      processed = await withImageSlot(() => processPhoto(original));
    } catch (err) {
      if (err instanceof ImageError) {
        await removeOriginal(row.uploadKey);
        return { status: 'failed', code: err.reason };
      }
      throw err;
    }
    await photos.upload(row.finalKey, processed.webp, 'image/webp');
    // Photos fill 0..n-1: a photo removed meanwhile moves this one down to the next free slot.
    const count = (await repo.listPhotos(row.userId)).length;
    let saved: Awaited<ReturnType<MeRepository['addPhoto']>>;
    try {
      saved = await repo.addPhoto(
        row.userId,
        {
          storagePath: row.finalKey,
          position: Math.min(row.position, count),
          width: processed.width,
          height: processed.height,
          phash: processed.phash,
        },
        undefined,
      );
    } catch (err) {
      await photos.remove([row.finalKey]).catch(() => {});
      throw err;
    }
    if (!saved) {
      // The account is gone (its row will go with it).
      await photos.remove([row.finalKey]).catch(() => {});
      await removeOriginal(row.uploadKey);
      return { status: 'failed', code: 'processing_failed' };
    }
    if (saved.replacedPath) await removeOriginal(saved.replacedPath);
    await removeOriginal(row.uploadKey);
    return { status: 'done' };
  };
}

/**
 * In memory, for unit tests: the queue and a runner whose `drain()` runs everything queued (no
 * timers). The Postgres runner (lib/media-runner.ts) is tested on a real database.
 */
export function memoryMedia() {
  const rows = new Map<
    string,
    MediaUploadStatus & {
      userId: string;
      listingId: string | null;
      uploadKey: string;
      finalKey: string;
    }
  >();
  let jobs: Partial<Record<MediaKind, MediaJob>> | null = null;
  const repo: MediaUploadsRepository = {
    async queue(userId, upload) {
      const existing = [...rows.values()].find((r) => r.uploadKey === upload.uploadKey);
      if (existing) return existing.id;
      const id = randomUUID();
      const { listingId, ...rest } = upload;
      rows.set(id, {
        id,
        userId,
        listingId: listingId ?? null,
        status: 'processing',
        errorCode: null,
        ...rest,
      });
      return id;
    },
    async status(userId, id, listingId) {
      const r = rows.get(id);
      return r && r.userId === userId && r.listingId === (listingId ?? null)
        ? { id: r.id, status: r.status, position: r.position, errorCode: r.errorCode }
        : null;
    },
  };
  async function drain() {
    for (const r of rows.values()) {
      const kind: MediaKind = r.listingId ? 'listing_photo' : 'profile_photo';
      const job = jobs?.[kind];
      if (r.status !== 'processing' || !job) continue;
      const outcome = await job({ ...r, kind, attempts: 1 });
      r.status = outcome.status;
      r.errorCode = outcome.status === 'failed' ? outcome.code : null;
    }
  }
  const runner = (deps: { jobs: Partial<Record<MediaKind, MediaJob>> }): MediaRunner => {
    jobs = deps.jobs;
    return {
      kick() {},
      runOnce: async () => (await drain(), 0),
      housekeeping: async () => {},
      start() {},
      stop: async () => {},
    };
  };
  return { repo, runner, drain, rows };
}

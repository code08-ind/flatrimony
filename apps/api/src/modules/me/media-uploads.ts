/**
 * Photos processed off the request path (T1.14 `media.process`; docs/04 §15.46, docs/05 §8.3,
 * §8.6, §8.9, §8.17): the queue for profile, listing, chat and move-in photos, and the profile photo
 * job (the others are in modules/listings/photo-job.ts, modules/chat/photo-job.ts and
 * modules/stays/photo-job.ts).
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
import { judgePhoto, type ImageModerator } from '../../lib/image-moderation.js';
import type { MediaErrorCode, MediaJob, MediaKind, MediaRunner } from '../../lib/media-runner.js';
import type { PhotoStorage } from '../../lib/photo-storage.js';
import type { MeRepository } from './repository.js';

export interface MediaUploadStatus {
  id: string;
  status: 'processing' | 'done' | 'failed';
  position: number;
  errorCode: MediaErrorCode | null;
  /** What the job made (the chat message, the move-in log item) once done. */
  resultId: string | null;
}

/** A chat photo (`matchId`, `clientId`) or a move-in photo (`moveInLogId`, `details`). */
export type ScopedUpload =
  { matchId: string; clientId: string } | { moveInLogId: string; details: Record<string, unknown> };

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
  /**
   * Queues a chat or move-in photo (position 0). A chat photo is queued once per message id; the
   * same member's same upload answers the same id. Throws `UploadConflict` when the key or message
   * id already belongs to another member's upload (or another message).
   */
  queueScoped(
    userId: string,
    upload: { uploadKey: string; finalKey: string } & ScopedUpload,
  ): Promise<string>;
  /** The member's own chat or move-in upload in that chat or log, or null. */
  scopedStatus(
    userId: string,
    id: string,
    scope: { matchId: string } | { moveInLogId: string },
  ): Promise<MediaUploadStatus | null>;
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
      const { rows } = await sql<StatusRow>`
        select id, status, position, error_code, result_id from private.media_uploads
         where id = ${id} and user_id = ${userId}
           and kind in ('profile_photo', 'listing_photo')
           and listing_id is not distinct from ${listingId ?? null}::uuid`.execute(db);
      return rows[0] ? fromStatusRow(rows[0]) : null;
    },
    async queueScoped(userId, upload) {
      const chat = 'matchId' in upload;
      const row = await sql<{ id: string }>`
        insert into private.media_uploads
          (user_id, match_id, client_id, move_in_log_id, details, kind, upload_key, final_key, position)
        values (${userId}, ${chat ? upload.matchId : null}, ${chat ? upload.clientId : null},
                ${chat ? null : upload.moveInLogId},
                ${chat ? null : JSON.stringify(upload.details)}::jsonb,
                ${chat ? 'chat_photo' : 'move_in_photo'}, ${upload.uploadKey}, ${upload.finalKey}, 0)
        on conflict do nothing
        returning id`.execute(db);
      if (row.rows[0]) return row.rows[0].id;
      // Already queued: the same message id (chat) or the same upload. Whose it is decides: the
      // same member's same upload answers the same id; anything else is a clash, not a retry.
      const found = await sql<{
        id: string;
        user_id: string;
        client_id: string | null;
        match_id: string | null;
        move_in_log_id: string | null;
      }>`
        select id, user_id, client_id, match_id, move_in_log_id from private.media_uploads
         where upload_key = ${upload.uploadKey}
            or (${chat} and kind = 'chat_photo' and match_id = ${chat ? upload.matchId : null}::uuid
                and client_id = ${chat ? upload.clientId : null}::uuid)
         limit 1`.execute(db);
      const hit = found.rows[0];
      if (
        !hit ||
        !sameId(hit.user_id, userId) ||
        (chat
          ? !sameId(hit.match_id, upload.matchId) || !sameId(hit.client_id, upload.clientId)
          : !sameId(hit.move_in_log_id, upload.moveInLogId))
      )
        throw new UploadConflict();
      return hit.id;
    },
    async scopedStatus(userId, id, scope) {
      const { rows } = await sql<StatusRow>`
        select id, status, position, error_code, result_id from private.media_uploads
         where id = ${id} and user_id = ${userId}
           and ${
             'matchId' in scope
               ? sql`kind = 'chat_photo' and match_id = ${scope.matchId}`
               : sql`kind = 'move_in_photo' and move_in_log_id = ${scope.moveInLogId}`
           }`.execute(db);
      return rows[0] ? fromStatusRow(rows[0]) : null;
    },
  };
}

interface StatusRow {
  id: string;
  status: MediaUploadStatus['status'];
  position: number;
  error_code: MediaErrorCode | null;
  result_id: string | null;
}
const fromStatusRow = (r: StatusRow): MediaUploadStatus => ({
  id: r.id,
  status: r.status,
  position: r.position,
  errorCode: r.error_code,
  resultId: r.result_id,
});

/**
 * UUIDs compared as Postgres does: "ABC…" and "abc…" are the same id (a client may send either).
 * Two missing ids match; one missing and one present never do.
 */
const sameId = (a: string | null | undefined, b: string | null | undefined) =>
  a == null || b == null ? a == null && b == null : a.toLowerCase() === b.toLowerCase();

/**
 * A queued upload's key or (chat) message id already belongs to someone else's upload, or to
 * another message: a clash the caller must refuse, never answer with that upload.
 */
export class UploadConflict extends Error {
  constructor() {
    super('upload key or client id already used');
    this.name = 'UploadConflict';
  }
}

/** A chat or move-in upload as the API answers it (`QueuedPhotoStatus`). */
export const queuedStatus = (u: MediaUploadStatus) => ({
  id: u.id,
  status: u.status,
  error: u.errorCode === 'listing_unavailable' ? ('processing_failed' as const) : u.errorCode,
  resultId: u.resultId,
});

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
  /** The automatic photo check (FR-BIO-07); null: none (the vendor is Blocked). */
  moderator?: ImageModerator | null;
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
    const judged = await judgePhoto(deps.moderator ?? null, processed);
    if (judged.refused) {
      await removeOriginal(row.uploadKey);
      return { status: 'failed', code: 'explicit_content' };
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
          hasFace: judged.hasFace,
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
      kind: MediaKind;
      listingId: string | null;
      matchId: string | null;
      moveInLogId: string | null;
      clientId: string | null;
      details: unknown;
      uploadKey: string;
      finalKey: string;
    }
  >();
  let jobs: Partial<Record<MediaKind, MediaJob>> | null = null;
  const status = (r: MediaUploadStatus) => ({
    id: r.id,
    status: r.status,
    position: r.position,
    errorCode: r.errorCode,
    resultId: r.resultId,
  });
  const repo: MediaUploadsRepository = {
    async queue(userId, upload) {
      const existing = [...rows.values()].find((r) => r.uploadKey === upload.uploadKey);
      if (existing) return existing.id;
      const id = randomUUID();
      const { listingId, ...rest } = upload;
      rows.set(id, {
        id,
        userId,
        kind: listingId ? 'listing_photo' : 'profile_photo',
        listingId: listingId ?? null,
        matchId: null,
        moveInLogId: null,
        clientId: null,
        details: null,
        status: 'processing',
        errorCode: null,
        resultId: null,
        ...rest,
      });
      return id;
    },
    async status(userId, id, listingId) {
      const r = rows.get(id);
      return r &&
        r.userId === userId &&
        (r.kind === 'profile_photo' || r.kind === 'listing_photo') &&
        r.listingId === (listingId ?? null)
        ? status(r)
        : null;
    },
    async queueScoped(userId, upload) {
      const chat = 'matchId' in upload;
      const existing = [...rows.values()].find(
        (r) =>
          r.uploadKey === upload.uploadKey ||
          (chat &&
            r.kind === 'chat_photo' &&
            sameId(r.matchId, upload.matchId) &&
            sameId(r.clientId, upload.clientId)),
      );
      if (existing) {
        if (
          !sameId(existing.userId, userId) ||
          (chat
            ? !sameId(existing.matchId, upload.matchId) ||
              !sameId(existing.clientId, upload.clientId)
            : !sameId(existing.moveInLogId, upload.moveInLogId))
        )
          throw new UploadConflict();
        return existing.id;
      }
      const id = randomUUID();
      rows.set(id, {
        id,
        userId,
        kind: chat ? 'chat_photo' : 'move_in_photo',
        listingId: null,
        matchId: chat ? upload.matchId : null,
        clientId: chat ? upload.clientId : null,
        moveInLogId: chat ? null : upload.moveInLogId,
        details: chat ? null : upload.details,
        uploadKey: upload.uploadKey,
        finalKey: upload.finalKey,
        position: 0,
        status: 'processing',
        errorCode: null,
        resultId: null,
      });
      return id;
    },
    async scopedStatus(userId, id, scope) {
      const r = rows.get(id);
      if (!r || r.userId !== userId) return null;
      const inScope =
        'matchId' in scope
          ? r.kind === 'chat_photo' && r.matchId === scope.matchId
          : r.kind === 'move_in_photo' && r.moveInLogId === scope.moveInLogId;
      return inScope ? status(r) : null;
    },
  };
  async function drain() {
    for (const r of rows.values()) {
      const job = jobs?.[r.kind];
      if (r.status !== 'processing' || !job) continue;
      const outcome = await job({ ...r, attempts: 1 });
      r.status = outcome.status;
      r.errorCode = outcome.status === 'failed' ? outcome.code : null;
      r.resultId = outcome.status === 'done' ? (outcome.resultId ?? null) : null;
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

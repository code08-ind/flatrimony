/**
 * Move-in log (v1.1; FR-MOVE-01, 02; docs/05 §8.17):
 *   GET    /v1/stays/{stayId}/move-in-log                 the stay's log, or null (any member)
 *   POST   /v1/stays/{stayId}/move-in-log                 start it (201; 200 if it exists)
 *   POST   /v1/move-in-logs/{logId}/items/upload-url      a signed upload URL for one photo
 *   POST   /v1/move-in-logs/{logId}/items                 confirm it: re-encoded, hashed, added
 *   DELETE /v1/move-in-logs/{logId}/items/{itemId}        remove one's own photo (before locking)
 *   POST   /v1/move-in-logs/{logId}/sign                  sign; all signed → locked with a hash
 *
 * Photos are re-encoded without metadata (no EXIF or GPS); the place is stored only when the member
 * adds it. Logs carry ids and outcomes only.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  AddMoveInItemRequest,
  CurrentMoveInLog,
  LIMITS,
  MOVE_IN_LIMITS,
  MoveInLog,
  PhotoUploadUrlRequest,
  PhotoUploadUrlResponse,
  RATE_LIMITS,
} from '@flatrimony/shared';
import { ImageError, processPhoto, withImageSlot } from '../../lib/image.js';
import { UPLOAD_URL_TTL_SECONDS, type PhotoStorage } from '../../lib/photo-storage.js';
import { ApiError } from '../../plugins/errors.js';
import type { MoveInLogRow, MoveInRepository, MoveInStop } from './move-in-repository.js';

export interface MoveInRoutesOptions {
  repo: MoveInRepository;
  photos?: PhotoStorage;
  now?: () => number;
}

const StayParams = z.object({ stayId: z.uuid() }).strict();
const LogParams = z.object({ logId: z.uuid() }).strict();
const ItemParams = z.object({ logId: z.uuid(), itemId: z.uuid() }).strict();
const writeLimit = { rateLimit: { bucket: 'move_in', limit: 60, windowMs: 60 * 60_000 } };

function stop(o: MoveInStop): never {
  if (o.status === 'not_found')
    throw new ApiError('not_found', { title: 'This move-in log is not available' });
  if (o.status === 'not_active')
    throw new ApiError('move_in.not_active', {
      title: 'The stay is not active',
      detail: 'A move-in log is kept while you live there, after everyone confirmed the stay.',
    });
  throw new ApiError('move_in.locked', {
    title: 'The move-in log is signed and locked',
    detail: 'Everyone signed it; it can no longer change.',
  });
}

const invalid = (path: string, code: string, message: string) =>
  new ApiError('validation.failed', {
    title: 'Validation failed',
    errors: [{ path, code, message }],
  });

export const moveInRoutes: FastifyPluginAsyncZod<MoveInRoutesOptions> = async (app, opts) => {
  const { repo } = opts;
  const now = opts.now ?? Date.now;
  function storage(): PhotoStorage {
    if (!opts.photos)
      throw new ApiError('upstream.unavailable', { title: 'Photo storage is not configured' });
    return opts.photos;
  }

  async function shown(log: MoveInLogRow): Promise<MoveInLog> {
    let urls = new Map<string, string>();
    try {
      if (opts.photos) urls = await opts.photos.signedUrls(log.items.map((i) => i.storageKey));
    } catch {
      // The log still shows; photos without a link read as unavailable.
    }
    return {
      id: log.id,
      stayId: log.stayId,
      lockedAt: log.lockedAt?.toISOString() ?? null,
      contentHash: log.contentHash,
      items: log.items.map((i) => ({
        id: i.id,
        roomLabel: i.roomLabel,
        note: i.note,
        url: urls.get(i.storageKey) ?? null,
        sha256: i.sha256,
        takenAt: i.takenAt.toISOString(),
        location: i.location,
        addedBy: i.addedBy,
        createdAt: i.createdAt.toISOString(),
      })),
      signatures: log.signatures.map((s) => ({ ...s, signedAt: s.signedAt.toISOString() })),
      waitingFor: log.waitingFor,
    };
  }

  app.get(
    '/stays/:stayId/move-in-log',
    {
      onRequest: app.requireUser,
      schema: { params: StayParams, response: { 200: CurrentMoveInLog } },
    },
    async (req) => {
      const log = await repo.forStay(req.params.stayId, req.user!.id);
      if (log === 'not_found') stop({ status: 'not_found' });
      return { data: log ? await shown(log) : null };
    },
  );

  app.post(
    '/stays/:stayId/move-in-log',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: StayParams, response: { 200: MoveInLog, 201: MoveInLog } },
    },
    async (req, reply) => {
      const out = await repo.start(req.params.stayId, req.user!.id);
      if (out.status !== 'ok') stop(out);
      if (out.created) {
        req.log.info({ stayId: req.params.stayId, logId: out.log.id }, 'move-in log started');
        reply.code(201);
      }
      return shown(out.log);
    },
  );

  app.post(
    '/move-in-logs/:logId/items/upload-url',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'move_in_upload_urls', ...RATE_LIMITS.uploadUrls } },
      schema: {
        params: LogParams,
        body: PhotoUploadUrlRequest,
        response: { 200: PhotoUploadUrlResponse },
      },
    },
    async (req) => {
      const w = await repo.writable(req.params.logId, req.user!.id);
      if (w.status !== 'ok') stop(w);
      const storageKey = `${req.params.logId}/uploads/${req.user!.id}/${randomUUID()}`;
      return {
        uploadUrl: await storage().createUploadUrl(storageKey),
        storageKey,
        expiresAt: new Date(now() + UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
      };
    },
  );

  app.post(
    '/move-in-logs/:logId/items',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'move_in_confirms', ...RATE_LIMITS.uploadUrls } },
      schema: { params: LogParams, body: AddMoveInItemRequest, response: { 201: MoveInLog } },
    },
    async (req, reply) => {
      const { logId } = req.params;
      const userId = req.user!.id;
      const { storageKey, roomLabel, note, takenAt, location } = req.body;
      // Cheap checks first.
      if (!storageKey.startsWith(`${logId}/uploads/${userId}/`) || storageKey.includes('..'))
        throw invalid('body.storageKey', 'invalid_key', 'Use the key from upload-url');
      const taken = new Date(takenAt);
      if (
        taken.getTime() > now() + 5 * 60_000 ||
        taken.getTime() < now() - MOVE_IN_LIMITS.takenWithinDays * 86_400_000
      )
        throw invalid('body.takenAt', 'out_of_range', 'Use a photo taken in the last 30 days');
      const b = LIMITS.ncrBounds;
      if (
        location &&
        (location.lat < b.minLat ||
          location.lat > b.maxLat ||
          location.lng < b.minLng ||
          location.lng > b.maxLng)
      )
        throw invalid('body.location', 'outside_ncr', 'The place must be in Delhi NCR');
      const w = await repo.writable(logId, userId);
      if (w.status !== 'ok') stop(w);

      const store = storage();
      const original = await store.download(storageKey);
      if (!original) throw invalid('body.storageKey', 'upload_missing', 'Upload the file first');
      // The original (with its EXIF/GPS) goes at once, whatever happens next.
      await store
        .remove([storageKey])
        .catch((err: unknown) => req.log.warn({ err: (err as Error).name }, 'cleanup failed'));
      let webp: Buffer;
      try {
        webp = (await withImageSlot(() => processPhoto(original))).webp;
      } catch (err) {
        if (err instanceof ImageError)
          throw invalid('body.storageKey', err.reason, 'Use a JPEG or WebP photo');
        throw err;
      }
      const finalKey = `${logId}/${randomUUID()}.webp`;
      await store.upload(finalKey, webp, 'image/webp');
      const out = await repo
        .addItem(logId, userId, {
          storageKey: finalKey,
          sha256: createHash('sha256').update(webp).digest(),
          roomLabel,
          note: note ?? null,
          takenAt: taken,
          location: location ?? null,
        })
        .catch(async (err: unknown) => {
          await store.remove([finalKey]).catch(() => {});
          throw err;
        });
      if (out.status !== 'ok') {
        await store.remove([finalKey]).catch(() => {});
        if (out.status === 'full')
          throw new ApiError('limit_exceeded', {
            title: `A move-in log holds up to ${MOVE_IN_LIMITS.maxItems} photos`,
          });
        stop(out);
      }
      req.log.info({ logId, items: out.log.items.length }, 'move-in photo added');
      reply.code(201);
      return shown(out.log);
    },
  );

  app.delete(
    '/move-in-logs/:logId/items/:itemId',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: ItemParams, response: { 200: MoveInLog } },
    },
    async (req) => {
      const out = await repo.removeItem(req.params.logId, req.params.itemId, req.user!.id);
      if (out.status !== 'ok') stop(out);
      await opts.photos
        ?.remove([out.storageKey])
        .catch((err: unknown) => req.log.warn({ err: (err as Error).name }, 'cleanup failed'));
      return shown(out.log);
    },
  );

  app.post(
    '/move-in-logs/:logId/sign',
    {
      onRequest: app.requireUser,
      config: writeLimit,
      schema: { params: LogParams, response: { 200: MoveInLog } },
    },
    async (req) => {
      const out = await repo.sign(req.params.logId, req.user!.id);
      if (out.status === 'empty')
        throw new ApiError('move_in.empty', { title: 'Add at least one photo before signing' });
      if (out.status !== 'ok') stop(out);
      req.log.info({ logId: req.params.logId, locked: out.lockedNow }, 'move-in log signed');
      return shown(out.log);
    },
  );
};

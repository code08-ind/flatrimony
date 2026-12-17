/**
 * Chat photos processed off the request path (T1.14 `media.process`; docs/04 §15.46, docs/05
 * §8.9). `POST /matches/{id}/messages` with an image and `Prefer: respond-async` queues the upload
 * and answers 202; the API's media runner then runs this job: download the original, remove it
 * (it carries EXIF/GPS), check and re-encode it, pass the automatic photo check, store the WebP
 * and send the image message with the app's own message id (so a retry never sends it twice).
 * The app polls `GET /matches/{id}/photo-uploads/{uploadId}`; `resultId` is the message.
 *
 * The chat is checked again when the photo is ready: closed, blocked, a suspended sender or a
 * member no longer verified ends the upload as `not_allowed` (nothing is sent).
 */
import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { ImageError, processPhoto, withImageSlot } from '../../lib/image.js';
import { judgePhoto, type ImageModerator } from '../../lib/image-moderation.js';
import type { MediaJob } from '../../lib/media-runner.js';
import type { PhotoStorage } from '../../lib/photo-storage.js';
import type { ChatRepository } from './repository.js';

export function chatPhotoJob(deps: {
  repo: Pick<ChatRepository, 'match' | 'send' | 'messageByClientId'>;
  store: PhotoStorage;
  log: FastifyBaseLogger;
  moderator?: ImageModerator | null;
}): MediaJob {
  const { repo, store, log } = deps;
  const remove = (keys: string[]) =>
    store
      .remove(keys)
      .catch((err: unknown) => log.warn({ err: (err as Error).name }, 'chat photo cleanup failed'));

  return async (row) => {
    if (!row.matchId || !row.clientId) return { status: 'failed', code: 'processing_failed' };
    // A retry after the message went out: it is the result.
    const sent = await repo.messageByClientId(row.matchId, row.clientId);
    if (sent)
      return sent.senderId === row.userId && sent.kind === 'image'
        ? { status: 'done', resultId: sent.id }
        : { status: 'failed', code: 'not_allowed' };
    const match = await repo.match(row.matchId, row.userId);
    if (
      !match ||
      match.blocked ||
      match.status === 'closed' ||
      match.callerSuspended ||
      !match.callerVerified ||
      !match.other.verified
    ) {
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
    const key = row.finalKey || `${row.matchId}/${randomUUID()}.webp`;
    await store.upload(key, processed.webp, 'image/webp');
    let outcome;
    try {
      outcome = await repo.send({
        matchId: row.matchId,
        senderId: row.userId,
        recipientId: match.other.id,
        clientId: row.clientId,
        kind: 'image',
        image: { key, width: processed.width, height: processed.height },
      });
    } catch (err) {
      await remove([key]);
      throw err;
    }
    if (outcome.status !== 'ok') {
      await remove([key, row.uploadKey]);
      return { status: 'failed', code: 'not_allowed' };
    }
    if (!outcome.created) await remove([key]);
    await remove([row.uploadKey]);
    return { status: 'done', resultId: outcome.message.id };
  };
}

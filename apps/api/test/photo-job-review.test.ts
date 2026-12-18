/**
 * Review fixes to the background photo jobs (T1.14; docs/04 §15.46) without a database: a move-in
 * photo already added by an earlier try is done (unique violation), and the in-memory queue refuses
 * a key or message id that belongs to another member's upload or another message.
 */
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { FastifyBaseLogger } from 'fastify';
import { describe, expect, it } from 'vitest';
import { memoryPhotoStorage } from '../src/lib/photo-storage.js';
import { memoryMedia, UploadConflict } from '../src/modules/me/media-uploads.js';
import { moveInPhotoJob } from '../src/modules/stays/photo-job.js';

const log = { info() {}, warn() {}, error() {} } as unknown as FastifyBaseLogger;

describe('move-in photo job: a unique violation', () => {
  it('is an item already added: done, the stored photo stays, the original goes', async () => {
    const store = memoryPhotoStorage();
    const logId = randomUUID();
    const userId = randomUUID();
    const uploadKey = `${logId}/uploads/${userId}/${randomUUID()}`;
    const finalKey = `${logId}/${randomUUID()}.webp`;
    await store.upload(
      uploadKey,
      await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3a6' } })
        .jpeg()
        .toBuffer(),
      'image/jpeg',
    );
    const job = moveInPhotoJob({
      repo: {
        writable: async () => ({ status: 'ok' }) as never,
        addItem: async () => {
          throw Object.assign(new Error('duplicate key'), { code: '23505' });
        },
      },
      store,
      log,
    });
    const outcome = await job({
      id: randomUUID(),
      userId,
      listingId: null,
      matchId: null,
      moveInLogId: logId,
      clientId: null,
      details: {
        roomLabel: 'Kitchen',
        note: null,
        takenAt: new Date().toISOString(),
        location: null,
      },
      kind: 'move_in_photo',
      uploadKey,
      finalKey,
      position: 0,
      attempts: 1,
    });
    expect(outcome).toEqual({ status: 'done' });
    expect(store.objects.has(uploadKey)).toBe(false);
    expect(store.objects.has(finalKey)).toBe(true);
  });
});

describe('in-memory queue: conflicts', () => {
  const chat = (matchId: string, clientId: string, uploadKey: string) => ({
    uploadKey,
    finalKey: `${matchId}/${randomUUID()}.webp`,
    matchId,
    clientId,
  });

  it('refuses another member reusing a message id or key, and another message on a key', async () => {
    const { repo } = memoryMedia();
    const matchId = randomUUID();
    const [a, b] = [randomUUID(), randomUUID()];
    const clientId = randomUUID();
    const key = `${matchId}/uploads/${a}/${randomUUID()}`;
    const id = await repo.queueScoped(a, chat(matchId, clientId, key));
    // The same member's retry (same key, or a new key for the same message): the same upload.
    expect(await repo.queueScoped(a, chat(matchId, clientId, key))).toBe(id);
    expect(
      await repo.queueScoped(a, chat(matchId, clientId, `${matchId}/uploads/${a}/${randomUUID()}`)),
    ).toBe(id);
    // A client sending the message id in capitals is still retrying the same message.
    expect(await repo.queueScoped(a, chat(matchId, clientId.toUpperCase(), key))).toBe(id);
    // Another member with that message id or that key.
    await expect(
      repo.queueScoped(b, chat(matchId, clientId, `${matchId}/uploads/${b}/${randomUUID()}`)),
    ).rejects.toBeInstanceOf(UploadConflict);
    await expect(repo.queueScoped(b, chat(matchId, randomUUID(), key))).rejects.toBeInstanceOf(
      UploadConflict,
    );
    // The same key for another message.
    await expect(repo.queueScoped(a, chat(matchId, randomUUID(), key))).rejects.toBeInstanceOf(
      UploadConflict,
    );
  });

  it('move-in: the same key of another member or another log is a conflict', async () => {
    const { repo } = memoryMedia();
    const logId = randomUUID();
    const [a, b] = [randomUUID(), randomUUID()];
    const key = `${logId}/uploads/${a}/${randomUUID()}`;
    const details = { roomLabel: 'Kitchen', note: null };
    const up = (moveInLogId: string) => ({
      uploadKey: key,
      finalKey: `${moveInLogId}/${randomUUID()}.webp`,
      moveInLogId,
      details,
    });
    const id = await repo.queueScoped(a, up(logId));
    expect(await repo.queueScoped(a, up(logId))).toBe(id);
    await expect(repo.queueScoped(b, up(logId))).rejects.toBeInstanceOf(UploadConflict);
    await expect(repo.queueScoped(a, up(randomUUID()))).rejects.toBeInstanceOf(UploadConflict);
  });
});

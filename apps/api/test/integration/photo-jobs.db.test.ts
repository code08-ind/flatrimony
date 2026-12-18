/**
 * Chat and move-in photos processed off the request path, and the automatic photo check (T1.14
 * `media.process`; FR-BIO-07; docs/05 §8.9, §8.17) on Postgres through HTTP: with
 * `Prefer: respond-async` a photo is queued (202), processed by the job and becomes the message or
 * the log item named by the upload's `resultId`; a retry with the same message id is the same
 * upload; the mock photo check refuses an explicit photo (nothing sent or added); a closed chat
 * before the photo is ready ends it as `not_allowed`; without the header the old answer stays.
 * Photos go to in-memory stores; the queue is in memory and drained by hand. Skipped without
 * DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ChatPhotoStatus,
  Message,
  MessagePage,
  MoveInLog,
  QueuedPhotoStatus,
} from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { MOCK_EXPLICIT_SIZE, mockImageModerator } from '../../src/lib/image-moderation.js';
import { memoryPhotoStorage } from '../../src/lib/photo-storage.js';
import { pgChatRepository } from '../../src/modules/chat/repository.js';
import { memoryMedia } from '../../src/modules/me/media-uploads.js';
import { pgMoveInRepository } from '../../src/modules/stays/move-in-repository.js';

const url = process.env.DATABASE_URL;

const jpeg = (width = 640, height = 480) =>
  sharp({ create: { width, height, channels: 3, background: '#3a6' } })
    .withMetadata({ exif: { IFD0: { Make: 'TestCam' } } })
    .jpeg()
    .toBuffer();

describe.skipIf(!url)('chat and move-in photos in the background (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const chatStore = memoryPhotoStorage();
  const moveInStore = memoryPhotoStorage();
  const media = memoryMedia();
  const users: string[] = [];
  const stays: string[] = [];

  async function member(name: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9195${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender, created_at)
        values (${id}, ${name}, 'need_room', true, 'female', now() - interval '30 days')`.execute(
        tx,
      );
    });
    return id;
  }
  async function match(x: string, y: string): Promise<string> {
    const [a, b] = x < y ? [x, y] : [y, x];
    const id = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
      values (${id}, ${a}, ${b}, 'person', 80, '{}'::jsonb, 'chatting')`.execute(db);
    return id;
  }
  async function activeStay(members: string[]): Promise<string> {
    const id = randomUUID();
    stays.push(id);
    await sql`insert into public.stays (id, status, started_on, activated_at)
      values (${id}, 'active', current_date - 10, now())`.execute(db);
    for (const u of members)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
        values (${id}, ${u}, current_date - 10, now())`.execute(db);
    return id;
  }

  const as = (user: string, async = true) => ({
    authorization: `Bearer ${user}.t.t`,
    ...(async ? { prefer: 'respond-async' } : {}),
  });
  const call = (
    user: string,
    method: 'GET' | 'POST',
    path: string,
    payload?: object,
    async = true,
  ) =>
    app.inject({
      method,
      url: `/v1${path}`,
      headers: { ...as(user, async), 'idempotency-key': randomUUID() },
      ...(payload ? { payload } : {}),
    });

  async function chatUpload(user: string, matchId: string, photo: Buffer) {
    const up = await call(user, 'POST', `/matches/${matchId}/messages/image-upload-url`, {
      contentType: 'image/jpeg',
      sizeBytes: photo.length,
    });
    expect(up.statusCode, up.body).toBe(200);
    const key = up.json().storageKey as string;
    await chatStore.upload(key, photo, 'image/jpeg');
    return key;
  }

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      chatRepo: pgChatRepository(db),
      chatImageStorage: chatStore,
      moveInRepo: pgMoveInRepository(db),
      moveInStorage: moveInStore,
      mediaUploadsRepo: media.repo,
      mediaRunner: media.runner,
      imageModerator: mockImageModerator(),
    });
  });
  afterAll(async () => {
    if (stays.length)
      await sql`delete from public.stays where id in (${sql.join(stays)})`.execute(db);
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('a chat photo is queued, becomes the message, and a retry is the same upload', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    const key = await chatUpload(asha, m, await jpeg());
    const clientId = randomUUID();
    const queued = await call(asha, 'POST', `/matches/${m}/messages`, {
      clientId,
      kind: 'image',
      storageKey: key,
    });
    expect(queued.statusCode, queued.body).toBe(202);
    const upload = QueuedPhotoStatus.parse(queued.json());
    expect(upload).toMatchObject({ status: 'processing', error: null, resultId: null });
    expect(queued.headers.location).toBe(`/v1/matches/${m}/photo-uploads/${upload.id}`);
    // A retry of the same message before it is processed: the same upload.
    const again = await call(asha, 'POST', `/matches/${m}/messages`, {
      clientId,
      kind: 'image',
      storageKey: key,
    });
    expect(QueuedPhotoStatus.parse(again.json()).id).toBe(upload.id);

    const waiting = ChatPhotoStatus.parse(
      (await call(asha, 'GET', `/matches/${m}/photo-uploads/${upload.id}`)).json(),
    );
    expect(waiting).toMatchObject({ status: 'processing', message: null });

    await media.drain();
    const done = ChatPhotoStatus.parse(
      (await call(asha, 'GET', `/matches/${m}/photo-uploads/${upload.id}`)).json(),
    );
    expect(done.status).toBe('done');
    // The status carries the sent message, as its sender sees it.
    expect(done.message).toMatchObject({
      id: done.resultId,
      kind: 'image',
      clientId,
      metadata: { url: expect.any(String), width: 640, height: 480 },
    });
    const page = MessagePage.parse((await call(meera, 'GET', `/matches/${m}/messages`)).json());
    const image = page.data.find((x) => x.id === done.resultId);
    expect(image?.kind).toBe('image');
    // The original (with its EXIF) is gone; only the WebP stays.
    expect(chatStore.objects.has(key)).toBe(false);
    // Only the sender sees their upload.
    expect((await call(meera, 'GET', `/matches/${m}/photo-uploads/${upload.id}`)).statusCode).toBe(
      404,
    );
  });

  it('a staged key must be exactly the one given; a clashing message id or key is 409', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    const send = (user: string, storageKey: string, clientId = randomUUID()) =>
      call(user, 'POST', `/matches/${m}/messages`, { clientId, kind: 'image', storageKey });
    for (const bad of [
      `${m}/uploads/${asha}/not-a-uuid`,
      `${m}/uploads/${asha}/${randomUUID()}/extra`,
      `${m}/uploads/${asha}/../${randomUUID()}`,
      `${m}/uploads/${asha}/${randomUUID()}.webp`,
    ]) {
      const res = await send(asha, bad);
      expect(res.statusCode, bad).toBe(422);
      expect(res.json().errors[0].code).toBe('invalid_key');
    }
    const key = await chatUpload(asha, m, await jpeg());
    const clientId = randomUUID();
    expect((await send(asha, key, clientId)).statusCode).toBe(202);
    // Another message on the same upload, and the other member on the same message id.
    const reused = await send(asha, key);
    expect(reused.statusCode).toBe(409);
    expect(reused.json().code).toBe('idempotency.key_reused');
    const theirs = await chatUpload(meera, m, await jpeg());
    expect((await send(meera, theirs, clientId)).statusCode).toBe(409);
  });

  it('the photo check refuses an explicit photo: nothing is sent', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    const key = await chatUpload(asha, m, await jpeg(MOCK_EXPLICIT_SIZE, MOCK_EXPLICIT_SIZE));
    const queued = QueuedPhotoStatus.parse(
      (
        await call(asha, 'POST', `/matches/${m}/messages`, {
          clientId: randomUUID(),
          kind: 'image',
          storageKey: key,
        })
      ).json(),
    );
    await media.drain();
    const failed = ChatPhotoStatus.parse(
      (await call(asha, 'GET', `/matches/${m}/photo-uploads/${queued.id}`)).json(),
    );
    expect(failed).toMatchObject({ status: 'failed', error: 'explicit_content', resultId: null });
    const page = MessagePage.parse((await call(meera, 'GET', `/matches/${m}/messages`)).json());
    expect(page.data.filter((x) => x.kind === 'image')).toEqual([]);

    // In the request (no Prefer header) the same check answers 422.
    const key2 = await chatUpload(asha, m, await jpeg(MOCK_EXPLICIT_SIZE, MOCK_EXPLICIT_SIZE));
    const inline = await call(
      asha,
      'POST',
      `/matches/${m}/messages`,
      { clientId: randomUUID(), kind: 'image', storageKey: key2 },
      false,
    );
    expect(inline.statusCode).toBe(422);
    expect(inline.json().errors[0].code).toBe('explicit_content');
  });

  it('a chat closed before the photo is ready: not_allowed, nothing sent', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    const key = await chatUpload(asha, m, await jpeg());
    const queued = QueuedPhotoStatus.parse(
      (
        await call(asha, 'POST', `/matches/${m}/messages`, {
          clientId: randomUUID(),
          kind: 'image',
          storageKey: key,
        })
      ).json(),
    );
    await sql`update public.matches set status = 'closed', closed_at = now(), closed_reason = 'unmatched' where id = ${m}`.execute(
      db,
    );
    await media.drain();
    const failed = ChatPhotoStatus.parse(
      (await call(asha, 'GET', `/matches/${m}/photo-uploads/${queued.id}`)).json(),
    ).error;
    expect(failed).toBe('not_allowed');
  });

  it('without Prefer the photo is still sent in the request (201)', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);
    const key = await chatUpload(asha, m, await jpeg());
    const sent = await call(
      asha,
      'POST',
      `/matches/${m}/messages`,
      { clientId: randomUUID(), kind: 'image', storageKey: key },
      false,
    );
    expect(sent.statusCode, sent.body).toBe(201);
    expect(Message.parse(sent.json()).kind).toBe('image');
  });

  it('a move-in photo key must be exactly the one given', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const s = await activeStay([asha, meera]);
    const logId = MoveInLog.parse((await call(asha, 'POST', `/stays/${s}/move-in-log`)).json()).id;
    for (const bad of [
      `${logId}/uploads/${asha}/not-a-uuid`,
      `${logId}/uploads/${asha}/${randomUUID()}/x`,
      `${logId}/uploads/${asha}/../${randomUUID()}`,
    ]) {
      const res = await call(asha, 'POST', `/move-in-logs/${logId}/items`, {
        storageKey: bad,
        roomLabel: 'Kitchen',
        takenAt: new Date(Date.now() - 3_600_000).toISOString(),
      });
      expect(res.statusCode, bad).toBe(422);
      expect(res.json().errors[0].code).toBe('invalid_key');
    }
  });

  it('a move-in photo is queued with its details and becomes the item', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const s = await activeStay([asha, meera]);
    const logId = MoveInLog.parse((await call(asha, 'POST', `/stays/${s}/move-in-log`)).json()).id;
    const up = await call(asha, 'POST', `/move-in-logs/${logId}/items/upload-url`, {
      contentType: 'image/jpeg',
      sizeBytes: 1000,
    });
    const key = up.json().storageKey as string;
    await moveInStore.upload(key, await jpeg(), 'image/jpeg');
    const queued = await call(asha, 'POST', `/move-in-logs/${logId}/items`, {
      storageKey: key,
      roomLabel: 'Kitchen',
      note: 'Crack in the tile',
      takenAt: new Date(Date.now() - 3_600_000).toISOString(),
      location: { lat: 28.4951, lng: 77.0891 },
    });
    expect(queued.statusCode, queued.body).toBe(202);
    const upload = QueuedPhotoStatus.parse(queued.json());
    await media.drain();
    const done = QueuedPhotoStatus.parse(
      (await call(asha, 'GET', `/move-in-logs/${logId}/photo-uploads/${upload.id}`)).json(),
    );
    expect(done.status).toBe('done');
    const log = MoveInLog.parse((await call(meera, 'GET', `/stays/${s}/move-in-log`)).json().data);
    const item = log.items.find((i) => i.id === done.resultId);
    expect(item).toMatchObject({ roomLabel: 'Kitchen', note: 'Crack in the tile' });
    expect(item?.location).not.toBeNull();
  });
});

/**
 * Photos in chats (FR-CHAT-02, P1; docs/05 §8.10) on Postgres through HTTP: an upload URL for a
 * member of an open, verified chat; the photo re-encoded without metadata and sent; both members
 * see it through a signed URL; a retry is the same message; outsiders, unverified members, other
 * people's keys and missing uploads are refused. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AdminReportDetail,
  Message,
  MessagePage,
  PhotoUploadUrlResponse,
} from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { ImageModerationUnavailable } from '../../src/lib/image-moderation-google.js';
import { mockImageModerator } from '../../src/lib/image-moderation.js';
import { memoryPhotoStorage } from '../../src/lib/photo-storage.js';
import { pgAdminRepository } from '../../src/modules/admin/repository.js';
import { pgChatRepository } from '../../src/modules/chat/repository.js';

const url = process.env.DATABASE_URL;

/** A camera-like JPEG that carries its place (GPS), which must never reach the other member. */
async function cameraPhoto(): Promise<Buffer> {
  const width = 640;
  const height = 480;
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = (i / 3) % 255;
    pixels[i + 1] = 120;
    pixels[i + 2] = 60;
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .withExif({
      IFD0: { Make: 'TestCam' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '28/1 30/1 0/1' },
    })
    .jpeg()
    .toBuffer();
}

describe.skipIf(!url)('photos in chats (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const store = memoryPhotoStorage();
  const mock = mockImageModerator();
  let vendorDown = false;
  const users: string[] = [];

  async function member(name: string, verified = true): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9192${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender, created_at)
        values (${id}, ${name}, 'need_room', ${verified}, ${verified ? 'female' : null}::public.verified_gender,
                now() - interval '30 days')`.execute(tx);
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

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const uploadUrl = (user: string, matchId: string) =>
    app.inject({
      method: 'POST',
      url: `/v1/matches/${matchId}/messages/image-upload-url`,
      headers: as(user),
      payload: { contentType: 'image/jpeg', sizeBytes: 100_000 },
    });
  const sendImage = (user: string, matchId: string, storageKey: string, clientId = randomUUID()) =>
    app.inject({
      method: 'POST',
      url: `/v1/matches/${matchId}/messages`,
      headers: { ...as(user), 'idempotency-key': randomUUID() },
      payload: { clientId, kind: 'image', storageKey },
    });

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      chatRepo: pgChatRepository(db),
      adminRepo: (deps) => pgAdminRepository(db, deps),
      chatImageStorage: store,
      imageModerator: {
        ...mock,
        check: async (image) => {
          if (vendorDown) throw new ImageModerationUnavailable('google answered 429');
          return mock.check(image);
        },
      },
    });
  });
  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('a photo is re-encoded without its place, sent once, and seen by both members', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha, meera);

    const up = await uploadUrl(asha, m);
    expect(up.statusCode, up.body).toBe(200);
    const { storageKey } = PhotoUploadUrlResponse.parse(up.json());
    expect(storageKey.startsWith(`${m}/uploads/${asha}/`)).toBe(true);
    await store.upload(storageKey, await cameraPhoto(), 'image/jpeg');

    const clientId = randomUUID();
    const sent = await sendImage(asha, m, storageKey, clientId);
    expect(sent.statusCode, sent.body).toBe(201);
    const msg = Message.parse(sent.json());
    expect(msg).toMatchObject({ kind: 'image', body: null });
    expect(msg.metadata).toMatchObject({ width: 640, height: 480, url: expect.any(String) });
    expect(Object.keys(msg.metadata).sort()).toEqual(['height', 'url', 'width']);

    // The original is gone; the stored copy is WebP with no EXIF (no GPS).
    expect(store.objects.has(storageKey)).toBe(false);
    const kept = [...store.objects.keys()].filter((k) => k.startsWith(`${m}/`));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(new RegExp(`^${m}/[0-9a-f-]{36}\\.webp$`));
    const meta = await sharp(store.objects.get(kept[0]!)!).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.exif).toBeUndefined();

    // A retry (the upload already used) is the same message.
    const again = await sendImage(asha, m, storageKey, clientId);
    expect(again.statusCode, again.body).toBe(200);
    expect(Message.parse(again.json()).id).toBe(msg.id);
    expect([...store.objects.keys()].filter((k) => k.startsWith(`${m}/`))).toHaveLength(1);

    // Meera sees it, with a link and the size.
    const page = await app.inject({
      method: 'GET',
      url: `/v1/matches/${m}/messages`,
      headers: as(meera),
    });
    const seen = MessagePage.parse(page.json()).data.find((x) => x.id === msg.id)!;
    expect(seen.metadata).toMatchObject({ url: expect.any(String), width: 640 });
    // Meera is told, as for any message.
    const told = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${meera} and type = 'message.received'`.execute(db);
    expect(told.rows[0]!.n).toBe(1);

    // Meera reports it: a moderator sees the photo, and still does once it is removed.
    const mod = await member('Moderator');
    await sql`insert into private.staff_roles (user_id, role) values (${mod}, 'moderator')`.execute(
      db,
    );
    const report = (
      await sql<{
        id: string;
      }>`insert into public.reports (reporter_id, target_type, target_id, target_user_id, match_id, reason, priority)
        values (${meera}, 'message', ${msg.id}, ${asha}, ${m}, 'sexual_content', 1) returning id`.execute(
        db,
      )
    ).rows[0]!.id;
    const view = async () =>
      AdminReportDetail.parse(
        (
          await app.inject({ method: 'GET', url: `/v1/admin/reports/${report}`, headers: as(mod) })
        ).json(),
      ).messages.find((x) => x.id === msg.id)!;
    expect((await view()).imageUrl).toEqual(expect.any(String));
    await sql`update public.messages set deleted_at = now() where id = ${msg.id}`.execute(db);
    expect(await view()).toMatchObject({ deleted: true, imageUrl: expect.any(String) });
    await sql`delete from public.reports where id = ${report}`.execute(db);
    await sql`delete from private.staff_roles where user_id = ${mod}`.execute(db);
  });

  it('a photo that cannot be checked right now says so, and the same upload can be sent again', async () => {
    const asha = await member('Asha');
    const m = await match(asha, await member('Meera'));
    const { storageKey } = PhotoUploadUrlResponse.parse((await uploadUrl(asha, m)).json());
    await store.upload(storageKey, await cameraPhoto(), 'image/jpeg');
    const clientId = randomUUID();
    vendorDown = true;
    const refused = await sendImage(asha, m, storageKey, clientId);
    vendorDown = false;
    expect(refused.statusCode, refused.body).toBe(503);
    expect(refused.json().code).toBe('upstream.unavailable');
    const sent = await sendImage(asha, m, storageKey, clientId);
    expect(sent.statusCode, sent.body).toBe(201);
    expect(store.objects.has(storageKey)).toBe(false);
  });

  it('outsiders, unverified members, other keys and missing uploads are refused', async () => {
    const a = await member('Ira');
    const b = await member('Jaya');
    const outsider = await member('Kiran');
    const m = await match(a, b);
    expect((await uploadUrl(outsider, m)).statusCode).toBe(404);

    const unverified = await member('Lata', false);
    const pending = await match(a, unverified);
    const refused = await uploadUrl(unverified, pending);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('verification.required');

    // Jaya cannot send Ira's upload as her own.
    const { storageKey } = PhotoUploadUrlResponse.parse((await uploadUrl(a, m)).json());
    await store.upload(storageKey, await cameraPhoto(), 'image/jpeg');
    const stolen = await sendImage(b, m, storageKey);
    expect(stolen.statusCode).toBe(422);
    expect(stolen.json().errors[0].code).toBe('invalid_key');

    // Nothing uploaded at the key.
    const empty = PhotoUploadUrlResponse.parse((await uploadUrl(b, m)).json()).storageKey;
    const missing = await sendImage(b, m, empty);
    expect(missing.statusCode).toBe(422);
    expect(missing.json().errors[0].code).toBe('upload_missing');

    // Not an image.
    const junk = PhotoUploadUrlResponse.parse((await uploadUrl(b, m)).json()).storageKey;
    await store.upload(junk, Buffer.from('not a photo'), 'image/jpeg');
    const bad = await sendImage(b, m, junk);
    expect(bad.statusCode).toBe(422);
    expect(store.objects.has(junk)).toBe(false);
  });
});

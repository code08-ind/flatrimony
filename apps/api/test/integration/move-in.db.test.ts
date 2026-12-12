/**
 * The move-in log on Postgres through HTTP (v1.1; FR-MOVE-01, 02; docs/05 §8.17): started on an
 * active stay by a member living there; photos uploaded, re-encoded without metadata and hashed;
 * a change after a signature clears the signatures; once everyone signed it locks with a SHA-256
 * over its items and refuses changes; past members still read it; strangers see nothing. Photos go
 * to an in-memory store. Skipped without DATABASE_URL.
 */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CurrentMoveInLog, MoveInLog } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { memoryPhotoStorage } from '../../src/lib/photo-storage.js';
import { canonicalItems, pgMoveInRepository } from '../../src/modules/stays/move-in-repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('move-in log (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const store = memoryPhotoStorage();
  const users: string[] = [];
  const stays: string[] = [];

  async function member(name: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9194${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent) values (${id}, ${name}, 'need_room')`.execute(
        tx,
      );
    });
    return id;
  }

  /** A stay with these members living there (and these who left), in the given status. */
  async function stay(living: string[], left: string[] = [], status = 'active'): Promise<string> {
    const id = randomUUID();
    stays.push(id);
    await sql`insert into public.stays (id, status, started_on, activated_at)
      values (${id}, ${status}::public.stay_status, current_date - 10,
              ${status === 'active' ? sql`now()` : null})`.execute(db);
    for (const u of living)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
        values (${id}, ${u}, current_date - 10, now())`.execute(db);
    for (const u of left)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, left_on, confirmed_at)
        values (${id}, ${u}, current_date - 10, current_date - 1, now())`.execute(db);
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const call = (user: string, method: 'GET' | 'POST' | 'DELETE', path: string, payload?: object) =>
    app.inject({ method, url: `/v1${path}`, headers: as(user), ...(payload ? { payload } : {}) });

  /** Uploads a photo (with EXIF) and confirms it in the log. */
  async function addPhoto(user: string, logId: string, room: string, extra: object = {}) {
    const up = await call(user, 'POST', `/move-in-logs/${logId}/items/upload-url`, {
      contentType: 'image/jpeg',
      sizeBytes: 1000,
    });
    // Refused already (not writable): that answer is the outcome.
    if (up.statusCode !== 200) return up;
    const key = up.json().storageKey as string;
    store.objects.set(
      key,
      await sharp({ create: { width: 800, height: 600, channels: 3, background: '#a33' } })
        .withMetadata({ exif: { IFD0: { Make: 'TestCam' } } })
        .jpeg()
        .toBuffer(),
    );
    return call(user, 'POST', `/move-in-logs/${logId}/items`, {
      storageKey: key,
      roomLabel: room,
      takenAt: new Date(Date.now() - 3_600_000).toISOString(),
      ...extra,
    });
  }

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      moveInRepo: pgMoveInRepository(db),
      moveInStorage: store,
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

  it('members add photos, sign, and the log locks with a hash over its items', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const s = await stay([asha, meera]);
    expect(
      CurrentMoveInLog.parse((await call(asha, 'GET', `/stays/${s}/move-in-log`)).json()).data,
    ).toBeNull();
    const started = await call(asha, 'POST', `/stays/${s}/move-in-log`);
    expect(started.statusCode).toBe(201);
    const logId = MoveInLog.parse(started.json()).id;
    expect((await call(meera, 'POST', `/stays/${s}/move-in-log`)).statusCode).toBe(200);

    // Nothing to sign yet.
    expect((await call(asha, 'POST', `/move-in-logs/${logId}/sign`)).json().code).toBe(
      'move_in.empty',
    );

    const first = await addPhoto(asha, logId, 'Kitchen', {
      note: 'Crack in the left tile',
      location: { lat: 28.4951, lng: 77.0891 },
    });
    expect(first.statusCode, first.body).toBe(201);
    const log = MoveInLog.parse(first.json());
    const item = log.items[0]!;
    expect(item).toMatchObject({
      roomLabel: 'Kitchen',
      note: 'Crack in the left tile',
      addedBy: asha,
    });
    expect(item.location).toEqual({ lat: 28.4951, lng: 77.0891 });
    // The stored photo: re-encoded WebP, no metadata, and its hash recorded.
    const key = [...store.objects.keys()].find(
      (k) => k.startsWith(`${logId}/`) && k.endsWith('.webp'),
    )!;
    const stored = store.objects.get(key)!;
    expect((await sharp(stored).metadata()).exif).toBeUndefined();
    expect(item.sha256).toBe(createHash('sha256').update(stored).digest('hex'));
    // The original upload is gone.
    expect([...store.objects.keys()].some((k) => k.includes('/uploads/'))).toBe(false);

    // Asha signs; Meera adds a photo, so Asha's signature is cleared.
    const signed = MoveInLog.parse(
      (await call(asha, 'POST', `/move-in-logs/${logId}/sign`)).json(),
    );
    expect(signed.signatures.map((x) => x.userId)).toEqual([asha]);
    expect(signed.waitingFor.map((x) => x.userId)).toEqual([meera]);
    const after = MoveInLog.parse((await addPhoto(meera, logId, 'Bedroom 2')).json());
    expect(after.signatures).toEqual([]);
    expect(after.items).toHaveLength(2);

    // Meera cannot remove Asha's photo; her own, yes.
    expect(
      (await call(meera, 'DELETE', `/move-in-logs/${logId}/items/${item.id}`)).statusCode,
    ).toBe(404);

    // Both sign: locked, with the hash over the items.
    await call(asha, 'POST', `/move-in-logs/${logId}/sign`);
    const locked = MoveInLog.parse(
      (await call(meera, 'POST', `/move-in-logs/${logId}/sign`)).json(),
    );
    expect(locked.lockedAt).not.toBeNull();
    const rows = (await pgMoveInRepository(db).forStay(s, asha)) as Exclude<
      Awaited<ReturnType<ReturnType<typeof pgMoveInRepository>['forStay']>>,
      'not_found' | null
    >;
    expect(locked.contentHash).toBe(
      createHash('sha256').update(canonicalItems(rows.items)).digest('hex'),
    );
    const notes = await sql<{ type: string }>`select type from public.notifications
      where user_id = ${asha} and type like 'stay.log_%' order by created_at`.execute(db);
    expect(notes.rows.map((r) => r.type)).toContain('stay.log_locked');

    // Locked: no more changes, through the API or straight in the database.
    expect((await addPhoto(asha, logId, 'Hall')).json().code).toBe('move_in.locked');
    expect(
      (await call(asha, 'DELETE', `/move-in-logs/${logId}/items/${item.id}`)).json().code,
    ).toBe('move_in.locked');
    await expect(
      sql`update public.move_in_log_items set note = 'changed' where id = ${item.id}`.execute(db),
    ).rejects.toThrow(/locked/);
  });

  it('who may: current members of an active stay write; past members read; strangers nothing', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const past = await member('Pooja');
    const stranger = await member('Sam');
    const s = await stay([asha, meera], [past]);
    expect((await call(past, 'POST', `/stays/${s}/move-in-log`)).statusCode).toBe(404);
    expect((await call(stranger, 'GET', `/stays/${s}/move-in-log`)).statusCode).toBe(404);
    const logId = MoveInLog.parse((await call(asha, 'POST', `/stays/${s}/move-in-log`)).json()).id;
    await addPhoto(asha, logId, 'Kitchen');
    expect(
      CurrentMoveInLog.parse((await call(past, 'GET', `/stays/${s}/move-in-log`)).json()).data
        ?.items,
    ).toHaveLength(1);
    expect((await addPhoto(past, logId, 'Hall')).statusCode).toBe(404);
    expect((await call(stranger, 'POST', `/move-in-logs/${logId}/sign`)).statusCode).toBe(404);

    // Not yet confirmed: no log.
    const newcomer = await member('Nina');
    const pending = await stay([newcomer], [], 'pending_confirmation');
    expect((await call(newcomer, 'POST', `/stays/${pending}/move-in-log`)).json().code).toBe(
      'move_in.not_active',
    );

    // Checks on the photo itself.
    const bad = await call(asha, 'POST', `/move-in-logs/${logId}/items`, {
      storageKey: `${logId}/uploads/${meera}/x`,
      roomLabel: 'Hall',
      takenAt: new Date().toISOString(),
    });
    expect(bad.statusCode).toBe(422);
    const old = await addPhoto(asha, logId, 'Hall', {
      takenAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
    });
    expect(old.statusCode).toBe(422);
    const far = await addPhoto(asha, logId, 'Hall', { location: { lat: 19.07, lng: 72.87 } });
    expect(far.statusCode).toBe(422);
  });
});

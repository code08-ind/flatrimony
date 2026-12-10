/**
 * Notifications on Postgres through HTTP (T5.7; FR-NOTIF-01..03; docs/05 §8.14): devices and
 * their push tokens (one member per token), the centre newest first with paging and the unread
 * count, marking read (one's own only), and the settings (defaults, saving, validation).
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationPage, NotificationSettings } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgNotificationsRepository } from '../../src/modules/notifications/repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('notifications (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];

  async function member(name: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent) values (${id}, ${name}, 'need_room')`.execute(
        tx,
      );
    });
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const call = (
    user: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    payload?: object,
  ) =>
    app.inject({ method, url: `/v1${path}`, headers: as(user), ...(payload ? { payload } : {}) });

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      notificationsRepo: pgNotificationsRepository(db),
    });
  });

  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('a push token belongs to one member at a time; sign-out drops it', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const token = `ExponentPushToken[${randomUUID()}]`;
    const device = {
      deviceId: `device-${randomUUID()}`,
      platform: 'android',
      appVersion: '0.1.0',
      pushToken: token,
    };
    expect((await call(asha, 'PUT', '/devices/current', device)).statusCode).toBe(204);
    // The same phone, now signed in as Meera: Asha's pushes stop going to it.
    expect((await call(meera, 'PUT', '/devices/current', device)).statusCode).toBe(204);
    const owners = await sql<{
      user_id: string;
    }>`select user_id from public.devices where push_token = ${token}`.execute(db);
    expect(owners.rows.map((r) => r.user_id)).toEqual([meera]);
    const stored = await sql<{ n: number }>`select count(*)::int as n from public.devices
      where device_hash = convert_to(${device.deviceId}, 'UTF8')`.execute(db);
    expect(stored.rows[0]!.n).toBe(0); // only its HMAC is stored
    expect(
      (await call(meera, 'DELETE', '/devices/current', { deviceId: device.deviceId })).statusCode,
    ).toBe(204);
    const left = await sql<{
      n: number;
    }>`select count(*)::int as n from public.devices where push_token = ${token}`.execute(db);
    expect(left.rows[0]!.n).toBe(0);
    expect(
      (await call(asha, 'PUT', '/devices/current', { ...device, pushToken: 'has space' }))
        .statusCode,
    ).toBe(422);
    // Reinstalled (a new installation id), same token: only the new row keeps it (one push, not two).
    const again = `ExponentPushToken[${randomUUID()}]`;
    await call(asha, 'PUT', '/devices/current', {
      ...device,
      deviceId: `device-${randomUUID()}`,
      pushToken: again,
    });
    await call(asha, 'PUT', '/devices/current', {
      ...device,
      deviceId: `device-${randomUUID()}`,
      pushToken: again,
    });
    const rows = await sql<{
      n: number;
    }>`select count(*)::int as n from public.devices where push_token = ${again}`.execute(db);
    expect(rows.rows[0]!.n).toBe(1);
  });

  it("sign-out of all devices: every one of the member's phones stops getting pushes, no one else's", async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const phone = (pushToken: string) => ({
      deviceId: `device-${randomUUID()}`,
      platform: 'android',
      appVersion: '0.1.0',
      pushToken,
    });
    const ashaTokens = [randomUUID(), randomUUID()].map((id) => `ExponentPushToken[${id}]`);
    const meeraToken = `ExponentPushToken[${randomUUID()}]`;
    for (const t of ashaTokens) await call(asha, 'PUT', '/devices/current', phone(t));
    await call(meera, 'PUT', '/devices/current', phone(meeraToken));

    expect((await call(asha, 'DELETE', '/devices')).statusCode).toBe(204);
    const left = await sql<{ user_id: string }>`select user_id from public.devices
      where push_token in (${sql.join([...ashaTokens, meeraToken])})`.execute(db);
    expect(left.rows.map((r) => r.user_id)).toEqual([meera]);
    // Signed out: no call.
    expect((await app.inject({ method: 'DELETE', url: '/v1/devices' })).statusCode).toBe(401);
  });

  it("the centre: newest first, paged, with the unread count; read marks one's own only", async () => {
    const kavya = await member('Kavya');
    const other = await member('Other');
    for (let i = 0; i < 35; i += 1)
      await sql`insert into public.notifications (user_id, type, title_key, params, created_at)
        values (${kavya}, 'match.created', 'notifications.match.created', ${JSON.stringify({ i })}::jsonb,
          now() - (${i} * interval '1 minute'))`.execute(db);
    const theirs = await sql<{
      id: string;
    }>`insert into public.notifications (user_id, type, title_key)
      values (${other}, 'match.created', 'notifications.match.created') returning id`.execute(db);

    const first = NotificationPage.parse((await call(kavya, 'GET', '/notifications')).json());
    expect(first.data).toHaveLength(30);
    expect(first.unreadCount).toBe(35);
    expect(first.data[0]!.params).toEqual({ i: 0 });
    const second = NotificationPage.parse(
      (await call(kavya, 'GET', `/notifications?cursor=${first.nextCursor}`)).json(),
    );
    expect(second.data.map((n) => n.params.i)).toEqual([30, 31, 32, 33, 34]);
    expect(second.nextCursor).toBeNull();
    expect((await call(kavya, 'GET', '/notifications?cursor=bogus')).statusCode).toBe(422);
    // Well-formed, but not a real date (30 February): 422, never a database error.
    const forged = Buffer.from(`2026-02-30T10:00:00.000000Z|${randomUUID()}`).toString('base64url');
    expect((await call(kavya, 'GET', `/notifications?cursor=${forged}`)).statusCode).toBe(422);

    const some = await call(kavya, 'POST', '/notifications/read', {
      ids: [first.data[0]!.id, theirs.rows[0]!.id],
    });
    expect(some.json()).toEqual({ count: 34 });
    const otherCount = await call(other, 'GET', '/notifications/unread');
    expect(otherCount.json()).toEqual({ count: 1 });
    expect((await call(kavya, 'POST', '/notifications/read', { all: true })).json()).toEqual({
      count: 0,
    });
    expect((await call(kavya, 'POST', '/notifications/read', { ids: [] })).statusCode).toBe(422);
  });

  it('settings: defaults, saved, never safety, quiet hours that differ', async () => {
    const ria = await member('Ria');
    expect(
      NotificationSettings.parse((await call(ria, 'GET', '/me/notification-settings')).json()),
    ).toEqual({
      mutedCategories: [],
      quietHours: true,
      quietStart: '23:00',
      quietEnd: '08:00',
    });
    const want = {
      mutedCategories: ['listings', 'listings', 'account'],
      quietHours: false,
      quietStart: '22:30',
      quietEnd: '07:00',
    };
    const saved = await call(ria, 'PUT', '/me/notification-settings', want);
    expect(saved.json()).toEqual({ ...want, mutedCategories: ['listings', 'account'] });
    expect((await call(ria, 'GET', '/me/notification-settings')).json()).toEqual(saved.json());
    expect(
      (
        await call(ria, 'PUT', '/me/notification-settings', {
          ...want,
          mutedCategories: ['safety'],
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (await call(ria, 'PUT', '/me/notification-settings', { ...want, quietEnd: '22:30' }))
        .statusCode,
    ).toBe(422);
  });
});

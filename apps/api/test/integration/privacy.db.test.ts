/**
 * Data export and account deletion on Postgres through HTTP (T6.5; FR-PRIV-01, 02; docs/05 §8.15):
 * one export at a time and 3 a week, download links only while ready; deletion only right after a
 * phone OTP, hiding the account at once (matches closed with the other member told only that the
 * Rishta ended, listings removed, pushes stopped, sessions revoked), the purge queued for 30 days
 * later and the request audited. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DataExportList } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import type { PhotoStorage } from '../../src/lib/photo-storage.js';
import { pgChatRepository } from '../../src/modules/chat/repository.js';
import { pgPrivacyRepository } from '../../src/modules/privacy/repository.js';

const url = process.env.DATABASE_URL;
const NOW = Date.now();

describe.skipIf(!url)('data export and account deletion (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  /** Who signed in with an OTP how many seconds ago. */
  const otpAgo = new Map<string, number>();
  const exportStorage = {
    async signedUrls(keys: string[]) {
      return new Map(keys.map((k) => [k, `https://storage.test/${k}?token=signed`]));
    },
  } as unknown as PhotoStorage;

  async function member(name: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, ${name}, 'have_room', true, 'female')`.execute(tx);
    });
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => {
        const id = token.split('.')[0]!;
        const ago = otpAgo.get(id);
        return {
          id,
          appRole: 'user',
          ...(ago !== undefined ? { otpAt: Math.floor(NOW / 1000) - ago } : {}),
        };
      },
      now: () => NOW,
      privacyRepo: pgPrivacyRepository(db),
      chatRepo: pgChatRepository(db),
      exportStorage,
    });
  });

  afterAll(async () => {
    if (users.length) {
      await sql`delete from private.jobs where kind in ('export.build', 'account.purge')
                 and (payload ->> 'userId' = any(${users}::text[])
                      or payload ->> 'exportId' in (select id::text from private.data_exports where user_id = any(${users}::uuid[])))`.execute(
        db,
      );
      await sql`update public.listings set deleted_at = now() where owner_id = any(${users}::uuid[])`.execute(
        db,
      );
      await sql`delete from public.listings where owner_id = any(${users}::uuid[])`.execute(db);
      await sql`delete from auth.users where id = any(${users}::uuid[])`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('one export at a time, 3 a week, links only while ready', async () => {
    const asha = await member('Asha');
    const first = await app.inject({
      method: 'POST',
      url: '/v1/me/data-export',
      headers: as(asha),
    });
    expect(first.statusCode).toBe(202);
    const id = first.json().requestId as string;
    // Asked again while it is built: the same request.
    expect(
      (await app.inject({ method: 'POST', url: '/v1/me/data-export', headers: as(asha) })).json(),
    ).toEqual({
      requestId: id,
    });
    const job = await sql<{ n: number }>`select count(*)::int as n from private.jobs
      where kind = 'export.build' and payload ->> 'exportId' = ${id}`.execute(db);
    expect(job.rows[0]!.n).toBe(1);

    // Built (as the worker does): ready, with a signed link per file.
    const files = [
      { path: `${asha}/${id}/data.json`, kind: 'data' },
      { path: `${asha}/${id}/photo-1.webp`, kind: 'photo' },
    ];
    await sql`update private.data_exports set status = 'ready', files = ${JSON.stringify(files)}::jsonb,
      ready_at = now(), expires_at = now() + interval '7 days' where id = ${id}`.execute(db);
    const list = DataExportList.parse(
      (await app.inject({ method: 'GET', url: '/v1/me/data-exports', headers: as(asha) })).json(),
    );
    expect(list.data[0]).toMatchObject({ id, status: 'ready' });
    expect(list.data[0]!.files.map((f) => [f.name, f.kind])).toEqual([
      ['data.json', 'data'],
      ['photo-1.webp', 'photo'],
    ]);
    expect(list.data[0]!.files[0]!.url).toContain('signed');

    // Past its 7 days: expired, no links.
    await sql`update private.data_exports set ready_at = now() - interval '8 days',
      expires_at = now() - interval '1 day' where id = ${id}`.execute(db);
    const old = DataExportList.parse(
      (await app.inject({ method: 'GET', url: '/v1/me/data-exports', headers: as(asha) })).json(),
    );
    expect(old.data[0]).toMatchObject({ status: 'expired', files: [] });

    // 3 a week.
    for (let i = 0; i < 2; i += 1) {
      const r = await app.inject({ method: 'POST', url: '/v1/me/data-export', headers: as(asha) });
      expect(r.statusCode).toBe(202);
      await sql`update private.data_exports set status = 'failed' where id = ${r.json().requestId}`.execute(
        db,
      );
    }
    const fourth = await app.inject({
      method: 'POST',
      url: '/v1/me/data-export',
      headers: as(asha),
    });
    expect(fourth.statusCode).toBe(429);
    expect(Number(fourth.headers['retry-after'])).toBeGreaterThan(6 * 86_400);
  });

  it('no profile or a deleted account: no export, no deletion', async () => {
    const ghost = randomUUID();
    otpAgo.set(ghost, 10);
    const exp = await app.inject({ method: 'POST', url: '/v1/me/data-export', headers: as(ghost) });
    expect(exp.json().code).toBe('profile.incomplete');
    const del = await app.inject({ method: 'POST', url: '/v1/me/deletion', headers: as(ghost) });
    expect(del.json().code).toBe('profile.incomplete');

    const gone = await member('Gone');
    await sql`update public.profiles set deleted_at = now() where id = ${gone}`.execute(db);
    const after = await app.inject({
      method: 'POST',
      url: '/v1/me/data-export',
      headers: as(gone),
    });
    expect(after.json().code).toBe('auth.account_deleted');
  });

  it('deletion needs a fresh OTP, hides the account at once and queues the purge', async () => {
    const meera = await member('Meera');
    const kavya = await member('Kavya');
    const [a, b] = meera < kavya ? [meera, kavya] : [kavya, meera];
    const matchId = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
      values (${matchId}, ${a}, ${b}, 'person', 80, '{}'::jsonb, 'chatting')`.execute(db);
    const room = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type, furnishing,
          available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr,
          published_at, last_confirmed_at, expires_at)
        values (${room}, ${meera}, 'active', 'Room near Cyber Hub', (select min(id) from ref.areas),
          extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
          '2026-12-15', 3, 2, 18000, 36000, now(), now(), now() + interval '7 days')`.execute(tx);
    });
    await sql`insert into public.devices (user_id, device_hash, platform, app_version, push_token)
      values (${meera}, ${Buffer.alloc(32, 9)}, 'android', '0.1.0', ${`ExponentPushToken[${randomUUID()}]`})`.execute(
      db,
    );
    await sql`insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), ${meera}, now(), now())`.execute(
      db,
    );

    const del = () => app.inject({ method: 'POST', url: '/v1/me/deletion', headers: as(meera) });
    // An old sign-in (or none): confirm with a new code first.
    otpAgo.set(meera, 10 * 60);
    const stale = await del();
    expect(stale.statusCode).toBe(403);
    expect(stale.json().code).toBe('auth.recent_login_required');

    otpAgo.set(meera, 30);
    const res = await del();
    expect(res.statusCode).toBe(202);
    expect(res.json().status).toBe('scheduled');
    const days = (Date.parse(res.json().purgeAfter) - Date.now()) / 86_400_000;
    // A day early, so the purge lands within the 30 days.
    expect(days).toBeGreaterThan(28.9);
    expect(days).toBeLessThan(29.1);

    const state = (
      await sql<{
        deleted: boolean;
        match: string;
        reason: string;
        listing: boolean;
        tokens: number;
        sessions: number;
        told: number;
        audit: number;
      }>`select
          (select deleted_at is not null from public.profiles where id = ${meera}) as deleted,
          (select status::text from public.matches where id = ${matchId}) as match,
          (select closed_reason::text from public.matches where id = ${matchId}) as reason,
          (select deleted_at is not null from public.listings where id = ${room}) as listing,
          (select count(*)::int from public.devices where user_id = ${meera} and push_token is not null) as tokens,
          (select count(*)::int from auth.sessions where user_id = ${meera}) as sessions,
          (select count(*)::int from public.notifications where user_id = ${kavya} and type = 'match.ended') as told,
          (select count(*)::int from private.audit_log where target_id = ${meera} and action = 'account.deletion_requested') as audit`.execute(
        db,
      )
    ).rows[0]!;
    expect(state).toEqual({
      deleted: true,
      match: 'closed',
      reason: 'account_deleted',
      listing: true,
      tokens: 0,
      sessions: 0,
      told: 1,
      audit: 1,
    });
    const job = await sql<{ n: number }>`select count(*)::int as n from private.jobs
      where kind = 'account.purge' and payload ->> 'userId' = ${meera} and run_after > now() + interval '28 days'`.execute(
      db,
    );
    expect(job.rows[0]!.n).toBe(1);

    // Kavya no longer sees Meera: not by the match's id, not among closed chats.
    const detail = await app.inject({
      method: 'GET',
      url: `/v1/matches/${matchId}`,
      headers: as(kavya),
    });
    expect(detail.statusCode).toBe(404);
    const closed = await app.inject({
      method: 'GET',
      url: '/v1/matches?status=closed',
      headers: as(kavya),
    });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(JSON.stringify(closed.json())).not.toContain('Meera');

    // Again: the same schedule, nothing doubled.
    const again = await del();
    expect(again.statusCode).toBe(202);
    expect(again.json().purgeAfter).toBe(res.json().purgeAfter);
  });
});

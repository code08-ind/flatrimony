/**
 * The selfie liveness check on Postgres through HTTP (FR-VER-04; docs/05 §8.4) with the mock
 * provider: refused before DigiLocker and without a profile photo; a start opens the provider's
 * page; the test page's choice arrives as a signed webhook; a pass sets the badge (and shows it on
 * GET /me), a non-live selfie or a face that does not match fails with its code; a forged webhook is
 * refused. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StartDigiLockerResponse, Verification } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgMeRepository } from '../../src/modules/me/repository.js';
import { pgVerificationRepository } from '../../src/modules/verification/repository.js';
import { pgSelfieRepository } from '../../src/modules/verification/selfie.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('the selfie liveness check (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];

  async function member(opts: {
    verified: boolean;
    photo: boolean;
    approved?: boolean;
  }): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9196${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, 'Asha', 'need_room', ${opts.verified},
                ${opts.verified ? 'female' : null}::public.verified_gender)`.execute(tx);
      if (opts.photo)
        await sql`insert into public.profile_photos (user_id, storage_path, position, width, height, phash, moderation_status)
          values (${id}, ${`${id}/${randomUUID()}.webp`}, 0, 800, 600, ${'0'.repeat(64)},
                  ${opts.approved === false ? 'pending' : 'approved'})`.execute(tx);
    });
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const start = (user: string) =>
    app.inject({
      method: 'POST',
      url: '/v1/verifications/selfie',
      headers: as(user),
      payload: { consentVersion: 'dev-draft' },
    });
  /** The tester's choice on the mock's page (delivered as a signed webhook). */
  const choose = (redirectUrl: string, outcome: string) =>
    app.inject({
      method: 'POST',
      url: new URL(redirectUrl).pathname,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: `outcome=${outcome}`,
    });
  const attempt = async (user: string, id: string) =>
    Verification.parse(
      (
        await app.inject({ method: 'GET', url: `/v1/verifications/${id}`, headers: as(user) })
      ).json(),
    );

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({
        ...process.env,
        NODE_ENV: 'test',
        APP_ENV: 'local',
        LIVENESS_PROVIDER: 'mock',
      }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      meRepo: pgMeRepository(db),
      selfieRepo: pgSelfieRepository(db),
      verificationRepo: (deps) => pgVerificationRepository(db, deps),
    });
  });
  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('the public config says whether the check is offered', async () => {
    const offered = async (a: FastifyInstance) =>
      (await a.inject({ method: 'GET', url: '/v1/config' })).json().features.selfieCheck;
    expect(await offered(app)).toBe(true);
    const off = await buildApp({
      env: loadEnv({
        ...process.env,
        NODE_ENV: 'test',
        APP_ENV: 'local',
        LIVENESS_PROVIDER: 'none',
      }),
      meRepo: pgMeRepository(db),
      selfieRepo: pgSelfieRepository(db),
    });
    expect(await offered(off)).toBe(false);
    await off.close();
  });

  it('comes after DigiLocker and a profile photo', async () => {
    const unverified = await member({ verified: false, photo: true });
    expect((await start(unverified)).json().code).toBe('verification.required');
    // A photo nobody has approved yet does not count.
    const pending = await member({ verified: true, photo: true, approved: false });
    expect((await start(pending)).json().code).toBe('selfie.photo_required');
    const noPhoto = await member({ verified: true, photo: false });
    const res = await start(noPhoto);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('selfie.photo_required');
  });

  it('a live selfie that matches sets the badge', async () => {
    const asha = await member({ verified: true, photo: true });
    const res = await start(asha);
    expect(res.statusCode, res.body).toBe(201);
    const s = StartDigiLockerResponse.parse(res.json());
    expect((await attempt(asha, s.verificationId)).status).toBe('pending');
    const page = await app.inject({ method: 'GET', url: new URL(s.redirectUrl).pathname });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect((await choose(s.redirectUrl, 'pass')).statusCode).toBe(200);
    const done = await attempt(asha, s.verificationId);
    expect(done).toMatchObject({ type: 'selfie', status: 'verified', failureCode: null });
    const me = await app.inject({ method: 'GET', url: '/v1/me', headers: as(asha) });
    expect(me.json().badges).toContainEqual({ type: 'selfie_verified' });
    // Once checked, there is nothing to start.
    expect((await start(asha)).json().code).toBe('conflict');
    // The member is told (the outcome, never the reason).
    const told = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${asha} and type = 'verification.completed'`.execute(db);
    expect(told.rows[0]!.n).toBe(1);
  });

  it('not live, or not the person in the photos: failed with the reason, no badge', async () => {
    for (const [outcome, code] of [
      ['not_live', 'not_live'],
      ['face_mismatch', 'face_mismatch'],
      ['cancel', 'user_cancelled'],
    ] as const) {
      const u = await member({ verified: true, photo: true });
      const s = StartDigiLockerResponse.parse((await start(u)).json());
      await choose(s.redirectUrl, outcome);
      expect(await attempt(u, s.verificationId)).toMatchObject({
        status: 'failed',
        failureCode: code,
      });
      const badge = await sql<{ b: boolean }>`select has_selfie_badge as b from public.profiles
        where id = ${u}`.execute(db);
      expect(badge.rows[0]!.b).toBe(false);
    }
  });

  it('a pass after the member was suspended does not count', async () => {
    const u = await member({ verified: true, photo: true });
    const s = StartDigiLockerResponse.parse((await start(u)).json());
    await sql`update public.profiles set suspended_until = now() + interval '7 days' where id = ${u}`.execute(
      db,
    );
    await choose(s.redirectUrl, 'pass');
    expect(await attempt(u, s.verificationId)).toMatchObject({
      status: 'failed',
      failureCode: 'provider_error',
    });
  });

  it('refuses a webhook without a valid signature', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/webhooks/liveness',
      headers: {
        'content-type': 'application/json',
        'webhook-id': 'msg_x',
        'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
        'webhook-signature': 'v1,AAAA',
      },
      payload: JSON.stringify({ providerRef: 'mock_x' }),
    });
    expect(res.statusCode).toBe(401);
  });
});

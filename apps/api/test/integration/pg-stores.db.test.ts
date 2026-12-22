/**
 * The API's shared stores on Postgres (migration 0050; docs/04 §6.9): two app instances count the
 * same rate-limit buckets and replay each other's idempotent responses; only hashes and
 * ciphertext are stored. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { createFieldCipher, parseFieldKey } from '@flatrimony/field-crypto';
import { IDEMPOTENCY_IN_FLIGHT_MS, IDEMPOTENCY_TTL_MS, RATE_LIMITS } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgIdempotencyStore, pgRateLimitStore } from '../../src/lib/pg-stores.js';

const url = process.env.DATABASE_URL;
// Both instances share the secrets, as Cloud Run instances do.
const env = {
  ...process.env,
  NODE_ENV: 'test',
  APP_ENV: 'local',
  HASH_PEPPER: 'p'.repeat(40),
  FIELD_ENCRYPTION_KEY: `v1:${Buffer.alloc(32, 7).toString('base64')}`,
};

describe.skipIf(!url)('shared API stores (Postgres)', () => {
  let db: Database;
  const apps: FastifyInstance[] = [];
  const users: string[] = [];
  let calls = 0;
  let clock = Date.now();

  async function instance(over: Record<string, string> = {}): Promise<FastifyInstance> {
    const app = await buildApp({
      env: loadEnv({ ...env, ...over }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      rateLimitStore: (deps) => pgRateLimitStore(db, deps),
      idempotencyStore: ({ cipher }) =>
        pgIdempotencyStore(db, { cipher, ttlMs: IDEMPOTENCY_TTL_MS }),
      now: () => clock,
    });
    app.withTypeProvider<ZodTypeProvider>().post(
      '/test/notes',
      {
        preHandler: app.requireUser,
        config: { idempotent: true },
        schema: { body: z.object({ text: z.string() }) },
      },
      async (req, reply) => {
        calls += 1;
        return reply.code(201).send({ id: `note-${calls}`, text: req.body.text });
      },
    );
    apps.push(app);
    return app;
  }

  async function member(): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
      ${`9196${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(db);
    return id;
  }

  const post = (app: FastifyInstance, user: string, key: string, text: string) =>
    app.inject({
      method: 'POST',
      url: '/test/notes',
      headers: { authorization: `Bearer ${user}.t.t`, 'idempotency-key': key },
      payload: { text },
    });

  beforeAll(async () => {
    db = createDatabase(url!);
  });
  afterAll(async () => {
    for (const app of apps) await app.close();
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await db?.destroy();
  });

  it('replays a response stored by another instance, encrypted at rest', async () => {
    const [a, b] = [await instance(), await instance()];
    const user = await member();
    const key = randomUUID();

    const first = await post(a, user, key, 'private words');
    expect(first.statusCode, first.body).toBe(201);
    const again = await post(b, user, key, 'private words');
    expect(again.statusCode).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.json()).toEqual(first.json());
    expect(calls).toBe(1);
    // The same key for a different request, on either instance.
    expect((await post(b, user, key, 'other words')).json().code).toBe('idempotency.key_reused');

    const row = (
      await sql<{ body_enc: Buffer; request_hash: string }>`select body_enc, request_hash
        from private.idempotency_keys where user_id = ${user}::uuid and key = ${key}::uuid`.execute(
        db,
      )
    ).rows[0]!;
    expect(row.body_enc.toString('latin1')).not.toContain('private words');
    expect(row.request_hash).toMatch(/^[0-9a-f]{64}$/);

    // Another member's same key is their own.
    const other = await member();
    expect((await post(b, other, key, 'private words')).headers['idempotent-replayed']).toBe(
      undefined,
    );
    expect(calls).toBe(2);

    // Past the TTL the key can be claimed again.
    clock += IDEMPOTENCY_TTL_MS + 1;
    const later = await post(a, user, key, 'later words');
    expect(later.statusCode).toBe(201);
    expect(later.json().text).toBe('later words');
    clock -= IDEMPOTENCY_TTL_MS + 1;
  });

  it('runs a request again a minute after one that never finished, on another instance', async () => {
    const a = await instance();
    const user = await member();
    const key = randomUUID();
    const scope = `${user}:${key}`;
    expect((await post(a, user, key, 'crash')).statusCode).toBe(201);
    // As a crash leaves it: claimed, never answered.
    await sql`update private.idempotency_keys set status_code = null, content_type = null, body_enc = null
      where user_id = ${user}::uuid and key = ${key}::uuid`.execute(db);
    const before = calls;
    const claimedAt = clock;
    try {
      clock += IDEMPOTENCY_IN_FLIGHT_MS - 1;
      expect((await post(a, user, key, 'crash')).json().code).toBe('conflict');
      expect(calls).toBe(before);
      clock += 1;
      // Not for another request with the same key.
      expect((await post(a, user, key, 'other')).json().code).toBe('idempotency.key_reused');

      // Taken over: the first request's late answer or release does not touch the new claim.
      const store = pgIdempotencyStore(db, {
        cipher: createFieldCipher(parseFieldKey(env.FIELD_ENCRYPTION_KEY)),
        ttlMs: IDEMPOTENCY_TTL_MS,
      });
      const again = await post(await instance(), user, key, 'crash');
      expect(again.statusCode, again.body).toBe(201);
      expect(calls).toBe(before + 1);
      await sql`update private.idempotency_keys set status_code = null, content_type = null, body_enc = null
        where user_id = ${user}::uuid and key = ${key}::uuid`.execute(db);
      await store.complete(scope, claimedAt, {
        statusCode: 201,
        contentType: undefined,
        body: 'x',
      });
      await store.release(scope, claimedAt);
      const left = await sql<{ status_code: number | null }>`select status_code
        from private.idempotency_keys where user_id = ${user}::uuid and key = ${key}::uuid`.execute(
        db,
      );
      expect(left.rows).toEqual([{ status_code: null }]);
      await store.release(scope, clock);
      const gone = await sql`select 1 from private.idempotency_keys
        where user_id = ${user}::uuid and key = ${key}::uuid`.execute(db);
      expect(gone.rows).toHaveLength(0);
    } finally {
      clock = claimedAt;
    }
  });

  it('runs a request again when its stored response was sealed with another key', async () => {
    const a = await instance();
    const rotated = await instance({
      FIELD_ENCRYPTION_KEY: `v1:${Buffer.alloc(32, 9).toString('base64')}`,
    });
    const user = await member();
    const key = randomUUID();
    const before = calls;
    expect((await post(a, user, key, 'note')).statusCode).toBe(201);
    const again = await post(rotated, user, key, 'note');
    expect(again.statusCode, again.body).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe(undefined);
    expect(calls).toBe(before + 2);
    // Now stored under the new key, it replays there.
    expect((await post(rotated, user, key, 'note')).headers['idempotent-replayed']).toBe('true');
  });

  it('counts one per-user bucket across instances, storing only its hash', async () => {
    // A fresh window so earlier tests' hits do not count.
    clock = Math.ceil(Date.now() / 60_000) * 60_000 + 120_000;
    const [a, b] = [await instance(), await instance()];
    const user = await member();
    const limit = RATE_LIMITS.perUser.limit;
    const hit = (app: FastifyInstance) =>
      app.inject({
        method: 'GET',
        url: '/v1/config',
        headers: { authorization: `Bearer ${user}.t.t` },
      });

    for (let i = 0; i < limit; i++) {
      const res = await hit(i % 2 ? a : b);
      expect(res.statusCode, res.body).toBe(200);
    }
    const over = await hit(a);
    expect(over.statusCode).toBe(429);
    expect(over.json().code).toBe('rate_limited');
    expect((await hit(b)).statusCode).toBe(429);

    const buckets = (
      await sql<{ bucket: Buffer; count: number }>`select bucket, count from private.rate_limits
        where window_start = to_timestamp(${clock / 1000}::double precision)`.execute(db)
    ).rows;
    expect(buckets.some((r) => r.count === limit + 2)).toBe(true);
    for (const r of buckets) {
      expect(r.bucket).toHaveLength(32);
      expect(r.bucket.toString('latin1')).not.toContain(user);
    }
  });

  it('counts in memory while Postgres is out of reach', async () => {
    const errors: string[] = [];
    // Nothing listens on port 1.
    const broken = createDatabase('postgresql://nobody:nothing@127.0.0.1:1/none');
    const store = pgRateLimitStore(broken, {
      hash: () => Buffer.alloc(32),
      onError: (err) => errors.push(err.message),
    });
    expect(await store.hit('b', 1000, 0)).toEqual({ count: 1, resetAt: 1000 });
    expect(await store.hit('b', 1000, 10)).toEqual({ count: 2, resetAt: 1000 });
    expect(errors).toHaveLength(2);
    await broken.destroy();
  });
});

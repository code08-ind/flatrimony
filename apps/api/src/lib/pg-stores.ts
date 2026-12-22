/**
 * Postgres-backed rate-limit and idempotency stores (docs/04 §6.9, migration 0050): every API
 * instance counts the same buckets and replays the same responses, so a retry that reaches another
 * Cloud Run instance is still answered once.
 *
 * Bucket names hold an IP address or a user id, so only their HMAC (HASH_PEPPER) is stored; stored
 * response bodies are encrypted with the field cipher, bound to their user and key. The worker
 * deletes spent counters and day-old responses (`api.purge-stores`).
 */
import { sql } from 'kysely';
import type { FieldCipher } from '@flatrimony/field-crypto';
import { IDEMPOTENCY_IN_FLIGHT_MS } from '@flatrimony/shared';
import type { Database } from './db.js';
import {
  memoryRateLimitStore,
  type IdempotencyRecord,
  type IdempotencyStore,
  type RateLimitStore,
} from './stores.js';

export interface PgRateLimitDeps {
  /** HMAC of a bucket name (32 bytes). */
  hash: (bucket: string) => Buffer;
  /**
   * Counts here when Postgres cannot (per instance, like before): a database blip must not turn
   * every request into an error. `onError` is told, without the bucket.
   */
  fallback?: RateLimitStore;
  onError?: (err: Error) => void;
}

export function pgRateLimitStore(db: Database, deps: PgRateLimitDeps): RateLimitStore {
  const fallback = deps.fallback ?? memoryRateLimitStore();
  return {
    async hit(bucket, windowMs, now) {
      const windowStart = now - (now % windowMs);
      const resetAt = windowStart + windowMs;
      try {
        const { rows } = await sql<{ count: number }>`
          insert into private.rate_limits (bucket, window_start, window_end, count)
          values (${deps.hash(bucket)}, to_timestamp(${windowStart / 1000}::double precision),
                  to_timestamp(${resetAt / 1000}::double precision), 1)
          on conflict (bucket, window_start)
          do update set count = private.rate_limits.count + 1
          returning count`.execute(db);
        return { count: Number(rows[0]!.count), resetAt };
      } catch (err) {
        deps.onError?.(err as Error);
        return fallback.hit(bucket, windowMs, now);
      }
    },
  };
}

/** `${userId}:${key}`, as the idempotency plugin builds it. */
function splitScope(scope: string): { userId: string; key: string } {
  const at = scope.lastIndexOf(':');
  if (at <= 0) throw new Error('An idempotency scope is user:key');
  return { userId: scope.slice(0, at), key: scope.slice(at + 1) };
}

interface Row {
  request_hash: string;
  status_code: number | null;
  content_type: string | null;
  body_enc: Buffer | null;
  created_ms: number | string;
}

export function pgIdempotencyStore(
  db: Database,
  deps: { cipher: FieldCipher; ttlMs: number },
): IdempotencyStore {
  const context = (scope: string) => `idempotency:${scope}`;

  /** The claim made at `claimedAt`, not a later one that took the key over. */
  const isClaim = (claimedAt: number) =>
    sql`round(extract(epoch from created_at) * 1000) = ${claimedAt}::bigint`;

  async function claim(userId: string, key: string, requestHash: string, now: number) {
    // A new key; one whose earlier use is past the TTL (the purge may not have run yet); or the same
    // request again, long after a first try that never finished (the server crashed under it).
    const { rows } = await sql<{ claimed: number }>`
      insert into private.idempotency_keys (user_id, key, request_hash, created_at)
      values (${userId}::uuid, ${key}::uuid, ${requestHash},
              to_timestamp(${now / 1000}::double precision))
      on conflict (user_id, key) do update
        set request_hash = excluded.request_hash, created_at = excluded.created_at,
            status_code = null, content_type = null, body_enc = null
        where private.idempotency_keys.created_at
              <= excluded.created_at - make_interval(secs => ${deps.ttlMs / 1000}::double precision)
           or (private.idempotency_keys.status_code is null
               and private.idempotency_keys.request_hash = excluded.request_hash
               and private.idempotency_keys.created_at
                   <= excluded.created_at
                      - make_interval(secs => ${IDEMPOTENCY_IN_FLIGHT_MS / 1000}::double precision))
      returning 1 as claimed`.execute(db);
    return rows.length > 0;
  }

  return {
    async begin(scope, requestHash, now) {
      const { userId, key } = splitScope(scope);
      // Twice at most: a key released between our insert and our read is claimable again.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (await claim(userId, key, requestHash, now)) return null;
        const { rows } = await sql<Row>`
          select request_hash, status_code, content_type, body_enc,
                 extract(epoch from created_at) * 1000 as created_ms
            from private.idempotency_keys
           where user_id = ${userId}::uuid and key = ${key}::uuid`.execute(db);
        const row = rows[0];
        if (!row) continue;
        const createdAt = Math.round(Number(row.created_ms));
        if (row.status_code === null || row.body_enc === null)
          return { state: 'in_flight', requestHash: row.request_hash, createdAt };
        let body: string;
        try {
          body = deps.cipher.decrypt(row.body_enc, context(scope));
        } catch {
          // Stored under another key (a rotation, or a local restart's throwaway key): it cannot
          // be replayed, so it is dropped and the request runs as new rather than failing for a day.
          await sql`
            delete from private.idempotency_keys
             where user_id = ${userId}::uuid and key = ${key}::uuid and status_code is not null`.execute(
            db,
          );
          continue;
        }
        const record: IdempotencyRecord = {
          state: 'done',
          requestHash: row.request_hash,
          createdAt,
          response: {
            statusCode: row.status_code,
            contentType: row.content_type ?? undefined,
            body,
          },
        };
        return record;
      }
      throw new Error('The idempotency key could not be claimed or read');
    },
    async complete(scope, claimedAt, response) {
      const { userId, key } = splitScope(scope);
      await sql`
        update private.idempotency_keys
           set status_code = ${response.statusCode},
               content_type = ${response.contentType ?? null},
               body_enc = ${deps.cipher.encrypt(response.body, context(scope))}
         where user_id = ${userId}::uuid and key = ${key}::uuid and status_code is null
           and ${isClaim(claimedAt)}`.execute(db);
    },
    async release(scope, claimedAt) {
      const { userId, key } = splitScope(scope);
      await sql`
        delete from private.idempotency_keys
         where user_id = ${userId}::uuid and key = ${key}::uuid and status_code is null
           and ${isClaim(claimedAt)}`.execute(db);
    },
  };
}

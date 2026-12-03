/**
 * Privacy jobs on Postgres (T6.5; FR-PRIV-01, 02; docs/04 §12) with an in-memory object store:
 * an export holds the member's own data and photos and never another member's messages or the
 * encrypted and hashed fields, and it notifies them; the purge removes their files and the account
 * (the audit log keeps a line), but leaves a restored account alone; exports expire after 7 days;
 * passed swipes go after 90 days and deck caches after a day. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import type { Job } from '../../src/queue.js';
import type { AnyJobDefinition, JobDefinition } from '../../src/runner.js';
import type { ObjectStore } from '../../src/storage.js';
import {
  deckCacheRetention,
  exportExpiry,
  exportJob,
  purgeJob,
  swipeRetention,
} from '../../src/tasks/privacy.js';

const URL = process.env.DATABASE_URL;

/** Buckets in memory: bucket → key → bytes. */
function memoryStore() {
  const buckets = new Map<string, Map<string, Buffer>>();
  const b = (name: string) => buckets.get(name) ?? buckets.set(name, new Map()).get(name)!;
  const store: ObjectStore = {
    async download(bucket, key) {
      return b(bucket).get(key) ?? null;
    },
    async upload(bucket, key, data) {
      b(bucket).set(key, data);
    },
    async remove(bucket, keys) {
      for (const k of keys) b(bucket).delete(k);
    },
    async list(bucket, prefix) {
      return [...b(bucket).keys()].filter((k) => k.startsWith(`${prefix}/`));
    },
  };
  return { store, b };
}

describe.skipIf(!URL)('privacy jobs (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  /** Runs a registry job with a payload, as the runner does once the payload has parsed. */
  const runJob = (def: AnyJobDefinition, payload: unknown) =>
    (def as unknown as JobDefinition<unknown>).run(payload, ctx());
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
    job: { id: '1', kind: 'test', payload: {}, attempts: 1, maxAttempts: 5 } as Job,
  });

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

  beforeAll(() => {
    db = createDatabase(URL!);
  });
  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id = any(${users}::uuid[])`.execute(db);
    await db?.destroy();
  });

  it("an export holds the member's own data and photos, never another's, and notifies them", async () => {
    const asha = await member('Asha');
    const rohan = await member('Rohan');
    const [a, b] = asha < rohan ? [asha, rohan] : [rohan, asha];
    const matchId = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
      values (${matchId}, ${a}, ${b}, 'person', 80, '{"secret":"breakdown"}'::jsonb, 'chatting')`.execute(
      db,
    );
    await sql`insert into public.messages (match_id, sender_id, body, client_id) values
      (${matchId}, ${asha}, 'Mine: hello', gen_random_uuid()),
      (${matchId}, ${rohan}, 'His: never exported', gen_random_uuid())`.execute(db);
    await sql`insert into public.trusted_contacts (user_id, name, phone_enc, phone_last4)
      values (${asha}, 'Priya', ${Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 7)])}, '3210')`.execute(
      db,
    );
    const photoKey = `${asha}/${randomUUID()}.webp`;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.profile_photos (user_id, storage_path, position)
        values (${asha}, ${photoKey}, 0)`.execute(tx);
    });
    const { store, b: bucket } = memoryStore();
    await store.upload('profile-photos', photoKey, Buffer.from('webp-bytes'), 'image/webp');

    const exportId = (
      await sql<{
        id: string;
      }>`insert into private.data_exports (user_id) values (${asha}) returning id`.execute(db)
    ).rows[0]!.id;
    await runJob(exportJob(store), { exportId });

    const row = (
      await sql<{ status: string; files: { path: string; kind: string }[]; days: number }>`
        select status, files, extract(day from expires_at - ready_at)::int as days
          from private.data_exports where id = ${exportId}`.execute(db)
    ).rows[0]!;
    expect(row.status).toBe('ready');
    expect(row.days).toBe(7);
    expect(row.files.map((f) => f.kind)).toEqual(['data', 'photo']);
    expect(bucket('data-exports').get(row.files[1]!.path)?.toString()).toBe('webp-bytes');
    const json = JSON.parse(
      bucket('data-exports').get(`${asha}/${exportId}/data.json`)!.toString(),
    ) as Record<string, unknown[]>;
    expect((json.profile![0] as { display_name: string }).display_name).toBe('Asha');
    const text = JSON.stringify(json);
    expect(text).toContain('Mine: hello');
    expect(text).not.toContain('His: never exported');
    expect(text).not.toContain('phone_enc');
    expect(text).toContain('3210');
    expect(text).not.toContain('secret');
    const told = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${asha} and type = 'account.export_ready'`.execute(db);
    expect(told.rows[0]!.n).toBe(1);

    // After 7 days the files go.
    await sql`update private.data_exports set ready_at = now() - interval '8 days',
      expires_at = now() - interval '1 day' where id = ${exportId}`.execute(db);
    await exportExpiry(store).run(ctx());
    expect([...bucket('data-exports').keys()].filter((k) => k.startsWith(asha))).toEqual([]);
    const after = await sql<{
      status: string;
    }>`select status from private.data_exports where id = ${exportId}`.execute(db);
    expect(after.rows[0]!.status).toBe('expired');
  });

  it('the purge removes the files and the account; a restored account is left alone', async () => {
    const gone = await member('Gone');
    const kept = await member('Kept');
    const { store, b: bucket } = memoryStore();
    await store.upload('profile-photos', `${gone}/a.webp`, Buffer.from('x'), 'image/webp');
    await store.upload(
      'data-exports',
      `${gone}/e/data.json`,
      Buffer.from('{}'),
      'application/json',
    );
    await store.upload('profile-photos', `${kept}/b.webp`, Buffer.from('y'), 'image/webp');
    await sql`update public.profiles set deleted_at = now() - interval '30 days' where id = ${gone}`.execute(
      db,
    );

    await runJob(purgeJob(store), { userId: gone });
    await runJob(purgeJob(store), { userId: kept });

    const left = await sql<{
      id: string;
    }>`select id from auth.users where id in (${gone}, ${kept})`.execute(db);
    expect(left.rows.map((r) => r.id)).toEqual([kept]);
    expect([...bucket('profile-photos').keys()]).toEqual([`${kept}/b.webp`]);
    expect([...bucket('data-exports').keys()]).toEqual([]);
    const audit = await sql<{ n: number }>`select count(*)::int as n from private.audit_log
      where action = 'account.purged' and target_id = ${gone}`.execute(db);
    expect(audit.rows[0]!.n).toBe(1);
  });

  it('passed swipes go after 90 days, likes stay; deck caches go after a day', async () => {
    const x = await member('X');
    const y = await member('Y');
    const z = await member('Z');
    await sql`insert into public.swipes (swiper_id, target_id, action, created_at) values
      (${x}, ${y}, 'pass', now() - interval '91 days'),
      (${x}, ${z}, 'like', now() - interval '200 days')`.execute(db);
    await sql`insert into public.deck_cache (user_id, mode, items, params_hash, computed_at)
      values (${x}, 'people', '[]'::jsonb, 'test', now() - interval '25 hours')`.execute(db);
    await swipeRetention().run(ctx());
    await deckCacheRetention().run(ctx());
    const swipes = await sql<{
      action: string;
    }>`select action::text from public.swipes where swiper_id = ${x}`.execute(db);
    expect(swipes.rows).toEqual([{ action: 'like' }]);
    const decks = await sql<{
      n: number;
    }>`select count(*)::int as n from public.deck_cache where user_id = ${x}`.execute(db);
    expect(decks.rows[0]!.n).toBe(0);
  });
});

/**
 * Privacy jobs on Postgres (T6.5; FR-PRIV-01, 02; docs/04 §12) with an in-memory object store:
 * an export holds the member's own data and photos and never another member's messages or the
 * encrypted and hashed fields, and it notifies them; the purge removes their files and the account
 * (the audit log keeps a line), but leaves a restored account alone; exports expire after 7 days;
 * passed swipes go after 90 days and deck caches after a day. Skipped without DATABASE_URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import type { Job } from '../../src/queue.js';
import type { AnyJobDefinition, JobDefinition } from '../../src/runner.js';
import type { ObjectStore } from '../../src/storage.js';
import {
  NOT_EXPORTED,
  SECTIONS,
  deckCacheRetention,
  exportExpiry,
  exportJob,
  purgeJob,
  swipeRetention,
  homeChatRetention,
  cardImpressionRetention,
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
      if (bucket.startsWith('r2-')) throw new Error(`no such bucket: ${bucket}`);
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
  const runJob = (def: AnyJobDefinition, payload: unknown, attempts = 1) =>
    (def as unknown as JobDefinition<unknown>).run(payload, ctx(attempts));
  const ctx = (attempts = 1) => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
    job: { id: '1', kind: 'test', payload: {}, attempts, maxAttempts: 5 } as Job,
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
    await sql`insert into public.trusted_contacts (user_id, name, email_enc, email_hint)
      values (${asha}, 'Priya', ${Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 7)])}, 'p…@example.com')`.execute(
      db,
    );
    // Number shared, house-rules answers and a "still interested?" answer: hers and his.
    await sql`insert into public.contact_shares (match_id, user_id) values (${matchId}, ${asha})`.execute(
      db,
    );
    await sql`insert into public.match_decisions (match_id, user_id, still_interested)
      values (${matchId}, ${asha}, true), (${matchId}, ${rohan}, false)`.execute(db);
    await sql`insert into private.house_rules_answers (match_id, user_id, answers) values
      (${matchId}, ${asha}, '{"guests":"her-answer"}'::jsonb),
      (${matchId}, ${rohan}, '{"guests":"his-answer"}'::jsonb)`.execute(db);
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
    expect(text).not.toContain('email_enc');
    expect(text).toContain('p…@example.com');
    expect(text).not.toContain('secret');
    expect(json.numberShares).toEqual([expect.objectContaining({ match_id: matchId })]);
    expect(json.matchDecisions).toEqual([
      expect.objectContaining({ match_id: matchId, still_interested: true }),
    ]);
    expect(text).toContain('her-answer');
    expect(text).not.toContain('his-answer');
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

  it('every table that points at a member is exported or left out with a reason', async () => {
    const { rows } = await sql<{ t: string }>`
      select distinct n.nspname || '.' || c.relname as t
        from pg_constraint co
        join pg_class c on c.oid = co.conrelid
        join pg_namespace n on n.oid = c.relnamespace
       where co.contype = 'f'
         and co.confrelid in ('public.profiles'::regclass, 'auth.users'::regclass)
         and n.nspname in ('public', 'private')`.execute(db);
    const covered = new Set([...SECTIONS.map((s) => s.table), ...Object.keys(NOT_EXPORTED)]);
    expect(
      rows
        .map((r) => r.t)
        .filter((t) => !covered.has(t))
        .sort(),
    ).toEqual([]);
    expect(SECTIONS.filter((s) => s.table in NOT_EXPORTED).map((s) => s.table)).toEqual([]);
  });

  it('every column of an exported table is either kept or left out on purpose', async () => {
    for (const s of SECTIONS) {
      const [schema, table] = s.table.split('.');
      const { rows } = await sql<{ column_name: string }>`select column_name::text
        from information_schema.columns where table_schema = ${schema} and table_name = ${table}`.execute(
        db,
      );
      const known = new Set([...s.keep, ...s.omit]);
      expect(
        rows.map((r) => r.column_name).filter((c) => !known.has(c)),
        `unclassified columns of ${s.table}`,
      ).toEqual([]);
      expect(s.keep.filter((c) => s.omit.includes(c))).toEqual([]);
    }
  });

  it('an export that runs out of attempts fails, so the member can ask again', async () => {
    const asha = await member('Asha F');
    const photoKey = `${asha}/${randomUUID()}.webp`;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.profile_photos (user_id, storage_path, position)
        values (${asha}, ${photoKey}, 0)`.execute(tx);
    });
    const { store, b: bucket } = memoryStore();
    await store.upload('profile-photos', photoKey, Buffer.from('x'), 'image/webp');
    // The photo copy fails after data.json went up.
    const broken: ObjectStore = {
      ...store,
      async download() {
        throw new Error('storage down');
      },
    };
    const exportId = (
      await sql<{
        id: string;
      }>`insert into private.data_exports (user_id) values (${asha}) returning id`.execute(db)
    ).rows[0]!.id;
    await expect(runJob(exportJob(broken), { exportId }, 1)).rejects.toThrow('storage down');
    await expect(runJob(exportJob(broken), { exportId }, 5)).resolves.toBeUndefined();
    const row = await sql<{
      status: string;
    }>`select status from private.data_exports where id = ${exportId}`.execute(db);
    expect(row.rows[0]!.status).toBe('failed');
    expect([...bucket('data-exports').keys()].filter((k) => k.includes(exportId))).toEqual([]);

    // A request whose job never ran fails after a day.
    const lost = (
      await sql<{
        id: string;
      }>`insert into private.data_exports (user_id, created_at) values (${asha}, now() - interval '25 hours') returning id`.execute(
        db,
      )
    ).rows[0]!.id;
    await exportExpiry(store).run(ctx());
    const l = await sql<{
      status: string;
    }>`select status from private.data_exports where id = ${lost}`.execute(db);
    expect(l.rows[0]!.status).toBe('failed');
  });

  it('the purge of a member with listings, chats, reports and actions completes', async () => {
    const gone = await member('Gone Full');
    const other = await member('Other');
    const [a, b] = gone < other ? [gone, other] : [other, gone];
    const room = randomUUID();
    const photoKey = `${room}/${randomUUID()}.webp`;
    const videoKey = `${room}/${randomUUID()}.mp4`;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type, furnishing,
          available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr,
          published_at, last_confirmed_at, expires_at)
        values (${room}, ${gone}, 'active', 'Room near Cyber Hub', (select min(id) from ref.areas),
          extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
          '2026-12-15', 3, 2, 18000, 36000, now(), now(), now() + interval '7 days')`.execute(tx);
      await sql`insert into public.listing_media
          (listing_id, kind, storage_bucket, storage_key, sha256, position, duration_s, recorded_in_app, captured_at, integrity_verdict)
        values (${room}, 'photo', 'listing-photos', ${photoKey}, ${randomBytes(32)}, 0, null, false, null, null),
               (${room}, 'walkthrough_video', 'r2-walkthroughs', ${videoKey}, ${randomBytes(32)}, 0, 45, true, now(), 'meets_device_integrity')`.execute(
        tx,
      );
    });
    const matchId = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
      values (${matchId}, ${a}, ${b}, 'person', 80, '{}'::jsonb, 'chatting')`.execute(db);
    await sql`insert into public.messages (match_id, sender_id, body, client_id)
      values (${matchId}, ${gone}, 'hello', gen_random_uuid())`.execute(db);
    // What once stopped a purge: a locked move-in log, a filled replacement and an unpaid boost.
    const stay = randomUUID();
    const log = randomUUID();
    await sql`insert into public.stays (id, status, started_on, activated_at)
      values (${stay}, 'active', current_date - 30, now())`.execute(db);
    await sql`insert into public.move_in_logs (id, stay_id, created_by) values (${log}, ${stay}, ${gone})`.execute(
      db,
    );
    await sql`insert into public.move_in_log_items (log_id, added_by, room_label, storage_key, sha256, taken_at)
      values (${log}, ${gone}, 'Kitchen', ${`${log}/a.webp`}, ${randomBytes(32)}, now())`.execute(
      db,
    );
    await sql`update public.move_in_logs set locked_at = now(), content_hash = ${randomBytes(32)}
      where id = ${log}`.execute(db);
    await sql`insert into public.replacement_requests
        (stay_id, leaving_user, move_out_on, status, accepted_candidate, decided_at)
      values (${stay}, ${other}, current_date, 'filled', ${gone}, now())`.execute(db);
    await sql`insert into public.purchases (user_id, product, listing_id, amount_paise, provider, provider_order_id, idempotency_key)
      values (${gone}, 'listing_boost_7d', ${room}, 4900, 'mock', ${`order_${room}`}, gen_random_uuid())`.execute(
      db,
    );
    await sql`insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason, priority)
      values (${other}, 'user', ${gone}, ${gone}, 'spam', 3)`.execute(db);
    await sql`insert into private.moderation_actions (target_user, action, reason, actor_role)
      values (${gone}, 'warn', 'test', 'system')`.execute(db);
    await sql`insert into private.data_exports (user_id) values (${gone})`.execute(db);
    await sql`update public.profiles set deleted_at = now() - interval '30 days' where id = ${gone}`.execute(
      db,
    );
    const { store, b: bucket } = memoryStore();
    await store.upload('listing-photos', photoKey, Buffer.from('p'), 'image/webp');
    await store.upload('chat-images', `${matchId}/c.webp`, Buffer.from('c'), 'image/webp');
    await store.upload('chat-images', `${randomUUID()}/d.webp`, Buffer.from('d'), 'image/webp');

    await runJob(purgeJob(store), { userId: gone });

    const left = await sql<{ users: number; reports: number; actions: number; message: number }>`
      select (select count(*)::int from auth.users where id = ${gone}) as users,
             (select count(*)::int from public.reports where reporter_id = ${other} and target_user_id is null) as reports,
             (select count(*)::int from private.moderation_actions where target_user is null and reason = 'test') as actions,
             (select count(*)::int from public.messages where match_id = ${matchId}) as message`.execute(
      db,
    );
    expect(left.rows[0]).toMatchObject({ users: 0, reports: 1 });
    expect(left.rows[0]!.actions).toBeGreaterThanOrEqual(1);
    expect([...bucket('listing-photos').keys()]).toEqual([]);
    expect(bucket('chat-images').size).toBe(1);
    const home = await sql<{ items: number; filled: number; unpaid: number }>`
      select (select count(*)::int from public.move_in_log_items where log_id = ${log} and added_by is null) as items,
             (select count(*)::int from public.replacement_requests where stay_id = ${stay} and accepted_candidate is null) as filled,
             (select count(*)::int from public.purchases where provider_order_id = ${`order_${room}`} and status = 'created') as unpaid`.execute(
      db,
    );
    expect(home.rows[0]).toEqual({ items: 1, filled: 1, unpaid: 0 });
    await sql`delete from public.stays where id = ${stay}`.execute(db);
    await sql`delete from public.purchases where provider_order_id = ${`order_${room}`}`.execute(
      db,
    );
    const audit = await sql<{
      metadata: { videosLeft?: number };
    }>`select metadata from private.audit_log
      where action = 'account.purged' and target_id = ${gone}`.execute(db);
    expect(audit.rows[0]!.metadata.videosLeft).toBe(1);
  });

  it('with R2 set up, the purge removes the walkthrough videos there too', async () => {
    const gone = await member('Gone');
    const room = randomUUID();
    const videoKey = `${room}/${randomUUID()}.mp4`;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type,
          furnishing, available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr)
        values (${room}, ${gone}, 'draft', 'Sunny room near Cyber Hub', (select min(id) from ref.areas),
          extensions.st_point(77.08, 28.49)::extensions.geography, 2, 'private', 'semi_furnished', current_date, 2, 1, 15000, 30000)`.execute(
        tx,
      );
      await sql`insert into public.listing_media (listing_id, kind, storage_bucket, storage_key, sha256, position, duration_s, recorded_in_app, captured_at, integrity_verdict)
        values (${room}, 'walkthrough_video', 'r2-walkthroughs', ${videoKey}, ${randomBytes(32)}, 0, 45, true, now(), 'meets_device_integrity')`.execute(
        tx,
      );
    });
    await sql`update public.profiles set deleted_at = now() - interval '30 days' where id = ${gone}`.execute(
      db,
    );
    const removed: string[] = [];
    let down = true;
    const videos = {
      async remove(keys: string[]) {
        if (down) throw new Error('video storage DELETE 503');
        removed.push(...keys);
      },
    };
    const { store } = memoryStore();
    // Storage down: the account waits for the retry, so the video is never forgotten.
    await expect(runJob(purgeJob(store, videos), { userId: gone })).rejects.toThrow('503');
    const there = await sql`select 1 from auth.users where id = ${gone}`.execute(db);
    expect(there.rows).toHaveLength(1);
    down = false;
    await runJob(purgeJob(store, videos), { userId: gone });
    expect(removed).toEqual([videoKey]);
    const audit = await sql<{ metadata: object }>`select metadata from private.audit_log
      where action = 'account.purged' and target_id = ${gone}`.execute(db);
    expect(audit.rows[0]!.metadata).not.toHaveProperty('videosLeft');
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

  it('card impressions go after 14 days', async () => {
    const x = await member('X');
    const y = await member('Y');
    const z = await member('Z');
    await sql`insert into private.card_impressions (target_id, viewer_id, seen_at) values
      (${y}, ${x}, now() - interval '15 days'), (${z}, ${x}, now() - interval '13 days')`.execute(
      db,
    );
    await cardImpressionRetention().run(ctx());
    const left = await sql<{
      target_id: string;
    }>`select target_id from private.card_impressions where viewer_id = ${x}`.execute(db);
    expect(left.rows).toEqual([{ target_id: z }]);
  });

  it('a home chat goes 12 months after its stay ended (FR-CHAT-10)', async () => {
    const x = await member('X');
    const stayAt = async (endedDaysAgo: number) =>
      (
        await sql<{
          id: string;
        }>`insert into public.stays (status, started_on, ended_on, activated_at)
          values ('ended', current_date - ${endedDaysAgo + 100}::int, current_date - ${endedDaysAgo}::int,
                  now() - make_interval(days => ${endedDaysAgo + 100}::int))
          returning id`.execute(db)
      ).rows[0]!.id;
    const old = await stayAt(400);
    const recent = await stayAt(30);
    for (const s of [old, recent])
      await sql`insert into public.stay_messages (stay_id, sender_id, body, client_id)
        values (${s}, ${x}, 'See you', gen_random_uuid())`.execute(db);
    await homeChatRetention().run(ctx());
    const left = await sql<{ stay_id: string }>`select stay_id from public.stay_messages
      where stay_id in (${old}, ${recent})`.execute(db);
    expect(left.rows).toEqual([{ stay_id: recent }]);
    await sql`delete from public.stays where id in (${old}, ${recent})`.execute(db);
  });
});

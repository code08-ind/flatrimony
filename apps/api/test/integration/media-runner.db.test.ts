/**
 * The API's media runner on Postgres (T1.14; docs/04 §15.46): one claim per row even with two
 * runners, retries after a passing failure and gives up after 3 tries, a refused image ends at once,
 * a stopped instance's lock is released, finished rows go after a day. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/lib/db.js';
import {
  createMediaRunner,
  MEDIA_LIMITS,
  type MediaJob,
  type MediaUploadRow,
} from '../../src/lib/media-runner.js';
import {
  finalPhotoKey,
  pgMediaUploads,
  UploadConflict,
} from '../../src/modules/me/media-uploads.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('media runner (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  const noop = () => {};
  const log = { info: noop, warn: noop, error: noop } as unknown as FastifyBaseLogger;
  /** Only this suite's members: other suites share the database (and the queue). */
  const onlyUsers = () => users;

  async function member(): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9197${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent) values (${id}, 'M', 'need_room')`.execute(
        tx,
      );
    });
    return id;
  }
  const queue = async (user: string) =>
    pgMediaUploads(db).queue(user, {
      uploadKey: `${user}/uploads/${randomUUID()}`,
      finalKey: finalPhotoKey(user),
      position: 0,
    });
  const row = async (id: string) =>
    (
      await sql<{
        status: string;
        error_code: string | null;
        attempts: number;
        locked_at: Date | null;
        run_after: Date;
      }>`select status, error_code, attempts, locked_at, run_after from private.media_uploads where id = ${id}`.execute(
        db,
      )
    ).rows[0]!;
  beforeAll(() => {
    db = createDatabase(url!);
  });
  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await db?.destroy();
  });

  it('two runners never take the same upload; done is recorded', async () => {
    const user = await member();
    const ids = [await queue(user), await queue(user), await queue(user)];
    const seen: string[] = [];
    const job: MediaJob = async (r: MediaUploadRow) => {
      seen.push(r.id);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { status: 'done' };
    };
    const a = createMediaRunner({ db, jobs: { profile_photo: job }, log, onlyUsers });
    const b = createMediaRunner({ db, jobs: { profile_photo: job }, log, onlyUsers });
    await Promise.all([a.runOnce(), b.runOnce()]);
    expect([...seen].sort()).toEqual([...ids].sort());
    for (const id of ids) expect((await row(id)).status).toBe('done');
    expect(await pgMediaUploads(db).status(user, ids[0]!)).toMatchObject({ status: 'done' });
    // Someone else cannot read it.
    expect(await pgMediaUploads(db).status(randomUUID(), ids[0]!)).toBeNull();
  });

  it('a passing failure is retried with backoff, then gives up as processing_failed', async () => {
    const user = await member();
    const id = await queue(user);
    const runner = createMediaRunner({
      db,
      jobs: {
        profile_photo: async () => {
          throw new Error('storage down');
        },
      },
      log,
      onlyUsers,
    });
    await runner.runOnce();
    let r = await row(id);
    expect(r).toMatchObject({ status: 'processing', attempts: 1, locked_at: null });
    expect(r.run_after.getTime()).toBeGreaterThan(Date.now() + MEDIA_LIMITS.retryBaseMs - 2_000);
    for (let attempt = 2; attempt <= MEDIA_LIMITS.maxAttempts; attempt++) {
      await sql`update private.media_uploads set run_after = now() where id = ${id}`.execute(db);
      await runner.runOnce();
    }
    r = await row(id);
    expect(r).toMatchObject({
      status: 'failed',
      error_code: 'processing_failed',
      attempts: MEDIA_LIMITS.maxAttempts,
    });
  });

  it('a refused image fails at once; a stale lock is released; finished rows go after a day', async () => {
    const user = await member();
    const refused = await queue(user);
    const runner = createMediaRunner({
      db,
      jobs: { profile_photo: async () => ({ status: 'failed', code: 'not_an_image' }) },
      log,
      onlyUsers,
    });
    await runner.runOnce();
    expect(await row(refused)).toMatchObject({ status: 'failed', error_code: 'not_an_image' });

    // An instance stopped mid-photo 6 minutes ago: its lock is released.
    const stuck = await queue(user);

    await sql`update private.media_uploads set locked_at = now() - interval '6 minutes', run_after = now()
               where id = ${stuck}`.execute(db);
    await runner.housekeeping();
    expect((await row(stuck)).locked_at).toBeNull();

    await sql`update private.media_uploads set finished_at = now() - interval '25 hours'
               where id = ${refused}`.execute(db);
    await runner.housekeeping();
    expect(
      (await sql`select 1 from private.media_uploads where id = ${refused}`.execute(db)).rows,
    ).toHaveLength(0);
  });

  it('rows out of tries are not claimed again; housekeeping fails them; finishing clears details', async () => {
    const user = await member();
    const runs: string[] = [];
    const runner = createMediaRunner({
      db,
      jobs: {
        profile_photo: async (r) => {
          runs.push(r.id);
          return { status: 'done' };
        },
      },
      log,
      onlyUsers,
    });
    // An instance stopped during the last try: out of tries, lock stale, still processing.
    const spent = await queue(user);
    await sql`update private.media_uploads
                 set attempts = ${MEDIA_LIMITS.maxAttempts}, locked_at = now() - interval '6 minutes'
               where id = ${spent}`.execute(db);
    await runner.housekeeping();
    expect(await row(spent)).toMatchObject({
      status: 'failed',
      error_code: 'processing_failed',
      locked_at: null,
    });
    // One out of tries but not yet swept (a lock released a moment ago) is never claimed.
    const unswept = await queue(user);
    await sql`update private.media_uploads set attempts = ${MEDIA_LIMITS.maxAttempts}
               where id = ${unswept}`.execute(db);
    await runner.runOnce();
    expect(runs).not.toContain(unswept);
    expect(await row(unswept)).toMatchObject({
      status: 'processing',
      attempts: MEDIA_LIMITS.maxAttempts,
    });

    // A move-in row keeps what the member typed only while processing.
    const logId = randomUUID();
    const stayId = randomUUID();
    await sql`insert into public.stays (id, status, started_on, activated_at)
               values (${stayId}, 'active', current_date, now())`.execute(db);
    await sql`insert into public.move_in_logs (id, stay_id) values (${logId}, ${stayId})`.execute(
      db,
    );
    const moveIn = await pgMediaUploads(db).queueScoped(user, {
      uploadKey: `${logId}/uploads/${user}/${randomUUID()}`,
      finalKey: `${logId}/${randomUUID()}.webp`,
      moveInLogId: logId,
      details: {
        roomLabel: 'Kitchen',
        note: 'x',
        takenAt: new Date().toISOString(),
        location: null,
      },
    });
    const details = async () =>
      (
        await sql<{
          details: unknown;
        }>`select details from private.media_uploads where id = ${moveIn}`.execute(db)
      ).rows[0]!.details;
    expect(await details()).not.toBeNull();
    await createMediaRunner({
      db,
      jobs: { move_in_photo: async () => ({ status: 'done' }) },
      log,
      onlyUsers,
    }).runOnce();
    expect(await row(moveIn)).toMatchObject({ status: 'done' });
    expect(await details()).toBeNull();
    await sql`delete from public.stays where id = ${stayId}`.execute(db);
  });

  it("queueScoped: another member's key or message id is a conflict, not their upload", async () => {
    const [a, b] = [await member(), await member()];
    const matchId = randomUUID();
    const [x, y] = a < b ? [a, b] : [b, a];
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
      values (${matchId}, ${x}, ${y}, 'person', 80, '{}'::jsonb, 'chatting')`.execute(db);
    const repo = pgMediaUploads(db);
    const clientId = randomUUID();
    const key = `${matchId}/uploads/${a}/${randomUUID()}`;
    const up = (k: string, c: string) => ({
      uploadKey: k,
      finalKey: `${matchId}/${randomUUID()}.webp`,
      matchId,
      clientId: c,
    });
    const id = await repo.queueScoped(a, up(key, clientId));
    expect(await repo.queueScoped(a, up(key, clientId))).toBe(id);
    await expect(
      repo.queueScoped(b, up(`${matchId}/uploads/${b}/${randomUUID()}`, clientId)),
    ).rejects.toBeInstanceOf(UploadConflict);
    await expect(repo.queueScoped(a, up(key, randomUUID()))).rejects.toBeInstanceOf(UploadConflict);
    await sql`delete from public.matches where id = ${matchId}`.execute(db);
  });

  it('a runner leaves kinds it cannot process for one that can', async () => {
    const user = await member();
    const id = await queue(user); // a profile photo
    const listingsOnly = createMediaRunner({
      db,
      jobs: { listing_photo: async () => ({ status: 'done' }) },
      log,
      onlyUsers,
    });
    expect(await listingsOnly.runOnce()).toBe(0);
    expect(await row(id)).toMatchObject({ status: 'processing', attempts: 0, locked_at: null });
  });
});

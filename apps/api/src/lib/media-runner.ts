/**
 * Photo processing off the request path (T1.14 `media.process`; docs/04 §15.46): uploads waiting
 * in `private.media_uploads` are claimed with FOR UPDATE SKIP LOCKED (several API instances never
 * take the same one), handed to the job for their kind, and marked done or failed.
 *
 *   * A confirm `kick()`s the runner, so a photo is usually ready a second or two after the 202.
 *   * Every 30 seconds it also looks for work: retries, and rows an instance left locked when it
 *     stopped (a lock older than 5 minutes is released).
 *   * A job that throws is tried again after 10 s, then 20 s; after 3 tries it fails as
 *     `processing_failed`. A job returning `failed` (the image itself is the problem) ends at once.
 *   * A row that ran out of tries (an instance stopped during the last one) is failed by the sweep.
 *   * Finished rows are deleted a day later (the app polls for seconds, not days).
 *
 * The worker's 5-minute tick would leave a member waiting minutes for their photo; that is why the
 * API runs these. Logs carry ids, kinds and outcomes only.
 */
import { sql } from 'kysely';
import type { FastifyBaseLogger } from 'fastify';
import type { Database } from './db.js';

export type MediaKind = 'profile_photo' | 'listing_photo' | 'chat_photo' | 'move_in_photo';

export interface MediaUploadRow {
  id: string;
  userId: string;
  /** The listing of a listing photo; null otherwise. */
  listingId: string | null;
  /** The chat of a chat photo; null otherwise. */
  matchId: string | null;
  /** The move-in log of a move-in photo; null otherwise. */
  moveInLogId: string | null;
  /** A chat photo's message id from the app. */
  clientId: string | null;
  /** A move-in photo's room, note, time taken and place. */
  details: unknown;
  kind: MediaKind;
  uploadKey: string;
  finalKey: string;
  position: number;
  attempts: number;
}

export type MediaErrorCode =
  | 'unsupported_format'
  | 'not_an_image'
  | 'animated'
  | 'too_large'
  | 'upload_missing'
  | 'processing_failed'
  | 'listing_unavailable'
  | 'explicit_content'
  | 'not_allowed'
  | 'log_full';

/** `resultId`: what the job made (a chat message, a move-in log item), for the app's next read. */
export type MediaOutcome =
  { status: 'done'; resultId?: string } | { status: 'failed'; code: MediaErrorCode };
export type MediaJob = (row: MediaUploadRow) => Promise<MediaOutcome>;

export const MEDIA_LIMITS = {
  maxAttempts: 3,
  retryBaseMs: 10_000,
  sweepMs: 30_000,
  staleLockMinutes: 5,
  keepFinishedHours: 24,
  batch: 2,
} as const;

export interface MediaRunner {
  /** Looks for work now (after a confirm). Never throws; never waits. */
  kick(): void;
  /** One pass: claims and runs what is ready, until nothing is. Returns how many ran. */
  runOnce(): Promise<number>;
  /** Releases locks of stopped instances, fails rows out of tries and deletes rows finished over a day ago. */
  housekeeping(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

export function createMediaRunner(opts: {
  db: Database;
  jobs: Partial<Record<MediaKind, MediaJob>>;
  log: FastifyBaseLogger;
  sweepMs?: number;
  /**
   * Tests only: claim only these members' uploads (several suites share one database). Production
   * leaves it unset.
   */
  onlyUsers?: () => string[];
}): MediaRunner {
  const { db, jobs, log } = opts;
  // Only kinds this instance can process: another kind waits for an instance that can.
  const kinds = Object.keys(jobs) as MediaKind[];
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<number> | null = null;
  let again = false;
  let stopped = false;

  async function claim(): Promise<MediaUploadRow[]> {
    if (kinds.length === 0) return [];
    const users = opts.onlyUsers?.();
    const { rows } = await sql<{
      id: string;
      user_id: string;
      listing_id: string | null;
      match_id: string | null;
      move_in_log_id: string | null;
      client_id: string | null;
      details: unknown;
      kind: MediaKind;
      upload_key: string;
      final_key: string;
      position: number;
      attempts: number;
    }>`
      update private.media_uploads u
         set locked_at = now(), attempts = u.attempts + 1
       where u.id in (
         select id from private.media_uploads
          where status = 'processing' and locked_at is null and run_after <= now()
            and attempts < ${MEDIA_LIMITS.maxAttempts}
            and kind = any(${kinds}::text[])
            ${users ? sql`and user_id = any(${users}::uuid[])` : sql``}
          order by run_after
          for update skip locked
          limit ${MEDIA_LIMITS.batch})
      returning u.id, u.user_id, u.listing_id, u.match_id, u.move_in_log_id, u.client_id, u.details,
                u.kind, u.upload_key, u.final_key, u.position, u.attempts`.execute(db);
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      listingId: r.listing_id,
      matchId: r.match_id,
      moveInLogId: r.move_in_log_id,
      clientId: r.client_id,
      details: r.details,
      kind: r.kind,
      uploadKey: r.upload_key,
      finalKey: r.final_key,
      position: r.position,
      attempts: r.attempts,
    }));
  }

  const finish = (id: string, outcome: MediaOutcome) =>
    sql`update private.media_uploads
           set status = ${outcome.status},
               error_code = ${outcome.status === 'failed' ? outcome.code : null},
               result_id = ${outcome.status === 'done' ? (outcome.resultId ?? null) : null},
               details = null, finished_at = now(), locked_at = null
         where id = ${id} and status = 'processing'`.execute(db);

  async function runOne(row: MediaUploadRow) {
    const job = jobs[row.kind];
    let outcome: MediaOutcome;
    try {
      // A kind this instance cannot process (its storage is not configured) is no passing failure.
      outcome = job ? await job(row) : { status: 'failed', code: 'processing_failed' };
    } catch (err) {
      if (row.attempts < MEDIA_LIMITS.maxAttempts) {
        const delay = MEDIA_LIMITS.retryBaseMs * 2 ** (row.attempts - 1);
        await sql`update private.media_uploads
                     set locked_at = null,
                         run_after = now() + make_interval(secs => ${delay / 1000})
                   where id = ${row.id} and status = 'processing'`.execute(db);
        log.warn(
          { uploadId: row.id, kind: row.kind, attempt: row.attempts, err: (err as Error).name },
          'media upload will be retried',
        );
        return;
      }
      outcome = { status: 'failed', code: 'processing_failed' };
      log.error(
        { uploadId: row.id, kind: row.kind, attempt: row.attempts, err: (err as Error).name },
        'media upload gave up',
      );
    }
    await finish(row.id, outcome);
    log.info(
      {
        uploadId: row.id,
        kind: row.kind,
        status: outcome.status,
        ...(outcome.status === 'failed' ? { code: outcome.code } : {}),
      },
      'media upload processed',
    );
  }

  async function pass(): Promise<number> {
    let ran = 0;
    for (;;) {
      if (stopped) return ran;
      const batch = await claim();
      if (batch.length === 0) return ran;
      await Promise.all(batch.map(runOne));
      ran += batch.length;
    }
  }

  async function housekeeping() {
    // A row whose instance stopped mid-try: the lock is released, unless it was the last try.
    await sql`update private.media_uploads set locked_at = null
               where locked_at < now() - make_interval(mins => ${MEDIA_LIMITS.staleLockMinutes})
                 and status = 'processing'`.execute(db);
    // Out of tries (an instance stopped during the last one): failed, not left processing forever.
    await sql`update private.media_uploads
                 set status = 'failed', error_code = 'processing_failed', details = null,
                     finished_at = now(), locked_at = null
               where status = 'processing' and locked_at is null
                 and attempts >= ${MEDIA_LIMITS.maxAttempts}`.execute(db);
    await sql`delete from private.media_uploads
               where finished_at < now() - make_interval(hours => ${MEDIA_LIMITS.keepFinishedHours})`.execute(
      db,
    );
  }

  /** One pass at a time per instance; a kick during a pass runs another right after it. */
  function runOnce(): Promise<number> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let total = 0;
      do {
        again = false;
        total += await pass();
      } while (again && !stopped);
      return total;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    kick() {
      if (stopped) return;
      void runOnce().catch((err: unknown) =>
        log.error({ err: (err as Error).name }, 'media runner failed'),
      );
    },
    runOnce,
    housekeeping,
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => {
        void housekeeping()
          .then(() => runOnce())
          .catch((err: unknown) => log.error({ err: (err as Error).name }, 'media runner failed'));
      }, opts.sweepMs ?? MEDIA_LIMITS.sweepMs);
      timer.unref();
      this.kick();
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await running?.catch(() => 0);
    },
  };
}

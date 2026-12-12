/**
 * Move-in log retention on Postgres (v1.1; T12.4; docs/04 §12): logs of stays that ended more
 * than 2 years ago go, photos first; newer ones and active stays stay. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { moveInRetention } from '../../src/tasks/move-in-retention.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('move-in log retention (Postgres)', () => {
  let db: Database;
  const stays: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  /** A stay that ended `daysAgo` days ago (or is active when null), with a locked log of one photo. */
  async function stayWithLog(daysAgo: number | null): Promise<{ stay: string; key: string }> {
    const stay = randomUUID();
    stays.push(stay);
    const key = `${randomUUID()}/${randomUUID()}.webp`;
    await sql`insert into public.stays (id, status, started_on, ended_on, activated_at)
      values (${stay}, ${daysAgo === null ? 'active' : 'ended'}::public.stay_status,
              current_date - 900, ${daysAgo === null ? null : sql`current_date - ${daysAgo}::int`}, now())`.execute(
      db,
    );
    const log = randomUUID();
    await sql`insert into public.move_in_logs (id, stay_id) values (${log}, ${stay})`.execute(db);
    await sql`insert into public.move_in_log_items (log_id, room_label, storage_key, sha256, taken_at)
      values (${log}, 'Kitchen', ${key}, extensions.digest(${key}, 'sha256'), now())`.execute(db);
    await sql`update public.move_in_logs set locked_at = now(), content_hash = extensions.digest('x', 'sha256')
      where id = ${log}`.execute(db);
    return { stay, key };
  }

  beforeAll(() => {
    db = createDatabase(URL!);
  });
  afterAll(async () => {
    if (stays.length)
      await sql`delete from public.stays where id in (${sql.join(stays)})`.execute(db);
    await db?.destroy();
  });

  it('removes logs (photos first) of stays that ended over 2 years ago, and only those', async () => {
    const old = await stayWithLog(800);
    const recent = await stayWithLog(100);
    const active = await stayWithLog(null);
    const removed: string[] = [];
    await moveInRetention({
      remove: async (bucket, keys) => void removed.push(...keys.map((k) => `${bucket}:${k}`)),
    }).run(ctx());
    expect(removed).toContain(`move-in-logs:${old.key}`);
    expect(removed).not.toContain(`move-in-logs:${recent.key}`);
    const left = await sql<{ stay_id: string }>`select stay_id from public.move_in_logs
      where stay_id in (${old.stay}, ${recent.stay}, ${active.stay})`.execute(db);
    expect(left.rows.map((r) => r.stay_id).sort()).toEqual([recent.stay, active.stay].sort());
  });

  it('keeps the rows when removing the photos fails', async () => {
    const old = await stayWithLog(900);
    await expect(
      moveInRetention({
        remove: async () => {
          throw new Error('storage down');
        },
      }).run(ctx()),
    ).rejects.toThrow('storage down');
    const left = await sql`select 1 from public.move_in_logs where stay_id = ${old.stay}`.execute(
      db,
    );
    expect(left.rows).toHaveLength(1);
  });
});

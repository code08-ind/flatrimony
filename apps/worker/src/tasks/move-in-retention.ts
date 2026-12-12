/**
 * Move-in log retention (v1.1; docs/04 §12: "Move-in logs and photos — 2 years after the stay
 * ends"; T12.4). Daily: the logs of stays that ended more than 2 years ago (IST) are deleted with
 * their items and signatures, and their photos removed from the `move-in-logs` bucket first.
 * Batched; safe to run twice (SKIP LOCKED). Logs carry counts only.
 */
import { sql } from 'kysely';
import type { Task } from '../runner.js';
import type { ObjectRemover } from './photo-uploads.js';

export const MOVE_IN_BUCKET = 'move-in-logs';
export const RETENTION_DAYS = 730;
export const BATCH = 100;

export function moveInRetention(storage: ObjectRemover, batch = BATCH): Task {
  return {
    name: 'move_in.purge',
    async run({ db }) {
      let logs = 0;
      let photos = 0;
      for (;;) {
        const done = await db.transaction().execute(async (tx) => {
          const { rows } = await sql<{ id: string }>`
            select l.id from public.move_in_logs l join public.stays s on s.id = l.stay_id
             where s.status = 'ended'
               and s.ended_on < (now() at time zone 'Asia/Kolkata')::date - ${RETENTION_DAYS}::int
             order by s.ended_on
             limit ${batch}
             for update of l skip locked`.execute(tx);
          if (!rows.length) return 0;
          const ids = rows.map((r) => r.id);
          const keys = (
            await sql<{ storage_key: string }>`select storage_key from public.move_in_log_items
              where log_id = any(${ids}::uuid[])`.execute(tx)
          ).rows.map((r) => r.storage_key);
          // Photos first: if removing them fails, the rows stay and the next run tries again.
          await storage.remove(MOVE_IN_BUCKET, keys);
          await sql`delete from public.move_in_logs where id = any(${ids}::uuid[])`.execute(tx);
          logs += ids.length;
          photos += keys.length;
          return ids.length;
        });
        if (done < batch) break;
      }
      return { logs, photos };
    },
  };
}

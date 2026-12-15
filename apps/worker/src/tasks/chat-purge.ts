/**
 * The purge of ended chats, daily (T5.8; FR-CHAT-07; docs/04 §12): a closed match's chat history
 * (messages, deleted messages kept for moderation, meet-ups, number and address shares) is
 * deleted 90 days after an unmatch and 12 months after any other close. A chat a report is still
 * open on waits until the report is closed (moderators need it). The match row stays, marked
 * `chat_purged_at`. Batched and safe to run twice at once (SKIP LOCKED). Logs carry counts only.
 *
 * Photos sent in the chat (FR-CHAT-02; the `chat-images` bucket, `<match_id>/…`) go first, inside
 * the batch's transaction: if Storage fails the batch rolls back and is tried again next run.
 */
import { sql } from 'kysely';
import { CHAT_RETENTION_DAYS } from '@flatrimony/shared';
import type { Task } from '../runner.js';
import type { ObjectStore } from '../storage.js';

export const CHAT_IMAGE_BUCKET = 'chat-images';

export const BATCH = 200;

export function chatPurge(batch = BATCH, images?: Pick<ObjectStore, 'list' | 'remove'>): Task {
  return {
    name: 'chats.purge',
    async run({ db, signal }) {
      let chats = 0;
      let messages = 0;
      let photos = 0;
      // Batch by batch until none is due (or the run is told to stop).
      for (;;) {
        if (signal.aborted) break;
        const done = await db.transaction().execute(async (tx) => {
          const { rows } = await sql<{ id: string }>`
            select m.id from public.matches m
             where m.status = 'closed' and m.chat_purged_at is null
               and m.closed_at < now() - make_interval(days => case when m.closed_reason = 'unmatched'
                                                              then ${CHAT_RETENTION_DAYS.unmatched}::int
                                                              else ${CHAT_RETENTION_DAYS.otherwise}::int end)
               and not exists (select 1 from public.reports r
                                where r.match_id = m.id and r.status in ('open', 'in_review'))
             order by m.closed_at
             limit ${batch}
             for update of m skip locked`.execute(tx);
          if (rows.length === 0) return 0;
          const ids = rows.map((r) => r.id);
          if (images)
            for (const id of ids) {
              const keys = await images.list(CHAT_IMAGE_BUCKET, id);
              await images.remove(CHAT_IMAGE_BUCKET, keys);
              photos += keys.length;
            }
          const gone =
            await sql`delete from public.messages where match_id = any(${ids}::uuid[])`.execute(tx);
          await sql`delete from private.message_tombstones where match_id = any(${ids}::uuid[])`.execute(
            tx,
          );
          await sql`delete from public.meetups where match_id = any(${ids}::uuid[])`.execute(tx);
          await sql`delete from public.contact_shares where match_id = any(${ids}::uuid[])`.execute(
            tx,
          );
          await sql`delete from public.address_requests where match_id = any(${ids}::uuid[])`.execute(
            tx,
          );
          await sql`delete from public.address_shares where match_id = any(${ids}::uuid[])`.execute(
            tx,
          );
          await sql`update public.matches set chat_purged_at = now() where id = any(${ids}::uuid[])`.execute(
            tx,
          );
          messages += Number(gone.numAffectedRows ?? 0);
          return ids.length;
        });
        chats += done;
        if (done < batch) break;
      }
      return { chats, messages, photos };
    },
  };
}

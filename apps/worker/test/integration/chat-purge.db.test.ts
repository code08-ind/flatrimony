/**
 * The purge of ended chats on Postgres (T5.8; FR-CHAT-07; docs/04 §12): 90 days after an unmatch,
 * 12 months after any other close; a chat with an open report waits; the match row stays, marked
 * purged. Rows are written with triggers off (times in the past). Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { chatPurge } from '../../src/tasks/chat-purge.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('purging ended chats (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  /** A match closed `days` ago for `reason`, with a message, a deleted one and a meet-up. */
  async function closedChat(reason: string, days: number) {
    const ids = [randomUUID(), randomUUID()].sort();
    users.push(...ids);
    const matchId = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      for (const id of ids) {
        await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
          tx,
        );
        await sql`insert into public.profiles (id, display_name, intent) values (${id}, 'Member', 'need_room')`.execute(
          tx,
        );
      }
      await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status, closed_reason, closed_by, closed_at, created_at)
        values (${matchId}, ${ids[0]}, ${ids[1]}, 'person', 80, '{}'::jsonb, 'closed', ${reason}::public.match_close_reason,
          ${ids[0]}, now() - (${days} * interval '1 day'), now() - (${days + 10} * interval '1 day'))`.execute(
        tx,
      );
      await sql`insert into public.messages (match_id, sender_id, body, client_id, created_at)
        values (${matchId}, ${ids[1]}, 'Hello', gen_random_uuid(), now() - (${days + 5} * interval '1 day'))`.execute(
        tx,
      );
      await sql`insert into private.message_tombstones (message_id, match_id, sender_id, body, metadata, created_at, deleted_at)
        values (gen_random_uuid(), ${matchId}, ${ids[1]}, 'Deleted text', '{}'::jsonb,
          now() - (${days + 5} * interval '1 day'), now() - (${days + 4} * interval '1 day'))`.execute(
        tx,
      );
      await sql`insert into public.meetups (match_id, proposed_by, starts_at, place_name, status, created_at)
        values (${matchId}, ${ids[0]}, now() - (${days + 2} * interval '1 day'), 'Cafe', 'cancelled', now() - (${days + 3} * interval '1 day'))`.execute(
        tx,
      );
    });
    return { matchId, reporter: ids[0]!, other: ids[1]! };
  }

  const left = async (matchId: string) =>
    (
      await sql<{ messages: number; tombstones: number; meetups: number; purged: boolean }>`
        select (select count(*)::int from public.messages where match_id = ${matchId}) as messages,
               (select count(*)::int from private.message_tombstones where match_id = ${matchId}) as tombstones,
               (select count(*)::int from public.meetups where match_id = ${matchId}) as meetups,
               (select chat_purged_at is not null from public.matches where id = ${matchId}) as purged`.execute(
        db,
      )
    ).rows[0]!;

  beforeAll(() => {
    db = createDatabase(URL!);
  });
  afterAll(async () => {
    if (users.length) {
      await sql`delete from public.reports where reporter_id in (${sql.join(users)})`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await db?.destroy();
  });

  it('90 days after an unmatch, 12 months after any other close; an open report holds it', async () => {
    const due = await closedChat('unmatched', 91);
    const recent = await closedChat('unmatched', 30);
    const blockedRecent = await closedChat('blocked', 100);
    const blockedOld = await closedChat('blocked', 400);
    const reported = await closedChat('unmatched', 120);
    await sql`insert into public.reports (reporter_id, target_type, target_id, target_user_id, match_id, reason, priority)
      values (${reported.reporter}, 'user', ${reported.other}, ${reported.other}, ${reported.matchId}, 'harassment', 1)`.execute(
      db,
    );

    const out = await chatPurge().run(ctx());
    expect(out).toMatchObject({ chats: expect.any(Number) });
    for (const c of [due, blockedOld])
      expect(await left(c.matchId)).toEqual({
        messages: 0,
        tombstones: 0,
        meetups: 0,
        purged: true,
      });
    for (const c of [recent, blockedRecent, reported])
      expect(await left(c.matchId)).toEqual({
        messages: 1,
        tombstones: 1,
        meetups: 1,
        purged: false,
      });
    const kept = await sql<{ n: number }>`select count(*)::int as n from public.matches
      where id in (${due.matchId}, ${blockedOld.matchId})`.execute(db);
    expect(kept.rows[0]!.n).toBe(2);

    // Once the report is closed, the chat goes on the next run.
    await sql`update public.reports set status = 'dismissed', resolved_at = now() where match_id = ${reported.matchId}`.execute(
      db,
    );
    await chatPurge().run(ctx());
    expect((await left(reported.matchId)).purged).toBe(true);
  });

  it('photos sent in a chat go with it; a Storage failure leaves the chat for the next run', async () => {
    const due = await closedChat('unmatched', 95);
    const recent = await closedChat('unmatched', 10);
    const objects = new Map<string, string[]>([
      [due.matchId, [`${due.matchId}/a.webp`, `${due.matchId}/uploads/x/y`]],
      [recent.matchId, [`${recent.matchId}/b.webp`]],
    ]);
    const removed: string[] = [];
    const images = {
      async list(bucket: string, prefix: string) {
        expect(bucket).toBe('chat-images');
        return objects.get(prefix) ?? [];
      },
      async remove(_bucket: string, keys: string[]) {
        removed.push(...keys);
      },
    };

    // Storage down: nothing is purged, so the photos are not left behind without their chat.
    const down = {
      list: images.list,
      async remove() {
        throw new Error('storage down');
      },
    };
    await expect(chatPurge(200, down).run(ctx())).rejects.toThrow('storage down');
    expect((await left(due.matchId)).purged).toBe(false);

    const out = await chatPurge(200, images).run(ctx());
    expect(out).toMatchObject({ photos: expect.any(Number) });
    expect((await left(due.matchId)).purged).toBe(true);
    expect(removed).toEqual(expect.arrayContaining(objects.get(due.matchId)!));
    expect(removed).not.toContain(`${recent.matchId}/b.webp`);
  });
});

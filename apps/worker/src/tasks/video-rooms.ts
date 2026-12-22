/**
 * Closes the 100ms rooms of live video tours that ended or ran out of time (T16.4, FR-SAFE-06):
 * every tick, expired tours are marked ended, then each ended tour whose room is not recorded as
 * closed (`room_closed_at`) is closed at the provider and recorded. A failed close is retried on
 * the next tick; only its status is logged (never a room, a link or a person).
 */
import { sql } from 'kysely';
import type { HmsProvider } from '@flatrimony/video-hms';
import type { Task } from '../runner.js';

export const VIDEO_ROOM_BATCH = 50;

export function videoRoomSweep(
  provider: Pick<HmsProvider, 'closeRoom'>,
  batch = VIDEO_ROOM_BATCH,
): Task {
  return {
    name: 'video.close-rooms',
    async run({ db, log, signal }) {
      await sql`update public.video_tours set ended_at = greatest(expires_at, started_at)
         where provider = 'hms' and ended_at is null and expires_at <= now()`.execute(db);
      const { rows } = await sql<{ id: string; room_ref: string }>`
        select id, room_ref from public.video_tours
         where provider = 'hms' and ended_at is not null and room_closed_at is null
         order by ended_at
         limit ${batch}`.execute(db);
      let closed = 0;
      let failed = 0;
      for (const t of rows) {
        if (signal.aborted) break;
        try {
          await provider.closeRoom(t.room_ref, signal);
          await sql`update public.video_tours set room_closed_at = now()
             where id = ${t.id} and room_closed_at is null`.execute(db);
          closed += 1;
        } catch (err) {
          failed += 1;
          log.warn('video room not closed', {
            name: (err as Error).name,
            status: (err as { status?: number }).status,
          });
        }
      }
      return { closed, failed };
    },
  };
}

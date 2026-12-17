/**
 * Live video tours in chat (FR-SAFE-06, P1 v1.1; docs/05 §8.10):
 *   GET  /v1/matches/:matchId/video-tour        { allowed, tour } (tour: the one going on, with the
 *                                               caller's own join link)
 *   POST /v1/matches/:matchId/video-tours       start one → 201 VideoTour (the other is notified)
 *   POST /v1/matches/:matchId/video-tours/end   end the one going on → 204
 *
 * Offered in an open chat (not closed, no block, both DigiLocker-verified, the caller not
 * suspended) where one of the two is relocating (category `relocating`): they can see the flat
 * without travelling. One tour at a time per chat, at most 30 minutes. Nothing of the call is
 * stored or logged here (migration 0061).
 *
 * The vendor is **Blocked** on the founder (100ms, Agora, Daily, LiveKit…). Until then
 * `VIDEO_PROVIDER=mock` (local development; refused in production) serves a test room page at
 * /dev/video/:ref instead of a real call; elsewhere the tour is not offered.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { VIDEO_TOUR_MAX_MINUTES, VideoTour, VideoTourState } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';
import { ApiError } from '../../plugins/errors.js';

export interface VideoProvider {
  name: string;
  /** A new room for at most `minutes`. */
  createRoom(minutes: number): Promise<{ roomRef: string }>;
  /** A member's own link into the room (a real vendor signs a token per participant). */
  joinUrl(roomRef: string, userId: string): Promise<string>;
  /** Closes the room early (best effort). */
  closeRoom(roomRef: string): Promise<void>;
}

export interface MockVideo extends VideoProvider {
  /** The rooms the test page may show. */
  isOpen(roomRef: string): boolean;
}

export function mockVideoProvider({ publicApiUrl }: { publicApiUrl: string }): MockVideo {
  const base = publicApiUrl.replace(/\/+$/, '');
  const open = new Set<string>();
  return {
    name: 'mock_video',
    async createRoom() {
      const roomRef = `mock_room_${randomUUID()
        .replace(/-/g, '')
        .replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]!)}`;
      open.add(roomRef);
      return { roomRef };
    },
    async joinUrl(roomRef) {
      return `${base}/dev/video/${roomRef}`;
    },
    async closeRoom(roomRef) {
      open.delete(roomRef);
    },
    isOpen: (roomRef) => open.has(roomRef),
  };
}

interface TourRow {
  id: string;
  startedBy: string | null;
  startedAt: Date;
  expiresAt: Date;
  roomRef: string;
}

export interface VideoTourRepository {
  /** The caller's chat: whether a tour may start there, and the other member; null for no chat. */
  chat(
    matchId: string,
    callerId: string,
  ): Promise<{ open: boolean; relocating: boolean; otherId: string } | null>;
  /** The tour going on (not ended, not expired), if any. */
  current(matchId: string): Promise<TourRow | null>;
  /** Starts one (an expired one is ended first); null when one is going on. */
  start(
    matchId: string,
    callerId: string,
    otherId: string,
    room: { provider: string; roomRef: string; minutes: number; callerName: string },
  ): Promise<TourRow | null>;
  /** Ends the tour going on, for a member of the match; its room, or null when there was none. */
  end(matchId: string, callerId: string): Promise<string | null>;
  displayName(userId: string): Promise<string>;
}

export function pgVideoTourRepository(db: Database): VideoTourRepository {
  const toRow = (r: {
    id: string;
    started_by: string | null;
    started_at: Date;
    expires_at: Date;
    room_ref: string;
  }): TourRow => ({
    id: r.id,
    startedBy: r.started_by,
    startedAt: new Date(r.started_at),
    expiresAt: new Date(r.expires_at),
    roomRef: r.room_ref,
  });
  return {
    async chat(matchId, callerId) {
      const r = await sql<{
        status: string;
        other_id: string;
        blocked: boolean;
        caller_verified: boolean;
        other_verified: boolean;
        caller_suspended: boolean;
        relocating: boolean;
      }>`
        select m.status::text as status,
               o.id as other_id,
               exists (select 1 from public.blocks b
                        where (b.blocker_id = c.id and b.blocked_id = o.id)
                           or (b.blocker_id = o.id and b.blocked_id = c.id)) as blocked,
               c.is_identity_verified as caller_verified,
               o.is_identity_verified as other_verified,
               coalesce(c.suspended_until > now(), false) as caller_suspended,
               (c.category = 'relocating' or o.category = 'relocating') as relocating
          from public.matches m
          join public.profiles c on c.id = ${callerId}
          join public.profiles o on o.id = case when m.user_a = ${callerId} then m.user_b else m.user_a end
         where m.id = ${matchId} and ${callerId} in (m.user_a, m.user_b)`.execute(db);
      const row = r.rows[0];
      if (!row || row.blocked) return null;
      return {
        open:
          row.status !== 'closed' &&
          row.caller_verified &&
          row.other_verified &&
          !row.caller_suspended,
        relocating: row.relocating,
        otherId: row.other_id,
      };
    },
    async current(matchId) {
      const r = await sql<{
        id: string;
        started_by: string | null;
        started_at: Date;
        expires_at: Date;
        room_ref: string;
      }>`select id, started_by, started_at, expires_at, room_ref from public.video_tours
          where match_id = ${matchId} and ended_at is null and expires_at > now()`.execute(db);
      return r.rows[0] ? toRow(r.rows[0]) : null;
    },
    async start(matchId, callerId, otherId, room) {
      return db.transaction().execute(async (tx) => {
        // An expired tour nobody ended: end it now.
        await sql`update public.video_tours set ended_at = greatest(expires_at, started_at)
          where match_id = ${matchId} and ended_at is null and expires_at <= now()`.execute(tx);
        const r = await sql<{
          id: string;
          started_by: string | null;
          started_at: Date;
          expires_at: Date;
          room_ref: string;
        }>`insert into public.video_tours (match_id, started_by, provider, room_ref, expires_at)
            values (${matchId}, ${callerId}, ${room.provider}, ${room.roomRef},
                    now() + make_interval(mins => ${room.minutes}))
            on conflict do nothing
            returning id, started_by, started_at, expires_at, room_ref`.execute(tx);
        if (!r.rows[0]) return null;
        // One heads-up per chat in 10 minutes: starting again and again does not spam the other.
        await sql`insert into public.notifications (user_id, type, title_key, params, deep_link)
          select ${otherId}, 'message.video_tour', 'notifications.message.videoTour',
                 ${JSON.stringify({ matchId, name: room.callerName })}::jsonb,
                 ${`flatrimony://matches/${matchId}`}
           where not exists (
             select 1 from public.notifications n
              where n.user_id = ${otherId} and n.type = 'message.video_tour'
                and n.params ->> 'matchId' = ${matchId}
                and n.created_at > now() - interval '10 minutes')`.execute(tx);
        return toRow(r.rows[0]);
      });
    },
    async end(matchId, callerId) {
      const r = await sql<{ room_ref: string }>`update public.video_tours
           set ended_at = now(), ended_by = ${callerId}
         where match_id = ${matchId} and ended_at is null
           -- Only a member of the match (a stranger's call changes nothing).
           and exists (select 1 from public.matches m
                        where m.id = ${matchId} and ${callerId} in (m.user_a, m.user_b))
        returning room_ref`.execute(db);
      return r.rows[0]?.room_ref ?? null;
    },
    async displayName(userId) {
      const r = await sql<{ display_name: string }>`select display_name from public.profiles
        where id = ${userId}`.execute(db);
      return r.rows[0]?.display_name ?? '';
    },
  };
}

const Params = z.object({ matchId: z.uuid() }).strict();

export const videoTourRoutes: FastifyPluginAsyncZod<{
  repo: VideoTourRepository;
  provider: VideoProvider;
  now?: () => number;
}> = async (app, opts) => {
  const { repo, provider } = opts;
  const notFound = () => new ApiError('not_found', { title: 'This chat is not available' });

  /**
   * A chat that closed, or a block, ends the tour going on there (its room too), so nobody can
   * rejoin with a link they already had. Only for members of the match (`end` checks it).
   */
  const endIfOpen = async (matchId: string, callerId: string) => {
    const room = await repo.end(matchId, callerId);
    if (room) await provider.closeRoom(room).catch(() => undefined);
  };

  const shown = async (t: TourRow, callerId: string): Promise<VideoTour> => ({
    id: t.id,
    startedBy: t.startedBy,
    startedAt: t.startedAt.toISOString(),
    expiresAt: t.expiresAt.toISOString(),
    joinUrl: await provider.joinUrl(t.roomRef, callerId),
  });

  app.get(
    '/matches/:matchId/video-tour',
    { onRequest: app.requireUser, schema: { params: Params, response: { 200: VideoTourState } } },
    async (req) => {
      const callerId = req.user!.id;
      const chat = await repo.chat(req.params.matchId, callerId);
      if (!chat) {
        await endIfOpen(req.params.matchId, callerId);
        throw notFound();
      }
      if (!chat.open) await endIfOpen(req.params.matchId, callerId);
      const allowed = chat.open && chat.relocating;
      const tour = allowed ? await repo.current(req.params.matchId) : null;
      return { allowed, tour: tour ? await shown(tour, callerId) : null };
    },
  );

  app.post(
    '/matches/:matchId/video-tours',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'video_tours', limit: 10, windowMs: 60 * 60_000 } },
      schema: { params: Params, response: { 201: VideoTour } },
    },
    async (req, reply) => {
      const callerId = req.user!.id;
      const { matchId } = req.params;
      const chat = await repo.chat(matchId, callerId);
      if (!chat) {
        await endIfOpen(matchId, callerId);
        throw notFound();
      }
      if (!chat.open) {
        await endIfOpen(matchId, callerId);
        throw new ApiError('match.closed', { title: 'This chat is not open' });
      }
      if (!chat.relocating)
        throw new ApiError('video_tour.not_offered', {
          title: 'Video tours are for members relocating',
        });
      const going = await repo.current(matchId);
      if (going) {
        reply.code(201);
        return shown(going, callerId);
      }
      const { roomRef } = await provider.createRoom(VIDEO_TOUR_MAX_MINUTES);
      let started;
      try {
        started = await repo.start(matchId, callerId, chat.otherId, {
          provider: provider.name,
          roomRef,
          minutes: VIDEO_TOUR_MAX_MINUTES,
          callerName: await repo.displayName(callerId),
        });
      } catch (err) {
        await provider.closeRoom(roomRef).catch(() => undefined);
        throw err;
      }
      // Someone else started one meanwhile: join that one.
      const tour = started ?? (await repo.current(matchId));
      if (!started) await provider.closeRoom(roomRef).catch(() => undefined);
      if (!tour) throw new ApiError('conflict', { title: 'Try again' });
      req.log.info({ matchId, tourId: tour.id }, 'video tour started');
      reply.code(201);
      return shown(tour, callerId);
    },
  );

  app.post(
    '/matches/:matchId/video-tours/end',
    { onRequest: app.requireUser, schema: { params: Params } },
    async (req, reply) => {
      const callerId = req.user!.id;
      const chat = await repo.chat(req.params.matchId, callerId);
      if (!chat) throw notFound();
      const room = await repo.end(req.params.matchId, callerId);
      if (room) await provider.closeRoom(room).catch(() => undefined);
      return reply.code(204).send();
    },
  );
};

/** The mock provider's test room (local development only): no camera, no call. */
export const devVideoRoutes: FastifyPluginAsync<{ mock: MockVideo }> = async (
  app: FastifyInstance,
  opts,
) => {
  app.addHook('onSend', async (_req, reply) => {
    reply.header(
      'content-security-policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
  });
  app.get<{ Params: { ref: string } }>('/dev/video/:ref', async (req, reply) => {
    reply.type('text/html; charset=utf-8').header('cache-control', 'no-store');
    const live = opts.mock.isOpen(req.params.ref);
    return reply.code(live ? 200 : 404)
      .send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Video tour (test)</title>
<style>body{font-family:system-ui,sans-serif;max-width:480px;margin:2rem auto;padding:0 1rem}
.note{background:#fff4d6;padding:.75rem;border-radius:8px}</style></head><body><main>
<h1>${live ? 'Video tour (test)' : 'This video tour has ended.'}</h1>
${live ? '<p class="note">Test room: no camera and no real call. The real video tour arrives with the video provider.</p>' : ''}
</main></body></html>`);
  });
};

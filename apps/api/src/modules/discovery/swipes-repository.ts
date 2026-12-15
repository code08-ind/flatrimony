/**
 * Swipes and matches in Postgres (T4.5; FR-DISC-06, 08, 09; docs/05 §8.8, docs/04 §6.5).
 *
 * One transaction per swipe, under two advisory locks: one per member (so two of their likes at the
 * same moment cannot both take the last like of the day) and one per pair (so two members liking
 * each other at the same moment make exactly one match).
 *
 * Who matches with whom:
 *   * two people who like each other's person cards → a person match;
 *   * a seeker likes a room, and the room's owner likes the seeker's person card (in either order)
 *     → a room match tied to that room (FR-DISC-06: per room, so one owner and one seeker can have a
 *     match for each of the owner's rooms the seeker liked).
 * A new match notifies both members (rows in public.notifications; push delivery comes with M5).
 */
import { sql } from 'kysely';
import type { RishtaFacts } from '@flatrimony/matching';
import type { Database } from '../../lib/db.js';

export const DEFAULT_DAILY_LIKE_LIMIT = 50;

export interface SwipeWrite {
  swiperId: string;
  targetId: string;
  listingId: string | null;
  action: 'like' | 'pass' | 'super_like';
  /** A super like's note (Move Pass, FR-PAY-01). */
  note?: string | null;
  /** Move Pass: no daily like limit (FR-PAY-01). */
  unlimited?: boolean;
  /** The pair's score and Rishta report facts, stored with a new match. */
  score: number;
  breakdown: RishtaFacts;
  /** The swiper's DigiLocker-verified gender (null when not verified): the room's rule, now. */
  swiperGender: 'female' | 'male' | 'transgender' | null;
}

export type SwipeOutcome =
  | {
      status: 'ok';
      matches: { id: string; status: string; listingId: string | null }[];
      likesToday: number;
      limit: number;
    }
  | { status: 'already_swiped' }
  | { status: 'limit_reached'; limit: number }
  /** The room is not live (paused, deleted, expired, in review) or not the target's, now. */
  | { status: 'room_unavailable' }
  /** Either member's account was deleted since the deck was built. */
  | { status: 'gone' }
  /** FR-DISC-12: a gendered room the unverified swiper may only pass. */
  | { status: 'locked' };

export interface SwipeRepository {
  dailyLikeLimit(): Promise<number>;
  likesToday(swiperId: string): Promise<number>;
  swipe(write: SwipeWrite): Promise<SwipeOutcome>;
  /** Likes on the caller (person card or any of their rooms) not answered yet, from people still around. */
  likesReceivedCount(userId: string): Promise<number>;
  /** Move Pass (FR-PAY-01): who liked the member and is not answered yet, newest first. */
  likesReceived(userId: string): Promise<
    {
      swiperId: string;
      likedAt: Date;
      superLike: boolean;
      note: string | null;
      listingId: string | null;
    }[]
  >;
  /**
   * Move Pass (FR-PAY-01): undoes the member's last swipe, if it was in the last 10 minutes and made
   * no match.
   */
  rewind(userId: string): Promise<
    | {
        status: 'ok';
        targetId: string;
        listingId: string | null;
        action: 'like' | 'pass' | 'super_like';
      }
    | { status: 'none' }
  >;
}

/** How long after a swipe it can still be undone (docs/05 §8.8). */
export const REWIND_MINUTES = 10;

/** People who liked `userId` and are not answered yet (shared by the count and the list). */
const unanswered = (userId: string) => sql`
  from public.swipes s
  join public.profiles p on p.id = s.swiper_id
 where s.target_id = ${userId}
   and s.action in ('like', 'super_like')
   and p.deleted_at is null and not p.is_paused
   and coalesce(p.suspended_until <= now(), true)
   and not exists (select 1 from public.swipes back
                    where back.swiper_id = ${userId} and back.target_id = s.swiper_id
                      and (back.listing_id is null or back.action <> 'pass'))
   and not exists (select 1 from public.blocks bl
                    where (bl.blocker_id = ${userId} and bl.blocked_id = s.swiper_id)
                       or (bl.blocker_id = s.swiper_id and bl.blocked_id = ${userId}))`;

/** Midnight in India, today (the daily limit resets then). */
const IST_MIDNIGHT = sql<Date>`(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;

export function pgSwipeRepository(db: Database): SwipeRepository {
  async function dailyLikeLimit(tx: Database = db): Promise<number> {
    const row = await tx
      .selectFrom('ref.app_config')
      .select('value')
      .where('key', '=', 'daily_like_limit')
      .executeTakeFirst();
    const n = Number(row?.value);
    // Remote config `daily_like_limit`, the value GET /v1/config shows (FR-DISC-08, FR-ADM-07); anything odd falls back to the PRD's 50.
    return Number.isInteger(n) && n > 0 && n <= 1000 ? n : DEFAULT_DAILY_LIKE_LIMIT;
  }

  async function likesToday(swiperId: string, tx: Database = db): Promise<number> {
    const row = await tx
      .selectFrom('swipes')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('swiper_id', '=', swiperId)
      .where('action', 'in', ['like', 'super_like'])
      .where('created_at', '>=', IST_MIDNIGHT)
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  return {
    dailyLikeLimit: () => dailyLikeLimit(),
    likesToday: (id) => likesToday(id),

    async swipe(w) {
      return db.transaction().execute(async (tx): Promise<SwipeOutcome> => {
        // A super like is a like (with a note), for limits and matches alike.
        const isLike = w.action !== 'pass';
        const [a, b] =
          w.swiperId < w.targetId ? [w.swiperId, w.targetId] : [w.targetId, w.swiperId];
        await sql`select pg_advisory_xact_lock(hashtextextended(${`likes:${w.swiperId}`}, 0))`.execute(
          tx,
        );
        await sql`select pg_advisory_xact_lock(hashtextextended(${`pair:${a}:${b}`}, 0))`.execute(
          tx,
        );
        // Both profiles held until commit (in id order): an account deletion, which locks its
        // profile, either finishes first and is seen here, or waits and then closes any match made
        // here. Without this a like-back racing a deletion could open a match with a deleted account.
        const alive = await sql<{ n: number }>`
          select count(*)::int as n from (
            select id from public.profiles where id in (${a}, ${b}) and deleted_at is null
             order by id for share) p`.execute(tx);
        if (alive.rows[0]!.n !== 2) return { status: 'gone' };

        const existing = await tx
          .selectFrom('swipes')
          .select([
            'id',
            'action',
            sql<boolean>`created_at > now() - interval '30 days'`.as('recent'),
          ])
          .where('swiper_id', '=', w.swiperId)
          .where('target_id', '=', w.targetId)
          .where((eb) =>
            w.listingId === null
              ? eb('listing_id', 'is', null)
              : eb('listing_id', '=', w.listingId),
          )
          .forUpdate()
          .executeTakeFirst();
        // A like is final; a pass can be changed after 30 days (FR-DISC-09).
        if (existing && (existing.action !== 'pass' || existing.recent))
          return { status: 'already_swiped' };

        if (w.listingId !== null) {
          // The room as it is now (the deck may be minutes old): live, the target's, and its
          // gender rule against the swiper's verified gender. Held until commit.
          const room = await tx
            .selectFrom('listings as l')
            .innerJoin('listing_rules as r', 'r.listing_id', 'l.id')
            .select(['r.gender_rule'])
            .where('l.id', '=', w.listingId)
            .where('l.owner_id', '=', w.targetId)
            .where('l.status', '=', 'active')
            .where('l.deleted_at', 'is', null)
            // Its week may be over before the expiry job (every 5 minutes) marks it.
            .where(sql<boolean>`coalesce(l.expires_at > now(), true)`)
            .forShare()
            .executeTakeFirst();
          if (!room) return { status: 'room_unavailable' };
          if (room.gender_rule !== 'any') {
            const fits =
              (room.gender_rule === 'female_only' && w.swiperGender === 'female') ||
              (room.gender_rule === 'male_only' && w.swiperGender === 'male');
            if (w.swiperGender === null) {
              if (isLike) return { status: 'locked' };
            } else if (!fits) return { status: 'room_unavailable' };
          }
        }

        const limit = await dailyLikeLimit(tx);
        let count = await likesToday(w.swiperId, tx);
        if (isLike && !w.unlimited && count >= limit) return { status: 'limit_reached', limit };

        if (existing)
          // The re-swipe counts from now (today's likes; the next 30-day pass window).
          await tx
            .updateTable('swipes')
            .set({ action: w.action, note: w.note ?? null, created_at: sql`now()` })
            .where('id', '=', existing.id)
            .execute();
        else
          await tx
            .insertInto('swipes')
            .values({
              swiper_id: w.swiperId,
              target_id: w.targetId,
              listing_id: w.listingId,
              action: w.action,
              note: w.note ?? null,
            })
            .execute();
        if (isLike) count += 1;

        const matches: { id: string; status: string; listingId: string | null }[] = [];
        if (isLike) {
          // Which matches this like completes.
          const rooms: (string | null)[] = [];
          if (w.listingId !== null) {
            // A seeker liked a room: the owner liked the seeker's person card.
            const back = await tx
              .selectFrom('swipes')
              .select('id')
              .where('swiper_id', '=', w.targetId)
              .where('target_id', '=', w.swiperId)
              .where('listing_id', 'is', null)
              .where('action', 'in', ['like', 'super_like'])
              .executeTakeFirst();
            if (back) rooms.push(w.listingId);
          } else {
            // A person like: a person like back, and any of the caller's live rooms the target liked.
            const back = await tx
              .selectFrom('swipes as s')
              .leftJoin('listings as l', 'l.id', 's.listing_id')
              .select(['s.listing_id'])
              .where('s.swiper_id', '=', w.targetId)
              .where('s.target_id', '=', w.swiperId)
              .where('s.action', 'in', ['like', 'super_like'])
              .where((eb) =>
                eb.or([
                  eb('s.listing_id', 'is', null),
                  eb.and([eb('l.status', '=', 'active'), eb('l.deleted_at', 'is', null)]),
                ]),
              )
              // A stable order: the person match first, then rooms by id.
              .orderBy(sql`s.listing_id nulls first`)
              .execute();
            for (const r of back) rooms.push(r.listing_id);
          }

          for (const listingId of rooms) {
            const inserted = await tx
              .insertInto('matches')
              .values({
                user_a: a,
                user_b: b,
                kind: listingId === null ? 'person' : 'room',
                listing_id: listingId,
                score: w.score,
                // Whose "you" the report's biggest gap is (the swiper's): the chat shows it the
                // right way round to each member (T5.2).
                breakdown: JSON.stringify({ ...w.breakdown, youId: w.swiperId }),
              })
              .onConflict((oc) => oc.doNothing())
              .returning(['id', 'status', 'listing_id'])
              .executeTakeFirst();
            if (!inserted) continue; // matched already (an earlier like made it)
            matches.push({
              id: inserted.id,
              status: inserted.status,
              listingId: inserted.listing_id,
            });
            await tx
              .insertInto('notifications')
              .values(
                [a, b].map((userId) => ({
                  user_id: userId,
                  type: 'match.created',
                  title_key: 'notifications.match.created',
                  // Ids only (never names: those are looked up when the notification is shown).
                  params: JSON.stringify({ matchId: inserted.id }),
                  deep_link: `flatrimony://matches/${inserted.id}`,
                })),
              )
              .execute();
          }
        }
        return { status: 'ok', matches, likesToday: count, limit };
      });
    },

    async likesReceived(userId) {
      const { rows } = await sql<{
        swiper_id: string;
        created_at: Date;
        action: string;
        note: string | null;
        listing_id: string | null;
      }>`select distinct on (s.swiper_id) s.swiper_id, s.created_at, s.action::text as action,
                s.note, s.listing_id
           ${unanswered(userId)}
          order by s.swiper_id, s.created_at desc`.execute(db);
      return rows
        .map((r) => ({
          swiperId: r.swiper_id,
          likedAt: r.created_at,
          superLike: r.action === 'super_like',
          note: r.note,
          listingId: r.listing_id,
        }))
        .sort((a, b) => b.likedAt.getTime() - a.likedAt.getTime())
        .slice(0, 100);
    },

    async rewind(userId) {
      return db.transaction().execute(async (tx) => {
        await sql`select pg_advisory_xact_lock(hashtextextended(${`likes:${userId}`}, 0))`.execute(
          tx,
        );
        const { rows } = await sql<{
          id: string;
          target_id: string;
          listing_id: string | null;
          action: 'like' | 'pass' | 'super_like';
          created_at: Date;
        }>`select id, target_id, listing_id, action::text as action, created_at from public.swipes
            where swiper_id = ${userId}
            order by created_at desc limit 1
            for update`.execute(tx);
        const last = rows[0];
        if (!last || Date.now() - last.created_at.getTime() > REWIND_MINUTES * 60_000)
          return { status: 'none' as const };
        // A like that made a match stays: the other member already saw "It's a Rishta!".
        const matched = await sql`select 1 from public.matches
          where user_a = least(${userId}::uuid, ${last.target_id}::uuid)
            and user_b = greatest(${userId}::uuid, ${last.target_id}::uuid)
            and created_at >= ${last.created_at}`.execute(tx);
        if (matched.rows.length) return { status: 'none' as const };
        await sql`delete from public.swipes where id = ${last.id}`.execute(tx);
        return {
          status: 'ok' as const,
          targetId: last.target_id,
          listingId: last.listing_id,
          action: last.action,
        };
      });
    },

    async likesReceivedCount(userId) {
      const { rows } = await sql<{ n: string }>`
        select count(distinct s.swiper_id) as n
          from public.swipes s
          join public.profiles p on p.id = s.swiper_id
         where s.target_id = ${userId}
           and s.action in ('like', 'super_like')
           and p.deleted_at is null and not p.is_paused
           and coalesce(p.suspended_until <= now(), true)
           -- not answered yet: no swipe back on that person
           and not exists (select 1 from public.swipes back
                            where back.swiper_id = ${userId} and back.target_id = s.swiper_id
                              and (back.listing_id is null
                                   -- answering an owner's like with a like on one of their rooms
                                   or back.action <> 'pass'))
           and not exists (select 1 from public.blocks bl
                            where (bl.blocker_id = ${userId} and bl.blocked_id = s.swiper_id)
                               or (bl.blocker_id = s.swiper_id and bl.blocked_id = ${userId}))`.execute(
        db,
      );
      return Number(rows[0]?.n ?? 0);
    },
  };
}

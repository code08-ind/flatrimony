/**
 * Reports, blocks and unmatching in Postgres (T5.8; FR-CHAT-06, 07, FR-ADM-05; docs/05 §8.13).
 *
 * Who can be reported or blocked: only someone the member could have come across, a member they
 * share a match with (any status) or one they swiped on; a listing that is live, or one they
 * swiped or matched on; a message the other member sent in one of their chats, or in the home chat
 * of the stay the caller lives in; and anyone they share a home with. Anyone or anything
 * else is "not found", so the API never confirms that an account or listing exists.
 *
 * Blocking hides both members from each other everywhere (discovery and chat already read
 * public.blocks) and closes any match between them (`blocked`). Unmatching closes the match
 * (`unmatched`); its chat is purged 90 days later (worker), unless a report on it is still open.
 */
import { sql } from 'kysely';
import { reportPriority, type CreateReportRequest, type MyReport } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

export type ReportOutcome =
  | { status: 'ok'; created: boolean; escalated: boolean; reportId: string }
  | { status: 'not_found' };

export type UnmatchOutcome = { status: 'ok'; closedNow: boolean } | { status: 'not_found' };

export interface ModerationRepository {
  report(reporterId: string, r: CreateReportRequest): Promise<ReportOutcome>;
  myReports(userId: string): Promise<MyReport[]>;
  /** Blocks `userId` (and closes any match with them); false when they cannot be found. */
  block(
    blockerId: string,
    userId: string,
  ): Promise<{ status: 'ok'; created: boolean } | { status: 'not_found' }>;
  unblock(blockerId: string, userId: string): Promise<boolean>;
  blocks(userId: string): Promise<{ userId: string; displayName: string; blockedAt: Date }[]>;
  unmatch(matchId: string, callerId: string): Promise<UnmatchOutcome>;
}

export function pgModerationRepository(db: Database): ModerationRepository {
  /** A member the caller could have come across: a match (any status) or a swipe by the caller. */
  async function knownMember(tx: Database, callerId: string, userId: string) {
    if (callerId === userId) return false;
    const { rows } = await sql<{ ok: boolean }>`
      select exists (
        select 1 from public.profiles p where p.id = ${userId} and p.deleted_at is null
           and (exists (select 1 from public.matches m
                         where m.user_a = least(${callerId}::uuid, ${userId}::uuid)
                           and m.user_b = greatest(${callerId}::uuid, ${userId}::uuid))
                or exists (select 1 from public.swipes s
                            where s.swiper_id = ${callerId} and s.target_id = ${userId})
                -- Lives, or lived, in the same home.
                or exists (select 1 from public.stay_members a
                             join public.stay_members b on b.stay_id = a.stay_id
                             join public.stays st on st.id = a.stay_id and st.activated_at is not null
                            where a.user_id = ${callerId} and b.user_id = ${userId})
                -- On a card in the member's deck (people or a room's owner): what they were shown.
                or exists (select 1 from public.deck_cache d, jsonb_array_elements(d.items) i
                            where d.user_id = ${callerId} and i ->> 'targetId' = ${userId}::text))) as ok`.execute(
      tx,
    );
    return rows[0]?.ok ?? false;
  }

  /** What a report is about, and whose it is; null when the caller could not have seen it. */
  async function target(
    tx: Database,
    callerId: string,
    r: CreateReportRequest,
  ): Promise<{ userId: string | null; matchId?: string } | null> {
    if (r.targetType === 'user')
      return (await knownMember(tx, callerId, r.targetId)) ? { userId: r.targetId } : null;
    if (r.targetType === 'listing') {
      const { rows } = await sql<{ owner_id: string }>`
        select l.owner_id from public.listings l
          join public.profiles o on o.id = l.owner_id
          join public.profiles v on v.id = ${callerId}
         where l.id = ${r.targetId} and l.deleted_at is null and l.owner_id <> ${callerId}
           -- A live room the member could see in discovery (as the deck: its owner active,
           -- women-only rooms for DigiLocker-verified women only, no block either way), or one
           -- they swiped or matched on.
           and ((l.status = 'active' and o.deleted_at is null and not o.is_paused
                 and coalesce(o.suspended_until <= now(), true)
                 and (o.category <> 'women_only'
                      or (v.is_identity_verified and v.verified_gender = 'female'))
                 and not exists (select 1 from public.blocks b
                                  where (b.blocker_id = ${callerId} and b.blocked_id = l.owner_id)
                                     or (b.blocker_id = l.owner_id and b.blocked_id = ${callerId})))
                or exists (select 1 from public.swipes s where s.swiper_id = ${callerId} and s.listing_id = l.id)
                or exists (select 1 from public.matches m where m.listing_id = l.id
                             and ${callerId} in (m.user_a, m.user_b)))`.execute(tx);
      return rows[0] ? { userId: rows[0].owner_id } : null;
    }
    const { rows } = await sql<{ sender_id: string; match_id: string }>`
      select mg.sender_id, mg.match_id from public.messages mg join public.matches m on m.id = mg.match_id
       where mg.id = ${r.targetId} and ${callerId} in (m.user_a, m.user_b)
         and mg.sender_id is not null and mg.sender_id <> ${callerId}`.execute(tx);
    if (rows[0]) return { userId: rows[0].sender_id, matchId: rows[0].match_id };
    // The home chat (FR-CHAT-10): a housemate's message, as far back as the caller can read it.
    const home = await sql<{ sender_id: string }>`
      select mg.sender_id from public.stay_messages mg
        join public.stay_members me on me.stay_id = mg.stay_id and me.user_id = ${callerId}
                                   and me.left_on is null
       where mg.id = ${r.targetId} and mg.deleted_at is null
         and mg.sender_id is not null and mg.sender_id <> ${callerId}
         and mg.created_at >= coalesce(me.confirmed_at, me.joined_on::timestamptz)`.execute(tx);
    return home.rows[0] ? { userId: home.rows[0].sender_id } : null;
  }

  /** A chat that closed: its notifications (both members') are read, nothing links to it. */
  async function retireNotifications(tx: Database, a: string, b: string, matchIds: string[]) {
    if (matchIds.length === 0) return;
    await sql`update public.notifications set read_at = now()
               where user_id in (${a}, ${b}) and read_at is null
                 and params ->> 'matchId' = any(${matchIds}::text[])`.execute(tx);
  }

  return {
    async report(reporterId, r) {
      return db.transaction().execute(async (tx) => {
        const t = await target(tx, reporterId, r);
        if (!t) return { status: 'not_found' };
        // The chat it came from: the reporter's own (with that member, for a member). The server
        // finds it too (a message's chat, the pair's match), so it is kept for moderators whether
        // or not the app said where the report came from. Locked FOR SHARE: the daily purge (SKIP
        // LOCKED) leaves it alone while the report is filed.
        if (r.matchId && t.matchId && r.matchId !== t.matchId) return { status: 'not_found' };
        const wanted = r.matchId ?? t.matchId ?? null;
        let matchId: string | null = null;
        if (wanted) {
          const { rows } = await sql<{ id: string }>`
            select m.id from public.matches m
             where m.id = ${wanted} and ${reporterId} in (m.user_a, m.user_b)
               and (${t.userId}::uuid is null or ${t.userId}::uuid in (m.user_a, m.user_b))
             for share`.execute(tx);
          if (!rows[0]) return { status: 'not_found' };
          matchId = rows[0].id;
        } else if (r.targetType === 'user' && t.userId) {
          const { rows } = await sql<{ id: string }>`
            select m.id from public.matches m
             where m.user_a = least(${reporterId}::uuid, ${t.userId}::uuid)
               and m.user_b = greatest(${reporterId}::uuid, ${t.userId}::uuid)
             for share`.execute(tx);
          matchId = rows[0]?.id ?? null;
        }
        // One open report per target: a second at the same time finds the first, never fails.
        const { rows: inserted } = await sql<{ id: string }>`
          insert into public.reports (reporter_id, target_type, target_id, target_user_id, match_id,
                                      reason, details, priority)
          values (${reporterId}, ${r.targetType}::public.report_target, ${r.targetId}, ${t.userId},
                  ${matchId}, ${r.reason}::public.report_reason, ${r.details ?? null},
                  ${reportPriority(r.reason)})
          on conflict (reporter_id, target_type, target_id) where status in ('open', 'in_review')
          do nothing
          returning id`.execute(tx);
        if (!inserted[0]) {
          // Reported again: the open report keeps the most serious reason given (a safety reason
          // moves it up the queue); details already given are kept.
          const raised =
            await sql`update public.reports set reason = ${r.reason}::public.report_reason,
                                              priority = ${reportPriority(r.reason)}
                     where reporter_id = ${reporterId} and target_type = ${r.targetType}::public.report_target
                       and target_id = ${r.targetId} and status in ('open', 'in_review')
                       and priority > ${reportPriority(r.reason)}`.execute(tx);
          const existing = await tx
            .selectFrom('reports')
            .select('id')
            .where('reporter_id', '=', reporterId)
            .where('target_type', '=', r.targetType)
            .where('target_id', '=', r.targetId)
            .where('status', 'in', ['open', 'in_review'])
            .executeTakeFirstOrThrow();
          // Moved up to safety priority: alerts like a new safety report (routes.ts).
          const escalated = Number(raised.numAffectedRows ?? 0) > 0;
          return { status: 'ok', created: false, escalated, reportId: existing.id };
        }
        const made = inserted[0];
        // A broker report is a broker signal too (FR-CHAT-05; docs/04 §6.10): one per reporter and
        // member, however many of their listings and messages are reported, so that the three it
        // takes to pause an account (migration 0058) are three different people.
        if (r.reason === 'broker' && t.userId) {
          await sql`select pg_advisory_xact_lock(hashtextextended(${`broker:${reporterId}:${t.userId}`}, 0))`.execute(
            tx,
          );
          await sql`
            insert into private.broker_signals (user_id, signal, weight, details)
            select ${t.userId}, 'report', 20, jsonb_build_object('reportId', ${made.id}::text)
             where not exists (
               select 1 from private.broker_signals b
                 join public.reports p on p.id::text = b.details->>'reportId'
                where b.user_id = ${t.userId} and b.signal = 'report'
                  and p.reporter_id = ${reporterId})`.execute(tx);
        }
        return { status: 'ok', created: true, escalated: false, reportId: made.id };
      });
    },

    async myReports(userId) {
      const rows = await db
        .selectFrom('reports')
        .select(['id', 'target_type', 'reason', 'status', 'action', 'created_at'])
        .where('reporter_id', '=', userId)
        .orderBy('created_at', 'desc')
        .limit(50)
        .execute();
      return rows.map((r) => ({
        id: r.id,
        targetType: r.target_type,
        reason: r.reason,
        status: r.status === 'open' || r.status === 'in_review' ? r.status : 'closed',
        outcome:
          r.status === 'actioned' && r.action && r.action !== 'none'
            ? 'action_taken'
            : r.status === 'actioned' || r.status === 'dismissed'
              ? 'no_action'
              : null,
        createdAt: r.created_at.toISOString(),
      }));
    },

    async block(blockerId, userId) {
      return db.transaction().execute(async (tx) => {
        if (!(await knownMember(tx, blockerId, userId))) return { status: 'not_found' };
        const inserted = await tx
          .insertInto('blocks')
          .values({ blocker_id: blockerId, blocked_id: userId })
          .onConflict((oc) => oc.columns(['blocker_id', 'blocked_id']).doNothing())
          .returning('created_at')
          .executeTakeFirst();
        // Any match between them ends now: their chat is gone for both (FR-CHAT-06).
        const closed = await sql<{ id: string }>`update public.matches
                     set status = 'closed', closed_reason = 'blocked', closed_by = ${blockerId},
                         closed_at = now()
                   where user_a = least(${blockerId}::uuid, ${userId}::uuid)
                     and user_b = greatest(${blockerId}::uuid, ${userId}::uuid)
                     and status <> 'closed'
                 returning id`.execute(tx);
        await retireNotifications(
          tx,
          blockerId,
          userId,
          closed.rows.map((m) => m.id),
        );
        // Closed by an unmatch just before (or at the same moment): a block keeps the chat for
        // the longer time, as any block does.
        await sql`update public.matches set closed_reason = 'blocked'
                   where user_a = least(${blockerId}::uuid, ${userId}::uuid)
                     and user_b = greatest(${blockerId}::uuid, ${userId}::uuid)
                     and status = 'closed' and closed_reason = 'unmatched'
                     and chat_purged_at is null`.execute(tx);
        return { status: 'ok', created: !!inserted };
      });
    },

    async unblock(blockerId, userId) {
      const r = await db
        .deleteFrom('blocks')
        .where('blocker_id', '=', blockerId)
        .where('blocked_id', '=', userId)
        .executeTakeFirst();
      return Number(r.numDeletedRows) > 0;
    },

    async blocks(userId) {
      const rows = await db
        .selectFrom('blocks as b')
        .innerJoin('profiles as p', 'p.id', 'b.blocked_id')
        .select(['b.blocked_id', 'p.display_name', 'b.created_at'])
        .where('b.blocker_id', '=', userId)
        .where('p.deleted_at', 'is', null)
        .orderBy('b.created_at', 'desc')
        .execute();
      return rows.map((r) => ({
        userId: r.blocked_id,
        displayName: r.display_name,
        blockedAt: r.created_at,
      }));
    },

    async unmatch(matchId, callerId) {
      return db.transaction().execute(async (tx) => {
        const { rows } = await sql<{ status: string; other_id: string }>`
          select m.status,
                 case when m.user_a = ${callerId} then m.user_b else m.user_a end as other_id
            from public.matches m
           where m.id = ${matchId} and ${callerId} in (m.user_a, m.user_b)
             and not exists (select 1 from public.blocks b
                              where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
                                 or (b.blocker_id = m.user_b and b.blocked_id = m.user_a))
           for update of m`.execute(tx);
        const m = rows[0];
        if (!m) return { status: 'not_found' };
        if (m.status === 'closed') return { status: 'ok', closedNow: false };
        await sql`update public.matches
                     set status = 'closed', closed_reason = 'unmatched', closed_by = ${callerId},
                         closed_at = now()
                   where id = ${matchId}`.execute(tx);
        await retireNotifications(tx, callerId, m.other_id, [matchId]);
        // The other member learns only that the Rishta ended (never who ended it, or why).
        await tx
          .insertInto('notifications')
          .values({
            user_id: m.other_id,
            type: 'match.ended',
            title_key: 'notifications.match.ended',
            params: JSON.stringify({ matchId }),
            deep_link: 'flatrimony://rishtas',
          })
          .execute();
        return { status: 'ok', closedNow: true };
      });
    },
  };
}

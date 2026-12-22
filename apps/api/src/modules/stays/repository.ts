/**
 * Stays in Postgres (v1.1; FR-PASS-02; docs/05 §8.16; docs/04 §6.8).
 *
 *   * Start: a verified member of a "Rishta pakka" (moving_in) match starts a stay with a start date;
 *     both members join on that date, the starter confirmed. One stay per match; a member is in one
 *     stay at a time (pending or active, not left).
 *   * Confirm: the other member confirms; once everyone has, the stay is active.
 *     The room it started from is filled then: its listing is paused, and its owner told.
 *   * Leave: a member leaves with a date. Leaving a stay nobody else confirmed calls it off (deleted:
 *     it never happened). In an active stay a later date is a plan they can take back: they keep the
 *     home until that day is over, then the worker moves them out. Once fewer than two remain the
 *     stay ends on that date and the last member leaves with it (private.leave_stay, migration 0067).
 *   * Remove: when everyone else living there agrees (at least two people), a member is moved out.
 *
 * Each write is one transaction; the match row (start) or the stay row (confirm, leave) is locked
 * first. Dates are checked on the database's clock in IST. Notifications carry ids only.
 */
import { sql } from 'kysely';
import { REVIEW_LIMITS, STAY_LIMITS } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

export interface StayMemberRow {
  userId: string;
  displayName: string;
  joinedOn: string;
  leftOn: string | null;
  leavingOn: string | null;
  confirmed: boolean;
  removal: { votes: number; needed: number; mine: boolean } | null;
}

export interface StayRow {
  id: string;
  status: 'pending_confirmation' | 'active' | 'ended';
  matchId: string | null;
  listingId: string | null;
  startedOn: string;
  endedOn: string | null;
  createdBy: string | null;
  createdAt: Date;
  members: StayMemberRow[];
}

export type StartOutcome =
  | { status: 'ok'; stay: StayRow }
  | { status: 'not_found' }
  | { status: 'suspended' }
  | { status: 'verification_required' }
  | { status: 'verification_other' }
  | { status: 'not_moving_in' }
  /** This match already has a stay (returned so the caller can show it). */
  | { status: 'exists'; stay: StayRow | null }
  | { status: 'already_in_stay' }
  | { status: 'invalid_date' };

export type ConfirmOutcome =
  { status: 'ok'; stay: StayRow } | { status: 'not_found' } | { status: 'not_pending' };

export type LeaveOutcome =
  { status: 'ok'; stay: StayRow | null } | { status: 'not_found' } | { status: 'invalid_date' };

export interface StaysRepository {
  start(callerId: string, matchId: string, startedOn: string): Promise<StartOutcome>;
  confirm(stayId: string, callerId: string): Promise<ConfirmOutcome>;
  /** The caller's stay they have not left, or null. */
  current(callerId: string): Promise<StayRow | null>;
  leave(stayId: string, callerId: string, leftOn: string): Promise<LeaveOutcome>;
  /** Takes back a planned move-out; `replaced` once someone has agreed to take the room. */
  stayOn(
    stayId: string,
    callerId: string,
  ): Promise<{ status: 'ok'; stay: StayRow } | { status: 'not_found' } | { status: 'replaced' }>;
  /** The caller agrees (or no longer agrees) that a housemate should be removed. */
  voteRemoval(
    stayId: string,
    callerId: string,
    targetId: string,
    agree: boolean,
  ): Promise<
    | { status: 'ok'; stay: StayRow; removed: boolean }
    | { status: 'not_found' }
    | { status: 'too_few' }
  >;
}

const IST_TODAY = sql`(now() at time zone 'Asia/Kolkata')::date`;

/** Whether a date is within the allowed window around today (IST). */
async function inWindow(tx: Database, day: string, notBefore?: string) {
  const { rows } = await sql<{ ok: boolean }>`
    select ${day}::date between ${IST_TODAY} - ${STAY_LIMITS.maxPastDays}::int
                            and ${IST_TODAY} + ${STAY_LIMITS.maxAheadDays}::int
           ${notBefore ? sql`and ${day}::date >= ${notBefore}::date` : sql``} as ok`.execute(tx);
  return rows[0]?.ok === true;
}

async function stayById(tx: Database, stayId: string, callerId: string): Promise<StayRow | null> {
  const { rows } = await sql<{
    id: string;
    status: StayRow['status'];
    origin_match_id: string | null;
    listing_id: string | null;
    started_on: string;
    ended_on: string | null;
    created_by: string | null;
    created_at: Date | string;
  }>`select id, status, origin_match_id, listing_id, started_on::text as started_on,
            ended_on::text as ended_on, created_by, created_at
       from public.stays where id = ${stayId}`.execute(tx);
  const s = rows[0];
  if (!s) return null;
  const members = await sql<{
    user_id: string;
    display_name: string;
    joined_on: string;
    left_on: string | null;
    leaving_on: string | null;
    confirmed: boolean;
    living: boolean;
    voters: string[];
  }>`select sm.user_id, p.display_name, sm.joined_on::text as joined_on,
            sm.left_on::text as left_on, sm.leaving_on::text as leaving_on,
            sm.confirmed_at is not null as confirmed,
            sm.left_on is null and sm.joined_on <= ${IST_TODAY} as living,
            array(select v.voter_id::text from public.stay_removal_votes v
                   where v.stay_id = sm.stay_id and v.target_id = sm.user_id) as voters
       from public.stay_members sm join public.profiles p on p.id = sm.user_id
      where sm.stay_id = ${stayId}
      order by sm.joined_on, sm.confirmed_at nulls last, sm.user_id`.execute(tx);
  // Those who can agree to remove someone: everyone else living there now.
  const living = members.rows.filter((m) => m.living).map((m) => m.user_id);
  const removalOf = (m: (typeof members.rows)[number]): StayMemberRow['removal'] => {
    const others = living.filter((id) => id !== m.user_id);
    if (s.status !== 'active' || m.left_on || m.user_id === callerId) return null;
    if (others.length < 2 || !others.includes(callerId)) return null;
    return {
      votes: others.filter((id) => m.voters.includes(id)).length,
      needed: others.length,
      mine: m.voters.includes(callerId),
    };
  };
  return {
    id: s.id,
    status: s.status,
    matchId: s.origin_match_id,
    listingId: s.listing_id,
    startedOn: s.started_on,
    endedOn: s.ended_on,
    createdBy: s.created_by,
    createdAt: s.created_at instanceof Date ? s.created_at : new Date(s.created_at),
    members: members.rows.map((m) => ({
      userId: m.user_id,
      displayName: m.display_name,
      joinedOn: m.joined_on,
      leftOn: m.left_on,
      leavingOn: m.leaving_on,
      confirmed: m.confirmed,
      removal: removalOf(m),
    })),
  };
}

async function notify(tx: Database, userIds: string[], stayId: string, type: string) {
  if (userIds.length === 0) return;
  await tx
    .insertInto('notifications')
    .values(
      userIds.map((userId) => ({
        user_id: userId,
        type,
        // stay.confirm_requested → notifications.stay.confirmRequested
        title_key: `notifications.${type.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())}`,
        params: JSON.stringify({ stayId }),
        deep_link: 'flatrimony://stay',
      })),
    )
    .execute();
}

/** The caller as a member of the stay, with the stay locked; null when not a member. */
async function lockMembership(tx: Database, stayId: string, callerId: string) {
  const { rows } = await sql<{
    status: StayRow['status'];
    joined_on: string;
    left_on: string | null;
    leaving_on: string | null;
    confirmed: boolean;
  }>`select s.status, sm.joined_on::text as joined_on, sm.left_on::text as left_on,
            sm.leaving_on::text as leaving_on,
            sm.confirmed_at is not null as confirmed
       from public.stays s
       join public.stay_members sm on sm.stay_id = s.id and sm.user_id = ${callerId}
      where s.id = ${stayId}
      for update of s`.execute(tx);
  return rows[0] ?? null;
}

export function pgStaysRepository(db: Database): StaysRepository {
  return {
    async start(callerId, matchId, startedOn) {
      return db
        .transaction()
        .execute(async (tx): Promise<StartOutcome> => {
          const { rows } = await sql<{
            status: string;
            listing_id: string | null;
            other_id: string;
            blocked: boolean;
            caller_verified: boolean;
            caller_suspended: boolean;
            other_verified: boolean;
          }>`
          select m.status,
                 -- The match's room, or the one its owner showed in a person match (0057).
                 coalesce(m.listing_id, (select mr.listing_id from public.match_rooms mr
                                          where mr.match_id = m.id)) as listing_id,
                 case when m.user_a = ${callerId} then m.user_b else m.user_a end as other_id,
                 exists (select 1 from public.blocks b
                          where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
                             or (b.blocker_id = m.user_b and b.blocked_id = m.user_a)) as blocked,
                 me.is_identity_verified as caller_verified,
                 coalesce(me.suspended_until > now(), false) as caller_suspended,
                 o.is_identity_verified and o.deleted_at is null as other_verified
            from public.matches m
            join public.profiles me on me.id = ${callerId} and me.deleted_at is null
            join public.profiles o
              on o.id = case when m.user_a = ${callerId} then m.user_b else m.user_a end
           where m.id = ${matchId} and ${callerId} in (m.user_a, m.user_b)
           for update of m`.execute(tx);
          const m = rows[0];
          if (!m || m.blocked) return { status: 'not_found' as const };
          if (m.caller_suspended) return { status: 'suspended' as const };
          if (!m.caller_verified) return { status: 'verification_required' as const };
          if (!m.other_verified) return { status: 'verification_other' as const };
          const existing = await sql<{ id: string }>`
          select id from public.stays where origin_match_id = ${matchId}`.execute(tx);
          if (existing.rows[0])
            return {
              status: 'exists' as const,
              stay: await stayById(tx, existing.rows[0].id, callerId),
            };
          if (m.status !== 'moving_in') return { status: 'not_moving_in' as const };
          if (!(await inWindow(tx, startedOn))) return { status: 'invalid_date' as const };
          const busy = await sql<{ n: string }>`
          select count(*) as n from public.stay_members
           where user_id in (${callerId}, ${m.other_id}) and left_on is null`.execute(tx);
          if (Number(busy.rows[0]?.n ?? 0) > 0) return { status: 'already_in_stay' as const };
          const created = await sql<{ id: string }>`
          insert into public.stays (listing_id, origin_match_id, started_on, created_by)
          values (${m.listing_id}, ${matchId}, ${startedOn}::date, ${callerId})
          returning id`.execute(tx);
          const id = created.rows[0]!.id;
          await sql`
          insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at) values
            (${id}, ${callerId}, ${startedOn}::date, now()),
            (${id}, ${m.other_id}, ${startedOn}::date, null)`.execute(tx);
          await notify(tx, [m.other_id], id, 'stay.confirm_requested');
          return { status: 'ok' as const, stay: (await stayById(tx, id, callerId))! };
        })
        .catch((e: unknown): StartOutcome => {
          // Two starts at once for the same members: the unique indexes keep one; the other is told
          // they are already in a stay.
          if ((e as { code?: string }).code === '23505') return { status: 'already_in_stay' };
          throw e;
        });
    },

    async confirm(stayId, callerId) {
      return db.transaction().execute(async (tx) => {
        const me = await lockMembership(tx, stayId, callerId);
        if (!me || me.left_on) return { status: 'not_found' as const };
        if (me.confirmed)
          return { status: 'ok' as const, stay: (await stayById(tx, stayId, callerId))! };
        if (me.status !== 'pending_confirmation') return { status: 'not_pending' as const };
        await sql`update public.stay_members set confirmed_at = now()
                   where stay_id = ${stayId} and user_id = ${callerId}`.execute(tx);
        const waiting = await sql<{ n: string }>`select count(*) as n from public.stay_members
          where stay_id = ${stayId} and confirmed_at is null and left_on is null`.execute(tx);
        if (Number(waiting.rows[0]?.n ?? 0) === 0) {
          await sql`update public.stays set status = 'active', activated_at = now()
                     where id = ${stayId}`.execute(tx);
          const others = await sql<{ user_id: string }>`select user_id from public.stay_members
            where stay_id = ${stayId} and user_id <> ${callerId}`.execute(tx);
          await notify(
            tx,
            others.rows.map((r) => r.user_id),
            stayId,
            'stay.active',
          );
          // The room is taken: nobody else should like it. Paused, so its owner can reopen it.
          await sql`
            with filled as (
              update public.listings l set status = 'paused'
                from public.stays s
               where s.id = ${stayId} and l.id = s.listing_id and l.status = 'active'
                 and l.deleted_at is null
              returning l.id, l.owner_id)
            insert into public.notifications (user_id, type, title_key, params, deep_link)
            select owner_id, 'listing.filled', 'notifications.listing.filled',
                   jsonb_build_object('listingId', id::text), 'flatrimony://my-flat'
              from filled`.execute(tx);
        }
        return { status: 'ok' as const, stay: (await stayById(tx, stayId, callerId))! };
      });
    },

    async current(callerId) {
      const { rows } = await sql<{ stay_id: string }>`
        select sm.stay_id from public.stay_members sm
         where sm.user_id = ${callerId} and sm.left_on is null`.execute(db);
      return rows[0] ? stayById(db, rows[0].stay_id, callerId) : null;
    },

    async leave(stayId, callerId, leftOn) {
      return db.transaction().execute((tx) => leaveStayIn(tx, stayId, callerId, leftOn));
    },

    async stayOn(stayId, callerId) {
      return db.transaction().execute(async (tx) => {
        const me = await lockMembership(tx, stayId, callerId);
        if (!me || me.left_on) return { status: 'not_found' as const };
        if (me.leaving_on && (await replacedIn(tx, stayId, callerId)))
          return { status: 'replaced' as const };
        if (me.leaving_on) {
          await sql`update public.stay_members set leaving_on = null
                     where stay_id = ${stayId} and user_id = ${callerId}`.execute(tx);
          await notify(tx, await othersIn(tx, stayId, callerId), stayId, 'stay.member_staying');
        }
        return { status: 'ok' as const, stay: (await stayById(tx, stayId, callerId))! };
      });
    },

    async voteRemoval(stayId, callerId, targetId, agree) {
      return db.transaction().execute(async (tx) => {
        const me = await lockMembership(tx, stayId, callerId);
        if (!me || me.left_on || me.status !== 'active' || targetId === callerId)
          return { status: 'not_found' as const };
        const before = (await stayById(tx, stayId, callerId))!;
        const target = before.members.find((m) => m.userId === targetId && !m.leftOn);
        if (!target) return { status: 'not_found' as const };
        if (!target.removal) return { status: 'too_few' as const };
        if (agree)
          await sql`insert into public.stay_removal_votes (stay_id, target_id, voter_id)
                    values (${stayId}, ${targetId}, ${callerId}) on conflict do nothing`.execute(
            tx,
          );
        else
          await sql`delete from public.stay_removal_votes where stay_id = ${stayId}
                     and target_id = ${targetId} and voter_id = ${callerId}`.execute(tx);
        const stay = (await stayById(tx, stayId, callerId))!;
        const now = stay.members.find((m) => m.userId === targetId)!.removal!;
        if (now.votes < now.needed) return { status: 'ok' as const, stay, removed: false };
        await removeFromStayIn(tx, stayId, targetId);
        return {
          status: 'ok' as const,
          stay: (await stayById(tx, stayId, callerId))!,
          removed: true,
        };
      });
    },
  };
}

async function othersIn(tx: Database, stayId: string, callerId: string) {
  const { rows } = await sql<{ user_id: string }>`select user_id from public.stay_members
    where stay_id = ${stayId} and user_id <> ${callerId} and left_on is null`.execute(tx);
  return rows.map((r) => r.user_id);
}

/** Whether someone has agreed to take this member's room. */
async function replacedIn(tx: Database, stayId: string, userId: string) {
  const { rows } = await sql`select 1 from public.replacement_requests
    where stay_id = ${stayId} and leaving_user = ${userId} and status = 'filled'`.execute(tx);
  return rows.length > 0;
}

/** Moves a member out of an active stay today: their housemates agreed, or an admin decided. */
export async function removeFromStayIn(tx: Database, stayId: string, userId: string) {
  await sql`select private.leave_stay(${stayId}, ${userId}, ${IST_TODAY},
                                      ${REVIEW_LIMITS.revealDays}::int)`.execute(tx);
  await notify(tx, [userId], stayId, 'stay.removed');
}

/**
 * A member leaves a stay, inside the caller's transaction. `leftOn` null (account deletion) leaves
 * today in IST, or on the joining day if that is later, with no window check.
 */
export async function leaveStayIn(
  tx: Database,
  stayId: string,
  callerId: string,
  leftOn: string | null,
): Promise<LeaveOutcome> {
  const me = await lockMembership(tx, stayId, callerId);
  if (!me || me.left_on) return { status: 'not_found' };
  if (me.status === 'pending_confirmation') {
    // Called off before everyone confirmed: it never happened.
    const others = await othersIn(tx, stayId, callerId);
    await sql`delete from public.stays where id = ${stayId}`.execute(tx);
    await notify(tx, others, stayId, 'stay.called_off');
    return { status: 'ok', stay: null };
  }
  if (leftOn !== null) {
    if (!(await inWindow(tx, leftOn, me.joined_on))) return { status: 'invalid_date' };
    const { rows } = await sql<{ later: boolean }>`
      select ${leftOn}::date > ${IST_TODAY} as later`.execute(tx);
    if (rows[0]!.later) {
      // Someone moves in on the planned day: leaving earlier is fine, later is not.
      if (me.leaving_on && leftOn > me.leaving_on && (await replacedIn(tx, stayId, callerId)))
        return { status: 'invalid_date' };
      if (leftOn !== me.leaving_on) {
        await sql`update public.stay_members set leaving_on = ${leftOn}::date
                   where stay_id = ${stayId} and user_id = ${callerId}`.execute(tx);
        await notify(tx, await othersIn(tx, stayId, callerId), stayId, 'stay.member_leaving');
      }
      return { status: 'ok', stay: await stayById(tx, stayId, callerId) };
    }
  }
  // Moving out opens a review round for everyone who lived there that day (FR-PASS-03). Not for
  // a deleted account: it cannot answer.
  const day = leftOn !== null ? sql`${leftOn}::date` : IST_TODAY;
  await sql`select private.leave_stay(${stayId}, ${callerId}, ${day},
              ${leftOn === null ? null : REVIEW_LIMITS.revealDays}::int)`.execute(tx);
  return { status: 'ok', stay: await stayById(tx, stayId, callerId) };
}

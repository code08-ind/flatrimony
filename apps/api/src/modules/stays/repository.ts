/**
 * Stays in Postgres (v1.1; FR-PASS-02; docs/05 §8.16; docs/04 §6.8).
 *
 *   * Start: a verified member of a "Rishta pakka" (moving_in) match starts a stay with a start date;
 *     both members join on that date, the starter confirmed. One stay per match; a member is in one
 *     stay at a time (pending or active, not left).
 *   * Confirm: the other member confirms; once everyone has, the stay is active.
 *   * Leave: a member leaves with a date. Leaving a stay nobody else confirmed calls it off (deleted:
 *     it never happened). In an active stay, once fewer than two remain the stay ends on that date
 *     and the last member leaves with it.
 *
 * Each write is one transaction; the match row (start) or the stay row (confirm, leave) is locked
 * first. Dates are checked on the database's clock in IST. Notifications carry ids only.
 */
import { sql } from 'kysely';
import { STAY_LIMITS } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';
import { dropFromChoresIn } from './chores-repository.js';
import { closeReplacementIn } from './replacements-repository.js';
import { openRoundIn } from './reviews-repository.js';

export interface StayMemberRow {
  userId: string;
  displayName: string;
  joinedOn: string;
  leftOn: string | null;
  confirmed: boolean;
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

async function stayById(tx: Database, stayId: string): Promise<StayRow | null> {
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
    confirmed: boolean;
  }>`select sm.user_id, p.display_name, sm.joined_on::text as joined_on,
            sm.left_on::text as left_on, sm.confirmed_at is not null as confirmed
       from public.stay_members sm join public.profiles p on p.id = sm.user_id
      where sm.stay_id = ${stayId}
      order by sm.joined_on, sm.confirmed_at nulls last, sm.user_id`.execute(tx);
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
      confirmed: m.confirmed,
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
    confirmed: boolean;
  }>`select s.status, sm.joined_on::text as joined_on, sm.left_on::text as left_on,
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
          select m.status, m.listing_id,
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
            return { status: 'exists' as const, stay: await stayById(tx, existing.rows[0].id) };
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
          return { status: 'ok' as const, stay: (await stayById(tx, id))! };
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
        if (me.confirmed) return { status: 'ok' as const, stay: (await stayById(tx, stayId))! };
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
        }
        return { status: 'ok' as const, stay: (await stayById(tx, stayId))! };
      });
    },

    async current(callerId) {
      const { rows } = await sql<{ stay_id: string }>`
        select sm.stay_id from public.stay_members sm
         where sm.user_id = ${callerId} and sm.left_on is null`.execute(db);
      return rows[0] ? stayById(db, rows[0].stay_id) : null;
    },

    async leave(stayId, callerId, leftOn) {
      return db.transaction().execute((tx) => leaveStayIn(tx, stayId, callerId, leftOn));
    },
  };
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
  const others = await sql<{ user_id: string }>`select user_id from public.stay_members
    where stay_id = ${stayId} and user_id <> ${callerId} and left_on is null`.execute(tx);
  const otherIds = others.rows.map((r) => r.user_id);
  if (me.status === 'pending_confirmation') {
    // Called off before everyone confirmed: it never happened.
    await sql`delete from public.stays where id = ${stayId}`.execute(tx);
    await notify(tx, otherIds, stayId, 'stay.called_off');
    return { status: 'ok', stay: null };
  }
  if (leftOn !== null && !(await inWindow(tx, leftOn, me.joined_on)))
    return { status: 'invalid_date' };
  const day = leftOn !== null ? sql`${leftOn}::date` : IST_TODAY;
  await sql`update public.stay_members set left_on = greatest(joined_on, ${day})
             where stay_id = ${stayId} and user_id = ${callerId}`.execute(tx);
  // Moving out opens a review round for everyone who lived there that day (FR-PASS-03). Not for
  // a deleted account: it cannot answer.
  if (leftOn !== null) await openRoundIn(tx, stayId, 'move_out', leftOn, [callerId, ...otherIds]);
  // Someone who leaves without a replacement, or a stay that ends, is not looking for one any more.
  await closeReplacementIn(tx, stayId, otherIds.length < 2 ? null : callerId);
  if (otherIds.length < 2) {
    // Fewer than two remain: the stay ends that day, and the last member leaves with it.
    await sql`update public.stay_members set left_on = greatest(joined_on, ${day})
               where stay_id = ${stayId} and left_on is null`.execute(tx);
    await sql`update public.stays set status = 'ended', ended_on = greatest(started_on, ${day})
               where id = ${stayId}`.execute(tx);
    await notify(tx, otherIds, stayId, 'stay.ended');
  } else {
    // The others keep sharing chores without them (FR-HOME-01).
    await dropFromChoresIn(tx, stayId, callerId);
    await notify(tx, otherIds, stayId, 'stay.member_left');
  }
  return { status: 'ok', stay: await stayById(tx, stayId) };
}

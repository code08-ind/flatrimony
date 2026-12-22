/**
 * The replacement finder in Postgres (v1.1; FR-REPL-01..03; docs/05 §8.18; docs/04 §15.36).
 *
 *   * Start: a member living in an active stay, with someone staying on, gives their move-out date
 *     (today to 60 days ahead). One open request per stay. If the stay has a listing it is copied
 *     (details, rules, costs; not photos or video) as a draft the leaving member owns; otherwise
 *     they link one of their own listings.
 *   * Candidates: members who liked that listing after the request started, not living there, no
 *     block with anyone staying.
 *   * Approvals: each remaining member approves or rejects each candidate. When all approve, the
 *     request is filled: the candidate joins the stay on the move-out date, the leaving member's
 *     membership ends that day (a move-out review round opens for those who lived together), and
 *     the listing is paused.
 *   * Cancel: the leaving member; a copied draft goes with it.
 */
import { STAY_LIMITS } from '@flatrimony/shared';
import type { FieldCipher } from '@flatrimony/field-crypto';
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';
import { dropFromChoresIn } from './chores-repository.js';
import { openRoundIn } from './reviews-repository.js';

export interface ReplacementRow {
  id: string;
  stayId: string;
  status: 'open' | 'filled' | 'cancelled';
  moveOutOn: string;
  leavingUserId: string | null;
  leavingName: string | null;
  listingId: string | null;
  listingStatus: string | null;
  acceptedCandidateId: string | null;
  acceptedName: string | null;
  remaining: { userId: string; displayName: string }[];
  candidates: {
    userId: string;
    displayName: string;
    likedAt: Date;
    approvals: { approverId: string; verdict: 'approved' | 'rejected' }[];
    status: 'pending' | 'approved' | 'rejected';
  }[];
}

export type ReplacementStop =
  { status: 'not_found' } | { status: 'not_active' } | { status: 'closed' };

export interface ReplacementsRepository {
  /** The stay's open request (or the latest decided one) for a member living there; null if none. */
  current(stayId: string, callerId: string): Promise<ReplacementRow | null | 'not_found'>;
  start(
    stayId: string,
    callerId: string,
    moveOutOn: string,
  ): Promise<
    | { status: 'ok'; request: ReplacementRow }
    | ReplacementStop
    | { status: 'exists' }
    | { status: 'alone' }
    | { status: 'invalid_date' }
  >;
  linkListing(
    requestId: string,
    callerId: string,
    listingId: string,
  ): Promise<{ status: 'ok'; request: ReplacementRow } | ReplacementStop | { status: 'listing' }>;
  decide(
    requestId: string,
    callerId: string,
    candidateId: string,
    verdict: 'approved' | 'rejected',
  ): Promise<
    | { status: 'ok'; request: ReplacementRow; filled: boolean }
    | ReplacementStop
    | { status: 'not_candidate' }
    | { status: 'candidate_busy' }
  >;
  cancel(requestId: string, callerId: string): Promise<{ status: 'ok' } | ReplacementStop>;
}

const date = (v: Date | string) => (v instanceof Date ? v : new Date(v));
const IST_TODAY = sql`(now() at time zone 'Asia/Kolkata')::date`;

async function requestById(tx: Database, requestId: string): Promise<ReplacementRow | null> {
  const { rows } = await sql<{
    id: string;
    stay_id: string;
    status: ReplacementRow['status'];
    move_out_on: string;
    leaving_user: string | null;
    leaving_name: string | null;
    listing_id: string | null;
    listing_status: string | null;
    accepted_candidate: string | null;
    accepted_name: string | null;
    created_at: Date | string;
  }>`select r.id, r.stay_id, r.status::text as status, r.move_out_on::text as move_out_on,
            r.leaving_user, lp.display_name as leaving_name, r.listing_id,
            l.status::text as listing_status, r.accepted_candidate,
            ap.display_name as accepted_name, r.created_at
       from public.replacement_requests r
       left join public.profiles lp on lp.id = r.leaving_user
       left join public.profiles ap on ap.id = r.accepted_candidate
       left join public.listings l on l.id = r.listing_id and l.deleted_at is null
      where r.id = ${requestId}`.execute(tx);
  const r = rows[0];
  if (!r) return null;
  const remaining = (
    await sql<{ user_id: string; display_name: string }>`
      select sm.user_id, p.display_name from public.stay_members sm
        join public.profiles p on p.id = sm.user_id and p.deleted_at is null
       where sm.stay_id = ${r.stay_id} and sm.left_on is null
         and sm.user_id is distinct from ${r.leaving_user}
       order by p.display_name, sm.user_id`.execute(tx)
  ).rows.map((m) => ({ userId: m.user_id, displayName: m.display_name }));
  const remainingIds = remaining.map((m) => m.userId);
  const candidates = r.listing_id
    ? (
        await sql<{ user_id: string; display_name: string; liked_at: Date | string }>`
          select s.swiper_id as user_id, p.display_name, max(s.created_at) as liked_at
            from public.swipes s
            join public.profiles p on p.id = s.swiper_id and p.deleted_at is null
           where s.listing_id = ${r.listing_id} and s.action in ('like', 'super_like')
             and s.created_at >= ${r.created_at}
             and not exists (select 1 from public.stay_members sm
                              where sm.stay_id = ${r.stay_id} and sm.user_id = s.swiper_id)
             and not exists (select 1 from public.blocks b
                              where (b.blocker_id = s.swiper_id and b.blocked_id = any(${remainingIds}::uuid[]))
                                 or (b.blocked_id = s.swiper_id and b.blocker_id = any(${remainingIds}::uuid[])))
           group by s.swiper_id, p.display_name
           order by max(s.created_at), s.swiper_id
           limit 50`.execute(tx)
      ).rows
    : [];
  const approvals = (
    await sql<{ candidate_id: string; approver_id: string; verdict: 'approved' | 'rejected' }>`
      select candidate_id, approver_id, verdict::text as verdict from public.replacement_approvals
       where request_id = ${requestId}`.execute(tx)
  ).rows;
  return {
    id: r.id,
    stayId: r.stay_id,
    status: r.status,
    moveOutOn: r.move_out_on,
    leavingUserId: r.leaving_user,
    leavingName: r.leaving_name,
    listingId: r.listing_status ? r.listing_id : null,
    listingStatus: r.listing_status,
    acceptedCandidateId: r.accepted_candidate,
    acceptedName: r.accepted_name,
    remaining,
    candidates: candidates.map((c) => {
      const mine = approvals
        .filter((a) => a.candidate_id === c.user_id && remainingIds.includes(a.approver_id))
        .map((a) => ({ approverId: a.approver_id, verdict: a.verdict }));
      const status = mine.some((a) => a.verdict === 'rejected')
        ? ('rejected' as const)
        : remainingIds.length > 0 &&
            remainingIds.every((id) =>
              mine.some((a) => a.approverId === id && a.verdict === 'approved'),
            )
          ? ('approved' as const)
          : ('pending' as const);
      return {
        userId: c.user_id,
        displayName: c.display_name,
        likedAt: date(c.liked_at),
        approvals: mine,
        status,
      };
    }),
  };
}

/** The request locked, with the caller's standing; null when not a member living there. */
async function lockRequest(tx: Database, requestId: string, callerId: string) {
  const { rows } = await sql<{
    stay_id: string;
    status: string;
    stay_status: string;
    leaving_user: string | null;
    listing_id: string | null;
    move_out_on: string;
  }>`select r.stay_id, r.status::text as status, s.status::text as stay_status, r.leaving_user,
            r.listing_id, r.move_out_on::text as move_out_on
       from public.replacement_requests r join public.stays s on s.id = r.stay_id
      where r.id = ${requestId}
        and exists (select 1 from public.stay_members sm where sm.stay_id = r.stay_id
                      and sm.user_id = ${callerId} and sm.left_on is null)
      for update of r, s`.execute(tx);
  return rows[0] ?? null;
}

async function notify(tx: Database, userIds: string[], stayId: string, type: string) {
  if (!userIds.length) return;
  await sql`
    insert into public.notifications (user_id, type, title_key, params, deep_link)
    select u, ${type},
           ${`notifications.${type.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())}`},
           jsonb_build_object('stayId', ${stayId}::text), 'flatrimony://stay'
      from unnest(${userIds}::uuid[]) as u`.execute(tx);
}

/** Ends an open request; a draft copied for it goes too (a published listing stays its owner's). */
async function cancelIn(tx: Database, requestId: string, listingId: string | null) {
  await sql`update public.replacement_requests set status = 'cancelled', decided_at = now()
             where id = ${requestId}`.execute(tx);
  if (listingId)
    await sql`update public.listings set status = 'removed', deleted_at = now()
               where id = ${listingId} and status = 'draft' and deleted_at is null`.execute(tx);
}

/**
 * Cancels a stay's open request when it can no longer be filled: the leaving member has left
 * without a replacement (`leavingUser`), or the stay ended (null). Run inside the leave.
 */
export async function closeReplacementIn(tx: Database, stayId: string, leavingUser: string | null) {
  const { rows } = await sql<{ id: string; listing_id: string | null }>`
    select id, listing_id from public.replacement_requests
     where stay_id = ${stayId} and status = 'open'
       and (${leavingUser}::uuid is null or leaving_user = ${leavingUser}::uuid)
     for update`.execute(tx);
  for (const r of rows) await cancelIn(tx, r.id, r.listing_id);
}

export function pgReplacementsRepository(
  db: Database,
  deps: { cipher: FieldCipher },
): ReplacementsRepository {
  return {
    async current(stayId, callerId) {
      const member = await sql`select 1 from public.stay_members
        where stay_id = ${stayId} and user_id = ${callerId}`.execute(db);
      if (!member.rows.length) return 'not_found';
      const { rows } = await sql<{ id: string }>`
        select id from public.replacement_requests where stay_id = ${stayId}
         order by (status = 'open') desc, created_at desc limit 1`.execute(db);
      return rows[0] ? requestById(db, rows[0].id) : null;
    },

    async start(stayId, callerId, moveOutOn) {
      return db.transaction().execute(async (tx) => {
        const { rows } = await sql<{
          status: string;
          listing_id: string | null;
          current: boolean;
          others: number;
        }>`
          select s.status::text as status, s.listing_id,
                 exists (select 1 from public.stay_members sm where sm.stay_id = s.id
                           and sm.user_id = ${callerId} and sm.left_on is null) as current,
                 (select count(*)::int from public.stay_members sm where sm.stay_id = s.id
                    and sm.user_id <> ${callerId} and sm.left_on is null) as others
            from public.stays s where s.id = ${stayId} for update of s`.execute(tx);
        const s = rows[0];
        if (!s || !s.current) return { status: 'not_found' as const };
        if (s.status !== 'active') return { status: 'not_active' as const };
        if (s.others < 1) return { status: 'alone' as const };
        const ok = await sql<{ ok: boolean }>`select ${moveOutOn}::date between ${IST_TODAY}
          and ${IST_TODAY} + ${STAY_LIMITS.maxAheadDays}::int as ok`.execute(tx);
        if (!ok.rows[0]?.ok) return { status: 'invalid_date' as const };
        const open = await sql`select 1 from public.replacement_requests
          where stay_id = ${stayId} and status = 'open'`.execute(tx);
        if (open.rows.length) return { status: 'exists' as const };
        // The request first: it lets the leaving member own a listing for their room (FR-LST-01).
        const made = await sql<{ id: string }>`
          insert into public.replacement_requests (stay_id, leaving_user, move_out_on)
          values (${stayId}, ${callerId}, ${moveOutOn}::date) returning id`.execute(tx);
        const requestId = made.rows[0]!.id;
        // The stay's listing, copied as a draft the leaving member owns (no photos or video: they
        // add fresh ones in the editor).
        if (s.listing_id) {
          const copied = await sql<{ id: string }>`
            insert into public.listings
              (owner_id, status, title, description, area_id, location_exact, bhk,
               room_type, furnishing, available_from, min_lease_months, total_flatmates,
               current_flatmates, rent_per_person_inr, deposit_per_person_inr, offers_video_tour)
            select ${callerId}, 'draft', l.title, l.description, l.area_id, l.location_exact,
                   l.bhk, l.room_type, l.furnishing,
                   greatest(${moveOutOn}::date, ${IST_TODAY}), l.min_lease_months, l.total_flatmates,
                   least(l.current_flatmates, l.total_flatmates - 1), l.rent_per_person_inr,
                   l.deposit_per_person_inr, l.offers_video_tour
              from public.listings l where l.id = ${s.listing_id}
            returning id`.execute(tx);
          const listingId = copied.rows[0]?.id;
          if (listingId) {
            // The address is encrypted for its own listing (listings/repository.ts): sealed again.
            const from = await sql<{ address_enc: Buffer | null }>`
              select address_enc from public.listings where id = ${s.listing_id}`.execute(tx);
            const sealed = from.rows[0]?.address_enc;
            if (sealed) {
              const address = deps.cipher.encrypt(
                deps.cipher.decrypt(sealed, s.listing_id),
                listingId,
              );
              await sql`update public.listings set address_enc = ${address}
                         where id = ${listingId}`.execute(tx);
            }
            await sql`insert into public.listing_rules
                        (listing_id, bachelors_allowed, food_rule, guests_rule, pets_allowed, smoking_allowed, gender_rule)
                      select ${listingId}, bachelors_allowed, food_rule, guests_rule, pets_allowed, smoking_allowed, gender_rule
                        from public.listing_rules where listing_id = ${s.listing_id}`.execute(tx);
            await sql`insert into public.listing_costs
                        (listing_id, maintenance_inr, electricity_estimate_inr, wifi_inr, help_inr,
                         other_recurring_inr, one_time_costs)
                      select ${listingId}, maintenance_inr, electricity_estimate_inr, wifi_inr, help_inr,
                             other_recurring_inr, one_time_costs
                        from public.listing_costs where listing_id = ${s.listing_id}`.execute(tx);
            await sql`update public.replacement_requests set listing_id = ${listingId}
                       where id = ${requestId}`.execute(tx);
          }
        }
        const others = (
          await sql<{ user_id: string }>`select user_id from public.stay_members
            where stay_id = ${stayId} and left_on is null and user_id <> ${callerId}`.execute(tx)
        ).rows.map((r) => r.user_id);
        await notify(tx, others, stayId, 'stay.replacement_started');
        return { status: 'ok' as const, request: (await requestById(tx, requestId))! };
      });
    },

    async linkListing(requestId, callerId, listingId) {
      return db.transaction().execute(async (tx) => {
        const r = await lockRequest(tx, requestId, callerId);
        if (!r || r.leaving_user !== callerId) return { status: 'not_found' as const };
        if (r.status !== 'open') return { status: 'closed' as const };
        const own = await sql`select 1 from public.listings where id = ${listingId}
          and owner_id = ${callerId} and deleted_at is null`.execute(tx);
        if (!own.rows.length) return { status: 'listing' as const };
        await sql`update public.replacement_requests set listing_id = ${listingId}
                   where id = ${requestId}`.execute(tx);
        return { status: 'ok' as const, request: (await requestById(tx, requestId))! };
      });
    },

    async decide(requestId, callerId, candidateId, verdict) {
      return db.transaction().execute(async (tx) => {
        const r = await lockRequest(tx, requestId, callerId);
        // Only those staying decide; the leaving member does not.
        if (!r || r.leaving_user === callerId) return { status: 'not_found' as const };
        if (r.status !== 'open') return { status: 'closed' as const };
        if (r.stay_status !== 'active') return { status: 'not_active' as const };
        const before = (await requestById(tx, requestId))!;
        if (!before.candidates.some((c) => c.userId === candidateId))
          return { status: 'not_candidate' as const };
        await sql`
          insert into public.replacement_approvals (request_id, candidate_id, approver_id, verdict)
          values (${requestId}, ${candidateId}, ${callerId}, ${verdict}::public.approval_verdict)
          on conflict (request_id, candidate_id, approver_id)
          do update set verdict = excluded.verdict, decided_at = now()`.execute(tx);
        const after = (await requestById(tx, requestId))!;
        const candidate = after.candidates.find((c) => c.userId === candidateId)!;
        if (candidate.status !== 'approved')
          return { status: 'ok' as const, request: after, filled: false };

        // Everyone staying approved: the candidate joins; the leaving member moves out that day.
        const busy = await sql`select 1 from public.stay_members
          where user_id = ${candidateId} and left_on is null`.execute(tx);
        if (busy.rows.length) return { status: 'candidate_busy' as const };
        const livedTogether = [r.leaving_user, ...after.remaining.map((m) => m.userId)].filter(
          (u): u is string => !!u,
        );
        if (r.leaving_user) {
          await sql`update public.stay_members set left_on = greatest(joined_on, ${r.move_out_on}::date)
                     where stay_id = ${r.stay_id} and user_id = ${r.leaving_user}`.execute(tx);
          // As when a member leaves (repository.ts): the others share the chores without them.
          await dropFromChoresIn(tx, r.stay_id, r.leaving_user);
        }
        await openRoundIn(tx, r.stay_id, 'move_out', r.move_out_on, livedTogether);
        await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
                  values (${r.stay_id}, ${candidateId}, ${r.move_out_on}::date, now())`.execute(tx);
        await sql`update public.replacement_requests
                     set status = 'filled', accepted_candidate = ${candidateId}, decided_at = now()
                   where id = ${requestId}`.execute(tx);
        if (r.listing_id)
          await sql`update public.listings set status = 'paused'
                     where id = ${r.listing_id} and status = 'active'`.execute(tx);
        await notify(tx, [candidateId], r.stay_id, 'stay.replacement_accepted');
        await notify(
          tx,
          livedTogether.filter((u) => u !== callerId),
          r.stay_id,
          'stay.replacement_filled',
        );
        return {
          status: 'ok' as const,
          request: (await requestById(tx, requestId))!,
          filled: true,
        };
      });
    },

    async cancel(requestId, callerId) {
      return db.transaction().execute(async (tx) => {
        const r = await lockRequest(tx, requestId, callerId);
        if (!r || r.leaving_user !== callerId) return { status: 'not_found' as const };
        if (r.status !== 'open') return { status: 'closed' as const };
        await cancelIn(tx, requestId, r.listing_id);
        return { status: 'ok' as const };
      });
    },
  };
}

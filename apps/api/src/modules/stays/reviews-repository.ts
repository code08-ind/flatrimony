/**
 * Review rounds in Postgres (v1.1; FR-PASS-03, 04; docs/05 §8.16; docs/04 §15.32).
 *
 *   * A round is for the stay's members on its day: 30 days after the stay started and every 6
 *     months (the worker opens those), or when a member moves out (opened here, with the stay's
 *     leave). Each member confirms or disputes habit tags for each other member and may write a
 *     reference (20–500 characters).
 *   * Double-blind: nobody sees anyone else's inputs before the reveal, when everyone in the round
 *     has submitted (here) or 14 days pass (the worker).
 *   * After the reveal: confirmations count on the Passport ("Tidy · 3": distinct past flatmates who
 *     confirmed), never disputes or stars; references show to members the person matched with,
 *     unless a moderator removed them.
 */
import { checkMessage, reportPriority, REVIEW_LIMITS } from '@flatrimony/shared';
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';

export type Verdict = 'confirmed' | 'disputed';

export interface ReviewRoundView {
  id: string;
  stayId: string;
  trigger: 'day_30' | 'move_out' | 'six_months';
  dueOn: string;
  revealAt: Date;
  submitted: boolean;
  waitingFor: number;
  members: { userId: string; displayName: string }[];
  tags: { id: string; label: string }[];
  mine: {
    confirmations: { toUserId: string; tagId: string; verdict: Verdict }[];
    references: { toUserId: string; body: string }[];
  };
}

export type ReviewWriteOutcome =
  | { status: 'ok'; revealed: boolean }
  | { status: 'not_found' }
  | { status: 'closed' }
  /** A person who is not another member of the round, or a tag that is not offered. */
  | { status: 'invalid'; path: string };

export interface ReviewsRepository {
  /** The caller's latest round not yet revealed, or null. */
  current(callerId: string, locale: 'en' | 'hi'): Promise<ReviewRoundView | null>;
  submitConfirmations(
    roundId: string,
    callerId: string,
    items: { toUserId: string; tagId: string; verdict: Verdict }[],
  ): Promise<ReviewWriteOutcome>;
  writeReference(
    roundId: string,
    callerId: string,
    toUserId: string,
    body: string,
  ): Promise<ReviewWriteOutcome>;
  /** References a member received, after reveal and not removed (FR-PASS-05). */
  references(userId: string): Promise<{ id: string; body: string; writtenOn: string }[]>;
  /** Everything about the member that shows: confirmations and references, revealed, not removed. */
  myItems(userId: string, locale: 'en' | 'hi'): Promise<MyItem[]>;
  /** The member flags an item about them as unfair (FR-PASS-06): a report for moderators. */
  flag(
    userId: string,
    itemId: string,
    reason: 'unfair' | 'abusive',
    details: string | undefined,
  ): Promise<{ status: 'ok'; created: boolean; reportId: string } | { status: 'not_found' }>;
}

export interface MyItem {
  id: string;
  kind: 'confirmation' | 'reference';
  label: string | null;
  body: string | null;
  writtenOn: string;
  flagged: boolean;
}

/**
 * Opens a round for a stay (idempotent per stay, trigger and day) with the given members, if there
 * are at least two; each member is notified. Inside the caller's transaction.
 */
export async function openRoundIn(
  tx: Database,
  stayId: string,
  trigger: 'day_30' | 'move_out' | 'six_months',
  dueOn: string,
  memberIds: string[],
): Promise<string | null> {
  if (new Set(memberIds).size < 2) return null;
  const created = await sql<{ id: string }>`
    insert into public.review_rounds (stay_id, trigger, due_on, reveal_at)
    values (${stayId}, ${trigger}, ${dueOn}::date,
            now() + make_interval(days => ${REVIEW_LIMITS.revealDays}))
    on conflict (stay_id, trigger, due_on) do nothing
    returning id`.execute(tx);
  const id = created.rows[0]?.id;
  if (!id) return null;
  await sql`insert into public.review_round_members (round_id, user_id)
            select ${id}, u from unnest(${[...new Set(memberIds)]}::uuid[]) as u`.execute(tx);
  await notifyRound(tx, id, 'stay.review_open', 'notifications.stay.reviewOpen');
  return id;
}

async function notifyRound(tx: Database, roundId: string, type: string, titleKey: string) {
  await sql`
    insert into public.notifications (user_id, type, title_key, params, deep_link)
    select rm.user_id, ${type}, ${titleKey}, jsonb_build_object('roundId', ${roundId}::text),
           'flatrimony://review'
      from public.review_round_members rm
      join public.profiles p on p.id = rm.user_id and p.deleted_at is null
     where rm.round_id = ${roundId}`.execute(tx);
}

/** The caller's membership of the round, with the round locked; null when not a member. */
async function lockRound(tx: Database, roundId: string, callerId: string) {
  const { rows } = await sql<{ revealed: boolean }>`
    select rr.revealed_at is not null as revealed
      from public.review_rounds rr
      join public.review_round_members rm on rm.round_id = rr.id and rm.user_id = ${callerId}
     where rr.id = ${roundId}
     for update of rr`.execute(tx);
  return rows[0] ?? null;
}

async function othersIn(tx: Database, roundId: string, callerId: string) {
  const { rows } = await sql<{ user_id: string }>`select user_id from public.review_round_members
    where round_id = ${roundId} and user_id <> ${callerId}`.execute(tx);
  return new Set(rows.map((r) => r.user_id));
}

export function pgReviewsRepository(db: Database): ReviewsRepository {
  return {
    async current(callerId, locale) {
      const { rows } = await sql<{
        id: string;
        stay_id: string;
        trigger: ReviewRoundView['trigger'];
        due_on: string;
        reveal_at: Date | string;
        submitted: boolean;
        waiting: number;
      }>`
        select rr.id, rr.stay_id, rr.trigger, rr.due_on::text as due_on, rr.reveal_at,
               me.submitted_at is not null as submitted,
               (select count(*)::int from public.review_round_members w
                  join public.profiles wp on wp.id = w.user_id and wp.deleted_at is null
                 where w.round_id = rr.id and w.submitted_at is null) as waiting
          from public.review_rounds rr
          join public.review_round_members me on me.round_id = rr.id and me.user_id = ${callerId}
         where rr.revealed_at is null
         order by rr.opened_at desc
         limit 1`.execute(db);
      const r = rows[0];
      if (!r) return null;
      const [members, tags, confirmations, references] = await Promise.all([
        sql<{ user_id: string; display_name: string }>`
          select rm.user_id, p.display_name from public.review_round_members rm
            join public.profiles p on p.id = rm.user_id and p.deleted_at is null
           where rm.round_id = ${r.id} and rm.user_id <> ${callerId}
           order by p.display_name, rm.user_id`.execute(db),
        sql<{ id: string; label: string }>`
          select id, ${locale === 'hi' ? sql`label_hi` : sql`label_en`} as label
            from ref.habit_tags where is_active order by sort_order, id`.execute(db),
        sql<{ to_user: string; tag_id: string; verdict: Verdict }>`
          select to_user, tag_id, verdict from public.habit_confirmations
           where round_id = ${r.id} and from_user = ${callerId}
           order by to_user, tag_id`.execute(db),
        sql<{ to_user: string; body: string }>`
          select to_user, body from public.flatmate_references
           where round_id = ${r.id} and from_user = ${callerId} order by to_user`.execute(db),
      ]);
      return {
        id: r.id,
        stayId: r.stay_id,
        trigger: r.trigger,
        dueOn: r.due_on,
        revealAt: r.reveal_at instanceof Date ? r.reveal_at : new Date(r.reveal_at),
        submitted: r.submitted,
        waitingFor: r.waiting,
        members: members.rows.map((m) => ({ userId: m.user_id, displayName: m.display_name })),
        tags: tags.rows,
        mine: {
          confirmations: confirmations.rows.map((c) => ({
            toUserId: c.to_user,
            tagId: c.tag_id,
            verdict: c.verdict,
          })),
          references: references.rows.map((x) => ({ toUserId: x.to_user, body: x.body })),
        },
      };
    },

    async submitConfirmations(roundId, callerId, items) {
      return db.transaction().execute(async (tx): Promise<ReviewWriteOutcome> => {
        const round = await lockRound(tx, roundId, callerId);
        if (!round) return { status: 'not_found' };
        if (round.revealed) return { status: 'closed' };
        const others = await othersIn(tx, roundId, callerId);
        const tags = new Set(
          (
            await sql<{ id: string }>`select id from ref.habit_tags where is_active`.execute(tx)
          ).rows.map((t) => t.id),
        );
        const seen = new Set<string>();
        for (const [i, c] of items.entries()) {
          if (!others.has(c.toUserId))
            return { status: 'invalid', path: `body.confirmations.${i}.toUserId` };
          if (!tags.has(c.tagId))
            return { status: 'invalid', path: `body.confirmations.${i}.tagId` };
          const key = `${c.toUserId}:${c.tagId}`;
          if (seen.has(key)) return { status: 'invalid', path: `body.confirmations.${i}` };
          seen.add(key);
        }
        // The caller's verdicts are replaced as a whole until the reveal.
        await sql`delete from public.habit_confirmations
                   where round_id = ${roundId} and from_user = ${callerId}`.execute(tx);
        if (items.length)
          await tx
            .insertInto('habit_confirmations')
            .values(
              items.map((c) => ({
                round_id: roundId,
                from_user: callerId,
                to_user: c.toUserId,
                tag_id: c.tagId,
                verdict: c.verdict,
              })),
            )
            .execute();
        await sql`update public.review_round_members set submitted_at = now()
                   where round_id = ${roundId} and user_id = ${callerId}`.execute(tx);
        const waiting = await sql<{ n: number }>`select count(*)::int as n
          from public.review_round_members rm
          join public.profiles p on p.id = rm.user_id and p.deleted_at is null
         where rm.round_id = ${roundId} and rm.submitted_at is null`.execute(tx);
        if ((waiting.rows[0]?.n ?? 0) > 0) return { status: 'ok', revealed: false };
        // Everyone submitted: the round is revealed now (FR-PASS-04).
        await sql`update public.review_rounds set revealed_at = now() where id = ${roundId}`.execute(
          tx,
        );
        await notifyRound(tx, roundId, 'stay.review_revealed', 'notifications.stay.reviewRevealed');
        return { status: 'ok', revealed: true };
      });
    },

    async writeReference(roundId, callerId, toUserId, body) {
      return db.transaction().execute(async (tx): Promise<ReviewWriteOutcome> => {
        const round = await lockRound(tx, roundId, callerId);
        if (!round) return { status: 'not_found' };
        if (round.revealed) return { status: 'closed' };
        if (!(await othersIn(tx, roundId, callerId)).has(toUserId))
          return { status: 'invalid', path: 'body.toUserId' };
        // Shown to other members later: contact details are hidden, as in chat.
        const text = checkMessage(body, { early: true }).body;
        await sql`
          insert into public.flatmate_references (round_id, from_user, to_user, body)
          values (${roundId}, ${callerId}, ${toUserId}, ${text})
          on conflict (round_id, from_user, to_user)
          do update set body = excluded.body, submitted_at = now(), moderation_status = 'pending'`.execute(
          tx,
        );
        return { status: 'ok', revealed: false };
      });
    },

    async myItems(userId, locale) {
      const { rows } = await sql<{
        id: string;
        kind: 'confirmation' | 'reference';
        label: string | null;
        body: string | null;
        written_on: string;
        flagged: boolean;
      }>`
        select hc.id, 'confirmation' as kind,
               ${locale === 'hi' ? sql`t.label_hi` : sql`t.label_en`} as label, null as body,
               ((hc.submitted_at at time zone 'Asia/Kolkata')::date)::text as written_on,
               exists (select 1 from public.reports rp where rp.target_type = 'reference'
                        and rp.target_id = hc.id and rp.reporter_id = ${userId}
                        and rp.status in ('open', 'in_review')) as flagged,
               hc.submitted_at
          from public.habit_confirmations hc
          join public.review_rounds rr on rr.id = hc.round_id and rr.revealed_at is not null
          join ref.habit_tags t on t.id = hc.tag_id
         where hc.to_user = ${userId} and hc.verdict = 'confirmed' and not hc.is_hidden
        union all
        select fr.id, 'reference', null, fr.body,
               ((fr.submitted_at at time zone 'Asia/Kolkata')::date)::text,
               exists (select 1 from public.reports rp where rp.target_type = 'reference'
                        and rp.target_id = fr.id and rp.reporter_id = ${userId}
                        and rp.status in ('open', 'in_review')),
               fr.submitted_at
          from public.flatmate_references fr
          join public.review_rounds rr on rr.id = fr.round_id and rr.revealed_at is not null
         where fr.to_user = ${userId} and fr.moderation_status <> 'rejected'
         order by submitted_at desc
         limit 200`.execute(db);
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        label: r.label,
        body: r.body,
        writtenOn: r.written_on,
        flagged: r.flagged,
      }));
    },

    async flag(userId, itemId, reason, details) {
      return db.transaction().execute(async (tx) => {
        // Only an item about the caller that shows (revealed, not removed); its author is the one
        // moderators review.
        const { rows } = await sql<{ author: string }>`
          select hc.from_user as author from public.habit_confirmations hc
            join public.review_rounds rr on rr.id = hc.round_id and rr.revealed_at is not null
           where hc.id = ${itemId} and hc.to_user = ${userId} and hc.verdict = 'confirmed'
             and not hc.is_hidden
          union all
          select fr.from_user from public.flatmate_references fr
            join public.review_rounds rr on rr.id = fr.round_id and rr.revealed_at is not null
           where fr.id = ${itemId} and fr.to_user = ${userId} and fr.moderation_status <> 'rejected'`.execute(
          tx,
        );
        const author = rows[0]?.author;
        if (!author) return { status: 'not_found' as const };
        const reportReason = reason === 'abusive' ? 'harassment' : 'other';
        const inserted = await sql<{ id: string }>`
          insert into public.reports (reporter_id, target_type, target_id, target_user_id,
                                      reason, details, priority)
          values (${userId}, 'reference', ${itemId}, ${author},
                  ${reportReason}::public.report_reason, ${details ?? null},
                  ${reportPriority(reportReason)})
          on conflict (reporter_id, target_type, target_id) where status in ('open', 'in_review')
          do nothing
          returning id`.execute(tx);
        if (inserted.rows[0])
          return { status: 'ok' as const, created: true, reportId: inserted.rows[0].id };
        const existing = await sql<{ id: string }>`select id from public.reports
          where reporter_id = ${userId} and target_type = 'reference' and target_id = ${itemId}
            and status in ('open', 'in_review')`.execute(tx);
        return { status: 'ok' as const, created: false, reportId: existing.rows[0]!.id };
      });
    },

    async references(userId) {
      const { rows } = await sql<{ id: string; body: string; written_on: string }>`
        select fr.id, fr.body,
               ((fr.submitted_at at time zone 'Asia/Kolkata')::date)::text as written_on
          from public.flatmate_references fr
          join public.review_rounds rr on rr.id = fr.round_id and rr.revealed_at is not null
          join public.profiles author on author.id = fr.from_user and author.deleted_at is null
         where fr.to_user = ${userId} and fr.moderation_status <> 'rejected'
         order by fr.submitted_at desc
         limit 20`.execute(db);
      return rows.map((r) => ({ id: r.id, body: r.body, writtenOn: r.written_on }));
    },
  };
}

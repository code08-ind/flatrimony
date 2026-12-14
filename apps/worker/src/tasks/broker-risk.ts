/**
 * The broker risk pipeline, daily (T6.4; PRD §9.3; docs/04 §11, §15.24).
 *
 * 1. Listing findings of a photo another owner used first (T3.8) become `dup_photo` broker signals,
 *    once each, with the finding's weight. (Chat words and payment asks, T5.2, and broker reports,
 *    T5.8, are recorded by the API.)
 * 2. A member's risk score is the sum of the weights of their signals since staff last decided on
 *    them (an account restore, or the review of a pause), kept in `private.broker_risk` for the
 *    admin app. Recomputed for members with a new signal or decision.
 *    A signal whose transaction began before such a decision but committed after it is not counted.
 * 3. At or above `broker_risk.pause_threshold` (ref.app_config) the account is paused pending
 *    review: a `system` `pause` moderation action, which holds the account (out of discovery, and
 *    the member cannot unpause) until a moderator restores the account; never straight after staff
 *    decided on the member; never a ban or a suspension. The threshold is not in the docs: until
 *    the founder sets it (docs/07 T6.4) it is null and nobody is paused.
 *
 * Batched and safe to run twice at once. Logs carry counts only.
 */
import { sql } from 'kysely';
import type { Database } from '../db.js';
import type { Task } from '../runner.js';

export const BATCH = 200;
/** Recompute members whose signals or decisions are this recent, beyond the last computation, so a
 *  signal written by a transaction that committed late is not missed (recomputing is idempotent). */
const LATE_COMMIT_MARGIN = sql`interval '15 minutes'`;
/** When staff last decided on a member, per action: an account restore (one naming no content, and
 *  not an appeal's restore of something other than a pause; 0032), or the review of a pause. Content
 *  restores, overturned warnings or suspensions and other actions do not restart the score. */
const DECIDED_AT = sql`case when m.action = 'restore' and m.content_id is null
                                 and (m.details ->> 'appealOf' is null
                                      or exists (select 1 from private.moderation_actions p
                                                  where p.id = (m.details ->> 'appealOf')::uuid and p.action = 'pause'))
                              then m.created_at
                            when m.action = 'pause' then m.reviewed_at end`;
export const PAUSE_REASON =
  'Automatic pause: broker risk score reached the threshold (PRD §9.3); pending review';

/** The configured threshold, or null (not set, or not a sensible number): nobody is paused. */
export async function pauseThreshold(db: Database): Promise<number | null> {
  const row = await db
    .selectFrom('ref.app_config')
    .select('value')
    .where('key', '=', 'broker_risk.pause_threshold')
    .executeTakeFirst();
  const n = row?.value;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 100_000 ? n : null;
}

export interface BrokerRiskOptions {
  batch?: number;
  /** Where the threshold comes from (tests); ref.app_config by default. */
  threshold?: (db: Database) => Promise<number | null>;
}

export function brokerRisk(opts: BrokerRiskOptions = {}): Task {
  const batch = opts.batch ?? BATCH;
  const readThreshold = opts.threshold ?? pauseThreshold;
  return {
    name: 'broker.risk',
    async run({ db, signal }) {
      // 1. Duplicate photos across owners → dup_photo signals (the finding names other listings).
      const dup = await sql`
        insert into private.broker_signals (user_id, signal, weight, details)
        select l.owner_id, 'dup_photo', f.weight,
               jsonb_build_object('listingFlagId', f.id::text, 'listingId', l.id)
          from private.listing_flags f
          join public.listings l on l.id = f.listing_id
         where f.kind = 'duplicate_photo' and f.details ? 'otherListings' and f.resolved_at is null
           and not exists (select 1 from private.broker_signals s
                            where s.signal = 'dup_photo' and s.details ->> 'listingFlagId' = f.id::text)
        on conflict ((details ->> 'listingFlagId')) where signal = 'dup_photo' do nothing`.execute(
        db,
      );

      // 2. Scores for members with a new signal or a new decision since they were last scored.
      const scored = await sql`
        with due as (
          select s.user_id from private.broker_signals s
            left join private.broker_risk r on r.user_id = s.user_id
           where r.user_id is null or s.created_at > r.computed_at - ${LATE_COMMIT_MARGIN}
          union
          select m.target_user from private.moderation_actions m
            join private.broker_risk r on r.user_id = m.target_user
           where m.created_at > r.computed_at - ${LATE_COMMIT_MARGIN}
              or m.reviewed_at > r.computed_at - ${LATE_COMMIT_MARGIN}
        ),
        decided as (
          select d.user_id,
                 (select max(${DECIDED_AT}) from private.moderation_actions m
                   where m.target_user = d.user_id) as since
            from due d
        )
        insert into private.broker_risk (user_id, score, signals, counted_from, last_signal_at, computed_at)
        select d.user_id,
               coalesce(sum(s.weight) filter (where d.since is null or s.created_at > d.since), 0),
               count(s.id) filter (where d.since is null or s.created_at > d.since),
               d.since, max(s.created_at), now()
          from decided d
          left join private.broker_signals s on s.user_id = d.user_id
         where exists (select 1 from public.profiles p where p.id = d.user_id)
         group by d.user_id, d.since
        on conflict (user_id) do update
          set score = excluded.score, signals = excluded.signals, counted_from = excluded.counted_from,
              last_signal_at = excluded.last_signal_at, computed_at = excluded.computed_at`.execute(
        db,
      );

      // 3. Pause, pending review, above the threshold.
      const threshold = await readThreshold(db);
      let paused = 0;
      while (threshold !== null && !signal.aborted) {
        const done = await db.transaction().execute(async (tx) => {
          const { rows } = await sql<{ id: string; score: number; signals: number }>`
            select p.id, r.score, r.signals
              from private.broker_risk r
              join public.profiles p on p.id = r.user_id
             where r.score >= ${threshold} and p.review_hold_at is null and p.deleted_at is null
               -- Never straight after staff decided (a restore committed after the score was
               -- computed): the next run scores from that decision.
               and not exists (select 1 from private.moderation_actions m
                                where m.target_user = p.id
                                  and ${DECIDED_AT} > r.computed_at - ${LATE_COMMIT_MARGIN})
             order by r.score desc
             limit ${batch}
             for update of p skip locked`.execute(tx);
          for (const r of rows) {
            const action = await sql<{ id: string }>`
              insert into private.moderation_actions (target_user, action, reason, actor_role, details)
              values (${r.id}, 'pause', ${PAUSE_REASON}, 'system',
                      jsonb_build_object('rule', 'broker_risk', 'score', ${r.score}::int,
                                         'threshold', ${threshold}::int, 'signals', ${r.signals}::int))
              returning id`.execute(tx);
            // The member is told, with the action's id so they can appeal it from the app (never
            // the score or the signals: those would teach how to avoid them).
            await sql`
              insert into public.notifications (user_id, type, title_key, params, deep_link)
              values (${r.id}, 'account.paused', 'notifications.account.paused',
                      jsonb_build_object('actionId', ${action.rows[0]!.id}::text),
                      'flatrimony://notifications')`.execute(tx);
          }
          return rows.length;
        });
        paused += done;
        if (done < batch) break;
      }
      return {
        dupPhotoSignals: Number(dup.numAffectedRows ?? 0),
        scored: Number(scored.numAffectedRows ?? 0),
        paused,
        thresholdSet: threshold === null ? 0 : 1,
      };
    },
  };
}

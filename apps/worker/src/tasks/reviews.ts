/**
 * Review rounds on every tick (v1.1; FR-PASS-03, 04; docs/04 §15.32):
 *
 * - **Open:** a round for an active stay 30 days after it started, and every 6 months after the
 *   start, for the members living there on that day (at least two). Each is told (in-app).
 *   Move-out rounds are opened by the API when a member moves out.
 * - **Reveal:** a round whose 14 days passed before everyone submitted is revealed; its members
 *   are told. (The API reveals a round as soon as everyone has submitted.)
 *
 * Set-based and safe to run twice at once: rounds are unique per stay, trigger and day; reveals
 * claim rows with SKIP LOCKED.
 */
import { sql } from 'kysely';
import { REVIEW_LIMITS } from '@flatrimony/shared';
import type { Task } from '../runner.js';

export const BATCH = 500;

export function reviewRoundsOpen(batch = BATCH): Task {
  return {
    name: 'reviews.open',
    async run({ db }) {
      const { rows } = await sql<{ n: string }>`
        with today as (select (now() at time zone 'Asia/Kolkata')::date as d),
        span as (
          select s.id, s.started_on,
                 (extract(year from age(t.d, s.started_on)) * 12
                   + extract(month from age(t.d, s.started_on)))::int as months
            from public.stays s cross join today t
           where s.status = 'active'
        ),
        due as (
          select sp.id as stay_id, 'day_30'::text as trigger,
                 sp.started_on + ${REVIEW_LIMITS.firstRoundDays}::int as due_on
            from span sp cross join today t
           where sp.started_on + ${REVIEW_LIMITS.firstRoundDays}::int <= t.d
          union all
          select sp.id, 'six_months',
                 (sp.started_on + make_interval(months => (sp.months / ${REVIEW_LIMITS.repeatMonths}::int)
                   * ${REVIEW_LIMITS.repeatMonths}::int))::date
            from span sp
           where sp.months >= ${REVIEW_LIMITS.repeatMonths}::int
        ),
        todo as (
          select d.* from due d
           where not exists (select 1 from public.review_rounds rr
                              where rr.stay_id = d.stay_id and rr.trigger = d.trigger
                                and (d.trigger = 'day_30' or rr.due_on = d.due_on))
             and (select count(*) from public.stay_members sm
                   where sm.stay_id = d.stay_id and sm.left_on is null and sm.joined_on <= d.due_on) >= 2
           limit ${batch}
        ),
        rounds as (
          insert into public.review_rounds (stay_id, trigger, due_on, reveal_at)
          select stay_id, trigger, due_on, now() + make_interval(days => ${REVIEW_LIMITS.revealDays}::int)
            from todo
          on conflict (stay_id, trigger, due_on) do nothing
          returning id, stay_id, due_on
        ),
        members as (
          insert into public.review_round_members (round_id, user_id)
          select r.id, sm.user_id
            from rounds r
            join public.stay_members sm
              on sm.stay_id = r.stay_id and sm.left_on is null and sm.joined_on <= r.due_on
          returning round_id, user_id
        ),
        sent as (
          insert into public.notifications (user_id, type, title_key, params, deep_link)
          select m.user_id, 'stay.review_open', 'notifications.stay.reviewOpen',
                 jsonb_build_object('roundId', m.round_id::text), 'flatrimony://review'
            from members m
            join public.profiles p on p.id = m.user_id and p.deleted_at is null
          returning 1
        )
        select count(*) as n from rounds`.execute(db);
      return { opened: Number(rows[0]?.n ?? 0) };
    },
  };
}

export function reviewRoundsReveal(batch = BATCH): Task {
  return {
    name: 'reviews.reveal',
    async run({ db }) {
      const { rows } = await sql<{ n: string }>`
        with due as (
          select id from public.review_rounds
           where revealed_at is null and reveal_at <= now()
           order by reveal_at
           limit ${batch}
           for update skip locked
        ),
        revealed as (
          update public.review_rounds rr set revealed_at = now()
            from due where rr.id = due.id
          returning rr.id
        ),
        sent as (
          insert into public.notifications (user_id, type, title_key, params, deep_link)
          select rm.user_id, 'stay.review_revealed', 'notifications.stay.reviewRevealed',
                 jsonb_build_object('roundId', rv.id::text), 'flatrimony://review'
            from revealed rv
            join public.review_round_members rm on rm.round_id = rv.id
            join public.profiles p on p.id = rm.user_id and p.deleted_at is null
          returning 1
        )
        select count(*) as n from revealed`.execute(db);
      return { revealed: Number(rows[0]?.n ?? 0) };
    },
  };
}

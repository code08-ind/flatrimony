/**
 * Pehli Mulaqat on every tick (T5.5; FR-MEET-02, 03; docs/04 §11):
 *
 * - **Reminders:** both members of an accepted meet-up get an in-app notification 24 hours before
 *   and 1 hour before it (FR-MEET-02). A meet-up planned less than a day ahead gets only the hour's.
 * - **Unanswered proposals:** a proposal whose time came without an answer is cancelled (a note in
 *   the chat says so), so the members can plan another.
 * - **After the meet-up:** 2 hours after an accepted meet-up starts it is completed, the match moves
 *   on to `met`, and both members are asked privately, "Still interested?" (FR-MEET-03), with a
 *   note in the chat.
 *
 * All set-based and batched, safe to run twice at once: rows are claimed with SKIP LOCKED and each
 * step is recorded in the same statement that does it. Push delivery reads the notification rows
 * later (T5.7).
 */
import { sql } from 'kysely';
import type { Task } from '../runner.js';

export const BATCH = 500;
/** How long after its start a meet-up counts as done. */
export const COMPLETE_AFTER_HOURS = 2;

export function meetupReminders(batch = BATCH): Task {
  return {
    name: 'meetups.remind',
    async run({ db }) {
      const reminded: Record<string, number> = {};
      for (const [column, window, type, titleKey] of [
        ['reminded_hour_at', '1 hour', 'meetup.reminder_hour', 'notifications.meetup.reminderHour'],
        ['reminded_day_at', '24 hours', 'meetup.reminder_day', 'notifications.meetup.reminderDay'],
      ] as const) {
        const { rows } = await sql<{ n: string }>`
          with due as (
            select mu.id
              from public.meetups mu
              join public.matches m on m.id = mu.match_id and m.status <> 'closed'
             where mu.status = 'accepted'
               and mu.starts_at > now()
               and mu.starts_at <= now() + ${sql.lit(window)}::interval
               and mu.${sql.ref(column)} is null
               ${
                 column === 'reminded_day_at'
                   ? // "Tomorrow" only for a meet-up agreed at least a day ahead; one accepted later
                     // gets just the hour's reminder (FR-MEET-02, no wrong claims).
                     sql`and mu.responded_at <= mu.starts_at - interval '23 hours'`
                   : sql``
               }
             order by mu.starts_at
             limit ${batch}
             for update of mu skip locked
          ),
          marked as (
            update public.meetups mu set
                   ${
                     column === 'reminded_hour_at'
                       ? // The hour's reminder also stands for the day's (no day reminder after it).
                         sql`reminded_hour_at = now(), reminded_day_at = coalesce(mu.reminded_day_at, now())`
                       : sql`reminded_day_at = now()`
                   }
              from due where mu.id = due.id
            returning mu.id, mu.match_id
          ),
          sent as (
            insert into public.notifications (user_id, type, title_key, params, deep_link)
            select u.id, ${type}, ${titleKey},
                   jsonb_build_object('matchId', marked.match_id, 'meetupId', marked.id),
                   'flatrimony://matches/' || marked.match_id
              from marked
              join public.matches m on m.id = marked.match_id
              cross join lateral (values (m.user_a), (m.user_b)) as u(id)
              join public.profiles p on p.id = u.id and p.deleted_at is null
             -- Nobody is reminded of a meet-up with someone blocked either way.
             where not exists (select 1 from public.blocks b
                                where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
                                   or (b.blocker_id = m.user_b and b.blocked_id = m.user_a))
            returning 1
          )
          select count(*) as n from marked`.execute(db);
        reminded[column === 'reminded_hour_at' ? 'hour' : 'day'] = Number(rows[0]?.n ?? 0);
      }
      return reminded;
    },
  };
}

export function staleProposals(batch = BATCH): Task {
  return {
    name: 'meetups.cancel-unanswered',
    async run({ db }) {
      const { rows } = await sql<{ n: string }>`
        with due as (
          select id from public.meetups
           where status = 'proposed' and starts_at <= now()
           order by starts_at
           limit ${batch}
           for update skip locked
        ),
        cancelled as (
          update public.meetups mu set status = 'cancelled'
            from due where mu.id = due.id
          returning mu.id, mu.match_id
        ),
        noted as (
          insert into public.messages (match_id, sender_id, kind, metadata, client_id)
          select c.match_id, null, 'system',
                 jsonb_build_object('event', 'meetup_unanswered', 'meetupId', c.id), gen_random_uuid()
            from cancelled c
            join public.matches m on m.id = c.match_id and m.status <> 'closed'
          returning 1
        )
        select count(*) as n from cancelled`.execute(db);
      return { cancelled: Number(rows[0]?.n ?? 0) };
    },
  };
}

export function meetupCompletion(batch = BATCH): Task {
  return {
    name: 'meetups.complete',
    async run({ db }) {
      const { rows } = await sql<{ n: string }>`
        with due as (
          select mu.id
            from public.meetups mu
           where mu.status = 'accepted'
             and mu.starts_at <= now() - make_interval(hours => ${COMPLETE_AFTER_HOURS})
           order by mu.starts_at
           limit ${batch}
           for update skip locked
        ),
        completed as (
          update public.meetups mu set status = 'completed', completed_at = now()
            from due where mu.id = due.id
          returning mu.id, mu.match_id
        ),
        open as (
          -- The first meet-up of a match still going: it moves to "met" and both are asked once.
          -- A later meet-up (already "met", or answered) asks nothing again; a closed or blocked
          -- match is asked nothing.
          update public.matches m
             set status = 'met'::public.match_status
            from (select distinct match_id from completed) c
           where m.id = c.match_id and m.status in ('matched', 'chatting')
             and not exists (select 1 from public.match_decisions d where d.match_id = m.id)
             and not exists (select 1 from public.blocks b
                              where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
                                 or (b.blocker_id = m.user_b and b.blocked_id = m.user_a))
          returning m.id, m.user_a, m.user_b
        ),
        noted as (
          insert into public.messages (match_id, sender_id, kind, metadata, client_id)
          select o.id, null, 'system', jsonb_build_object('event', 'decision_open'), gen_random_uuid()
            from open o
          returning 1
        ),
        asked as (
          insert into public.notifications (user_id, type, title_key, params, deep_link)
          select u.id, 'match.decision_open', 'notifications.match.decisionOpen',
                 jsonb_build_object('matchId', o.id), 'flatrimony://matches/' || o.id
            from open o cross join lateral (values (o.user_a), (o.user_b)) as u(id)
            join public.profiles p on p.id = u.id and p.deleted_at is null
          returning 1
        )
        select count(*) as n from completed`.execute(db);
      return { completed: Number(rows[0]?.n ?? 0) };
    },
  };
}

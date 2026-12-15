/**
 * Daily purge of spent work/college email links (T3.3; docs/04 §12: "Expired email verification
 * tokens · 7 days"). A link that was never confirmed is deleted a week after it expired; its
 * attempt in public.verifications stays (status only). Confirmed links stay: they back the badge
 * and keep one mailbox on one account (migration 0015).
 */
import { sql } from 'kysely';
import type { Task } from '../runner.js';

export const EMAIL_LINK_RETENTION_DAYS = 7;
export const EMAIL_LINK_PURGE_BATCH = 5_000;

export function emailLinkPurge(batch = EMAIL_LINK_PURGE_BATCH): Task {
  return {
    name: 'verifications.purge-email-links',
    async run({ db }) {
      const { rows } = await sql<{ id: string }>`
        delete from private.email_verifications
         where id in (
           select id from private.email_verifications
            where consumed_at is null
              and expires_at < now() - make_interval(days => ${EMAIL_LINK_RETENTION_DAYS})
            order by expires_at
            limit ${batch})
        returning id`.execute(db);
      return { purged: rows.length };
    },
  };
}

/**
 * The student badge ends with the course (FR-VER-05; T3.3 follow-up): daily, a college-email badge
 * whose member's course end date (the last day of its month) is before today in India time is
 * removed, and the member is told; a work email can earn the work badge. The confirmed college
 * link stays (it still keeps that mailbox on this account).
 */
export function studentBadgeExpiry(): Task {
  return {
    name: 'verifications.student-badge-expiry',
    async run({ db }) {
      const { rows } = await sql<{ id: string }>`
        with ended as (
          update public.profiles set has_college_badge = false
           where has_college_badge and deleted_at is null
             and course_end_date < (now() at time zone 'Asia/Kolkata')::date
          returning id)
        insert into public.notifications (user_id, type, title_key, params, deep_link)
        select id, 'account.student_badge_ended', 'notifications.account.studentBadgeEnded',
               '{}'::jsonb, 'flatrimony://profile'
          from ended
        returning user_id as id`.execute(db);
      return { ended: rows.length };
    },
  };
}

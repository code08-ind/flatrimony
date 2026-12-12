/**
 * Data export and account deletion in Postgres (T6.5; FR-PRIV-01, 02; docs/05 §8.15; docs/04 §12).
 *
 * Export: a request row (one in progress per member, 3 a week); the worker's `export.build` job
 * builds the files. Deletion: in one transaction the account is hidden (profiles.deleted_at; every
 * query filters it), its open matches close (`account_deleted`, the other member told only that
 * the Rishta ended), its listings are removed, its devices stop getting pushes, a live safety
 * session ends and its points go, its sessions are revoked, and `account.purge` is queued for 30
 * days later. The audit log records the request (ids only).
 */
import { sql } from 'kysely';
import { DELETION_PURGE_DAYS, EXPORT_LIMITS } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';
import { leaveStayIn } from '../stays/repository.js';

export interface ExportRow {
  id: string;
  status: 'pending' | 'ready' | 'failed' | 'expired';
  files: { path: string; kind: 'data' | 'photo' }[];
  createdAt: Date;
  readyAt: Date | null;
  expiresAt: Date | null;
}

export interface PrivacyRepository {
  requestExport(
    userId: string,
  ): Promise<
    | { status: 'ok'; id: string; created: boolean }
    | { status: 'too_many'; retryAfterSeconds: number }
    | { status: 'no_profile' }
    | { status: 'deleted' }
  >;
  exports(userId: string): Promise<ExportRow[]>;
  /** Deletes the account (see above); `purgeAfter` is when the purge runs. */
  deleteAccount(
    userId: string,
  ): Promise<{ status: 'ok'; purgeAfter: Date; already: boolean } | { status: 'no_profile' }>;
}

export function pgPrivacyRepository(db: Database, now: () => number = Date.now): PrivacyRepository {
  return {
    async requestExport(userId) {
      return db.transaction().execute(async (tx) => {
        const me = await sql<{ deleted: boolean }>`
          select deleted_at is not null as deleted from public.profiles
           where id = ${userId} for no key update`.execute(tx);
        if (!me.rows[0]) return { status: 'no_profile' };
        // A deleted account exports nothing more: its files would outlive the purge.
        if (me.rows[0].deleted) return { status: 'deleted' };
        const pending = await tx
          .selectFrom('private.data_exports')
          .select('id')
          .where('user_id', '=', userId)
          .where('status', '=', 'pending')
          .executeTakeFirst();
        if (pending) return { status: 'ok', id: pending.id, created: false };
        const recent = await tx
          .selectFrom('private.data_exports')
          .select([
            sql<number>`count(*)::int`.as('n'),
            // When the oldest request in the window leaves it.
            sql<number>`ceil(extract(epoch from min(created_at) + interval '7 days' - now()))::int`.as(
              'wait',
            ),
          ])
          .where('user_id', '=', userId)
          .where('created_at', '>', sql<Date>`now() - interval '7 days'`)
          .executeTakeFirstOrThrow();
        if (recent.n >= EXPORT_LIMITS.perWeek)
          return { status: 'too_many', retryAfterSeconds: Math.max(1, recent.wait) };
        const made = await tx
          .insertInto('private.data_exports')
          .values({ user_id: userId })
          .returning('id')
          .executeTakeFirstOrThrow();
        await sql`insert into private.jobs (kind, payload, dedupe_key)
                  values ('export.build', ${JSON.stringify({ exportId: made.id })}::jsonb,
                          ${`export.build:${made.id}`})`.execute(tx);
        return { status: 'ok', id: made.id, created: true };
      });
    },

    async exports(userId) {
      const rows = await db
        .selectFrom('private.data_exports')
        .select(['id', 'status', 'files', 'created_at', 'ready_at', 'expires_at'])
        .where('user_id', '=', userId)
        .orderBy('created_at', 'desc')
        .limit(5)
        .execute();
      return rows.map((r) => ({
        id: r.id,
        // Past its 7 days: expired, even before the daily clean-up removes the files.
        status:
          r.status === 'ready' && r.expires_at && r.expires_at.getTime() <= now()
            ? 'expired'
            : (r.status as ExportRow['status']),
        files: (r.files as ExportRow['files']) ?? [],
        createdAt: r.created_at,
        readyAt: r.ready_at,
        expiresAt: r.expires_at,
      }));
    },

    async deleteAccount(userId) {
      return db.transaction().execute(async (tx) => {
        const me = await tx
          .selectFrom('profiles')
          .select(['deleted_at'])
          .where('id', '=', userId)
          .forUpdate()
          .executeTakeFirst();
        if (!me) return { status: 'no_profile' };
        if (me.deleted_at) {
          const job = await sql<{ run_after: Date }>`select run_after from private.jobs
            where dedupe_key = ${`account.purge:${userId}`}`.execute(tx);
          return {
            status: 'ok',
            already: true,
            purgeAfter:
              job.rows[0]?.run_after ??
              new Date(me.deleted_at.getTime() + (DELETION_PURGE_DAYS - 1) * 86_400_000),
          };
        }
        // Hidden at once: every query filters deleted_at.
        await tx
          .updateTable('profiles')
          .set({ deleted_at: sql`now()` })
          .where('id', '=', userId)
          .execute();
        // Open matches close; the other member is told only that the Rishta ended.
        const closed = await sql<{ id: string; other_id: string }>`
          update public.matches
             set status = 'closed', closed_reason = 'account_deleted', closed_by = ${userId}, closed_at = now()
           where ${userId} in (user_a, user_b) and status <> 'closed'
          returning id, case when user_a = ${userId} then user_b else user_a end as other_id`.execute(
          tx,
        );
        for (const m of closed.rows)
          await tx
            .insertInto('notifications')
            .values({
              user_id: m.other_id,
              type: 'match.ended',
              title_key: 'notifications.match.ended',
              params: JSON.stringify({ matchId: m.id }),
              deep_link: 'flatrimony://rishtas',
            })
            .execute();
        // Their stay: one not yet confirmed is called off; they leave an active one today, and it
        // ends if fewer than two members remain (FR-PASS-02).
        const stays = await sql<{ stay_id: string }>`select stay_id from public.stay_members
          where user_id = ${userId} and left_on is null`.execute(tx);
        for (const s of stays.rows) await leaveStayIn(tx, s.stay_id, userId, null);
        // Listings come down.
        await tx
          .updateTable('listings')
          .set({ status: 'removed', deleted_at: sql`now()` })
          .where('owner_id', '=', userId)
          .where('deleted_at', 'is', null)
          .execute();
        // No more pushes to this account's phones.
        await tx
          .updateTable('devices')
          .set({ push_token: null })
          .where('user_id', '=', userId)
          .execute();
        // A live safety session ends, its points and links go.
        const live = await tx
          .updateTable('safety_sessions')
          .set({ ended_at: sql`least(now(), expires_at)` })
          .where('user_id', '=', userId)
          .where('ended_at', 'is', null)
          .returning('id')
          .execute();
        if (live.length) {
          const ids = live.map((s) => s.id);
          await tx
            .deleteFrom('private.safety_location_points')
            .where('session_id', 'in', ids)
            .execute();
          await sql`update private.safety_alerts set token_enc = null,
                      status = case when status = 'pending' then 'failed' else status end
                    where session_id = any(${ids}::uuid[])`.execute(tx);
        }
        // Signed out everywhere: its sessions (and their refresh tokens) are revoked.
        await sql`delete from auth.sessions where user_id = ${userId}`.execute(tx);
        // The purge, a day before the 30 days are up (FR-PRIV-02: "within 30 days", whatever the
        // worker's delay).
        const job = await sql<{ run_after: Date }>`
          insert into private.jobs (kind, payload, run_after, dedupe_key)
          values ('account.purge', ${JSON.stringify({ userId })}::jsonb,
                  now() + make_interval(days => ${DELETION_PURGE_DAYS - 1}::int), ${`account.purge:${userId}`})
          on conflict (dedupe_key) do update
            set run_after = excluded.run_after, attempts = 0, last_error = null, done_at = null,
                locked_at = null, locked_by = null
          returning run_after`.execute(tx);
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: userId,
            actor_role: 'user',
            action: 'account.deletion_requested',
            target_type: 'user',
            target_id: userId,
          })
          .execute();
        return { status: 'ok', already: false, purgeAfter: job.rows[0]!.run_after };
      });
    },
  };
}

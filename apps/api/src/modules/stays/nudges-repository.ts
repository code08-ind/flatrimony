/**
 * Anonymous nudges in Postgres (v1.2; FR-HOME-03; docs/05 §8.20; docs/04 §15.41).
 *
 * A member living in an active stay sends a template nudge; everyone else living there is told.
 * The nudge row never records the sender. The limit of 3 a day (India time) is counted apart in
 * private.nudge_quota, which holds how many a member sent on a day and nothing about which.
 */
import { sql } from 'kysely';
import type { NudgeTemplate } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

export interface NudgeRow {
  template: NudgeTemplate;
  createdAt: Date;
}

export type NudgeStop = { status: 'not_found' } | { status: 'not_active' };

export interface NudgesRepository {
  list(stayId: string, callerId: string): Promise<{ nudges: NudgeRow[]; leftToday: number } | null>;
  send(
    stayId: string,
    callerId: string,
    template: NudgeTemplate,
  ): Promise<{ status: 'ok'; leftToday: number; told: number } | NudgeStop | { status: 'limit' }>;
}

const PER_DAY = 3;
const LISTED = 20;
const IST_TODAY = sql`(now() at time zone 'Asia/Kolkata')::date`;

/** `dishes_pending` → `dishesPending`, the message key's last part. */
const keyOf = (t: NudgeTemplate) => t.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

async function left(tx: Database, userId: string): Promise<number> {
  const { rows } = await sql<{ sent: number }>`select sent from private.nudge_quota
    where user_id = ${userId} and day = ${IST_TODAY}`.execute(tx);
  return PER_DAY - (rows[0]?.sent ?? 0);
}

export function pgNudgesRepository(db: Database): NudgesRepository {
  return {
    async list(stayId, callerId) {
      const member = await sql`select 1 from public.stay_members
        where stay_id = ${stayId} and user_id = ${callerId}`.execute(db);
      if (!member.rows.length) return null;
      const { rows } = await sql<{ template: NudgeTemplate; created_at: Date | string }>`
        select template, created_at from public.nudges where stay_id = ${stayId}
         order by created_at desc, id limit ${LISTED}`.execute(db);
      return {
        nudges: rows.map((r) => ({
          template: r.template,
          createdAt: r.created_at instanceof Date ? r.created_at : new Date(r.created_at),
        })),
        leftToday: await left(db, callerId),
      };
    },

    async send(stayId, callerId, template) {
      return db.transaction().execute(async (tx) => {
        const { rows: s } = await sql<{ status: string; others: string[]; living: boolean }>`
          select st.status::text as status,
                 array(select sm.user_id from public.stay_members sm
                        where sm.stay_id = st.id and sm.left_on is null
                          and sm.user_id <> ${callerId}) as others,
                 exists (select 1 from public.stay_members sm where sm.stay_id = st.id
                           and sm.user_id = ${callerId} and sm.left_on is null) as living
            from public.stays st where st.id = ${stayId}`.execute(tx);
        const st = s[0];
        if (!st || !st.living) return { status: 'not_found' as const };
        if (st.status !== 'active') return { status: 'not_active' as const };
        // Count it first: the upsert returns nothing once the day's 3 are used.
        const { rows: q } = await sql<{ sent: number }>`
          insert into private.nudge_quota (user_id, day, sent) values (${callerId}, ${IST_TODAY}, 1)
          on conflict (user_id, day) do update set sent = private.nudge_quota.sent + 1
            where private.nudge_quota.sent < ${PER_DAY}
          returning sent`.execute(tx);
        if (!q[0]) return { status: 'limit' as const };
        // Only today's count is ever needed: earlier days go.
        await sql`delete from private.nudge_quota
          where user_id = ${callerId} and day < ${IST_TODAY}`.execute(tx);
        await sql`insert into public.nudges (stay_id, template)
          values (${stayId}, ${template})`.execute(tx);
        if (st.others.length)
          await sql`
            insert into public.notifications (user_id, type, title_key, params, deep_link)
            select u, 'stay.nudge', ${`notifications.nudge.${keyOf(template)}`},
                   jsonb_build_object('stayId', ${stayId}::text), 'flatrimony://ghar'
              from unnest(${st.others}::uuid[]) as u`.execute(tx);
        return {
          status: 'ok' as const,
          leftToday: PER_DAY - q[0].sent,
          told: st.others.length,
        };
      });
    },
  };
}

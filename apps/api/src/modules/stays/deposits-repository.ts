/**
 * Deposit shares in Postgres (v1.1; FR-MOVE-03; docs/05 §8.17; docs/04 §15.35).
 *
 * A member living in an active stay records every member's share and to whom it was paid; that
 * replaces the earlier record. A share that stays exactly as its member acknowledged it keeps that; a
 * changed one waits for them again (the recorder's own counts as given).
 * Each member acknowledges their own share. Any member of the stay (past ones too) reads them.
 */
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';

export interface DepositShareRow {
  userId: string;
  displayName: string;
  amountInr: number;
  paidTo: string;
  acknowledged: boolean;
  recordedBy: string | null;
  recordedAt: Date;
}

export type DepositStop = { status: 'not_found' } | { status: 'not_active' };

export interface DepositsRepository {
  list(stayId: string, callerId: string): Promise<DepositShareRow[] | null>;
  put(
    stayId: string,
    callerId: string,
    shares: { userId: string; amountInr: number; paidTo: string }[],
  ): Promise<
    | { status: 'ok'; shares: DepositShareRow[] }
    | DepositStop
    | { status: 'not_member'; index: number }
  >;
  acknowledge(
    stayId: string,
    callerId: string,
  ): Promise<{ status: 'ok'; shares: DepositShareRow[] } | DepositStop | { status: 'no_share' }>;
}

async function rows(tx: Database, stayId: string): Promise<DepositShareRow[]> {
  const { rows: r } = await sql<{
    user_id: string;
    display_name: string;
    amount_inr: number;
    paid_to: string;
    acknowledged: boolean;
    recorded_by: string | null;
    recorded_at: Date | string;
  }>`select d.user_id, p.display_name, d.amount_inr, d.paid_to,
            d.acknowledged_at is not null as acknowledged, d.recorded_by, d.recorded_at
       from public.deposit_shares d join public.profiles p on p.id = d.user_id
      where d.stay_id = ${stayId} order by p.display_name, d.user_id`.execute(tx);
  return r.map((x) => ({
    userId: x.user_id,
    displayName: x.display_name,
    amountInr: x.amount_inr,
    paidTo: x.paid_to,
    acknowledged: x.acknowledged,
    recordedBy: x.recorded_by,
    recordedAt: x.recorded_at instanceof Date ? x.recorded_at : new Date(x.recorded_at),
  }));
}

/** The stay locked, with the caller's standing in it. */
async function standing(tx: Database, stayId: string, callerId: string) {
  const { rows: r } = await sql<{ status: string; current: boolean; member: boolean }>`
    select s.status::text as status,
           exists (select 1 from public.stay_members sm where sm.stay_id = s.id
                     and sm.user_id = ${callerId} and sm.left_on is null) as current,
           exists (select 1 from public.stay_members sm where sm.stay_id = s.id
                     and sm.user_id = ${callerId}) as member
      from public.stays s where s.id = ${stayId} for update of s`.execute(tx);
  return r[0] ?? null;
}

export function pgDepositsRepository(db: Database): DepositsRepository {
  return {
    async list(stayId, callerId) {
      const member = await sql`select 1 from public.stay_members
        where stay_id = ${stayId} and user_id = ${callerId}`.execute(db);
      return member.rows.length ? rows(db, stayId) : null;
    },

    async put(stayId, callerId, shares) {
      return db.transaction().execute(async (tx) => {
        const s = await standing(tx, stayId, callerId);
        if (!s || !s.current) return { status: 'not_found' as const };
        if (s.status !== 'active') return { status: 'not_active' as const };
        const living = new Set(
          (
            await sql<{ user_id: string }>`select user_id from public.stay_members
              where stay_id = ${stayId} and left_on is null`.execute(tx)
          ).rows.map((r) => r.user_id),
        );
        const seen = new Set<string>();
        for (const [index, share] of shares.entries()) {
          if (!living.has(share.userId) || seen.has(share.userId))
            return { status: 'not_member' as const, index };
          seen.add(share.userId);
        }
        const earlier = new Map(
          (
            await sql<{
              user_id: string;
              amount_inr: number;
              paid_to: string;
              acknowledged_at: Date | null;
            }>`delete from public.deposit_shares where stay_id = ${stayId}
               returning user_id, amount_inr, paid_to, acknowledged_at`.execute(tx)
          ).rows.map((r) => [r.user_id, r]),
        );
        const acknowledged = (x: (typeof shares)[number]) => {
          const was = earlier.get(x.userId);
          return was && was.amount_inr === x.amountInr && was.paid_to === x.paidTo
            ? was.acknowledged_at
            : null;
        };
        await tx
          .insertInto('deposit_shares')
          .values(
            shares.map((x) => ({
              stay_id: stayId,
              user_id: x.userId,
              amount_inr: x.amountInr,
              paid_to: x.paidTo,
              recorded_by: callerId,
              acknowledged_at: x.userId === callerId ? sql<Date>`now()` : acknowledged(x),
            })),
          )
          .execute();
        await sql`
          insert into public.notifications (user_id, type, title_key, params, deep_link)
          select u, 'stay.deposit_recorded', 'notifications.stay.depositRecorded',
                 jsonb_build_object('stayId', ${stayId}::text), 'flatrimony://ghar'
            from unnest(${shares
              .filter((x) => x.userId !== callerId && !acknowledged(x))
              .map((x) => x.userId)}::uuid[]) as u`.execute(tx);
        return { status: 'ok' as const, shares: await rows(tx, stayId) };
      });
    },

    async acknowledge(stayId, callerId) {
      return db.transaction().execute(async (tx) => {
        const s = await standing(tx, stayId, callerId);
        if (!s || !s.current) return { status: 'not_found' as const };
        if (s.status !== 'active') return { status: 'not_active' as const };
        const done =
          await sql`update public.deposit_shares set acknowledged_at = coalesce(acknowledged_at, now())
          where stay_id = ${stayId} and user_id = ${callerId}`.execute(tx);
        if (Number(done.numAffectedRows ?? 0) === 0) return { status: 'no_share' as const };
        return { status: 'ok' as const, shares: await rows(tx, stayId) };
      });
    },
  };
}

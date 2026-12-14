/**
 * Bills and UPI IDs in Postgres (v1.2; FR-HOME-02; docs/05 §8.20; docs/04 §15.40).
 *
 * A member living in an active stay records a bill: who paid, how much, split equally among
 * everyone living there or as given. The payer's own share is settled at once; the others are
 * pending until the debtor or the payer marks them settled. A debtor pays through a UPI link to the
 * payer's UPI ID, saved once by the payer and encrypted at rest (the user id is the context).
 */
import { sql } from 'kysely';
import { equalShares } from '@flatrimony/shared';
import type { FieldCipher } from '@flatrimony/field-crypto';
import type { Database } from '../../lib/db.js';

interface Person {
  userId: string;
  displayName: string;
}

export interface BillShareRow {
  id: string;
  userId: string;
  displayName: string;
  amountPaise: number;
  status: 'pending' | 'settled';
  settledAt: Date | null;
}

export interface BillRow {
  id: string;
  title: string;
  amountPaise: number;
  paidBy: Person | null;
  dueOn: string | null;
  createdAt: Date;
  payerHasUpi: boolean;
  shares: BillShareRow[];
  settled: boolean;
}

export interface NewBill {
  title: string;
  amountPaise: number;
  paidBy: string;
  dueOn: string | null;
  split: 'equal' | { userId: string; amountPaise: number }[];
}

export type BillStop =
  { status: 'not_found' } | { status: 'not_active' } | { status: 'not_member'; path: string };

export interface BillsRepository {
  list(
    stayId: string,
    callerId: string,
  ): Promise<{ bills: BillRow[]; youOwe: number; owedToYou: number } | null>;
  create(
    stayId: string,
    callerId: string,
    bill: NewBill,
  ): Promise<{ status: 'ok'; bill: BillRow } | BillStop>;
  settle(shareId: string, callerId: string): Promise<{ status: 'ok'; bill: BillRow } | BillStop>;
  upiLink(
    shareId: string,
    callerId: string,
  ): Promise<
    { status: 'ok'; uri: string } | BillStop | { status: 'no_upi' } | { status: 'settled' }
  >;
  getHandle(userId: string): Promise<string | null>;
  putHandle(userId: string, vpa: string): Promise<void>;
  deleteHandle(userId: string): Promise<void>;
}

const LIST_LIMIT = 100;
const asDate = (d: Date | string) => (d instanceof Date ? d : new Date(d));

async function rows(tx: Database, stayId: string, billId?: string): Promise<BillRow[]> {
  const bills = await sql<{
    id: string;
    title: string;
    amount_paise: string | number;
    paid_by: string | null;
    payer_name: string | null;
    due_on: string | null;
    created_at: Date | string;
    payer_has_upi: boolean;
  }>`select b.id, b.title, b.amount_paise, b.paid_by, p.display_name as payer_name,
            b.due_on::text as due_on, b.created_at,
            exists (select 1 from public.payment_handles h where h.user_id = b.paid_by) as payer_has_upi
       from public.bills b left join public.profiles p on p.id = b.paid_by
      where b.stay_id = ${stayId}
        and (${billId ?? null}::uuid is null or b.id = ${billId ?? null}::uuid)
      order by b.created_at desc, b.id
      limit ${LIST_LIMIT}`.execute(tx);
  if (!bills.rows.length) return [];
  const shares = await sql<{
    id: string;
    bill_id: string;
    user_id: string;
    display_name: string;
    amount_paise: string | number;
    status: 'pending' | 'settled';
    settled_at: Date | string | null;
  }>`select s.id, s.bill_id, s.user_id, p.display_name, s.amount_paise, s.status::text as status,
            s.settled_at
       from public.bill_shares s join public.profiles p on p.id = s.user_id
      where s.bill_id = any(${bills.rows.map((b) => b.id)}::uuid[])
      order by p.display_name, s.user_id`.execute(tx);
  return bills.rows.map((b) => {
    const mine = shares.rows
      .filter((s) => s.bill_id === b.id)
      .map((s) => ({
        id: s.id,
        userId: s.user_id,
        displayName: s.display_name,
        amountPaise: Number(s.amount_paise),
        status: s.status,
        settledAt: s.settled_at ? asDate(s.settled_at) : null,
      }));
    return {
      id: b.id,
      title: b.title,
      amountPaise: Number(b.amount_paise),
      paidBy: b.paid_by ? { userId: b.paid_by, displayName: b.payer_name ?? '' } : null,
      dueOn: b.due_on,
      createdAt: asDate(b.created_at),
      payerHasUpi: b.payer_has_upi,
      shares: mine,
      settled: mine.every((s) => s.status === 'settled'),
    };
  });
}

/** The stay locked, with who lives there now; the caller must be one of them. */
async function standing(tx: Database, stayId: string, callerId: string) {
  const { rows: r } = await sql<{ status: string; living: string[] }>`
    select s.status::text as status,
           array(select sm.user_id from public.stay_members sm
                  where sm.stay_id = s.id and sm.left_on is null) as living
      from public.stays s where s.id = ${stayId} for update of s`.execute(tx);
  const s = r[0];
  if (!s || !s.living.includes(callerId)) return { status: 'not_found' as const };
  if (s.status !== 'active') return { status: 'not_active' as const };
  return { status: 'ok' as const, living: s.living };
}

/** A share with its bill, the stay and whether the caller is a member of it. */
async function shareOf(tx: Database, shareId: string, callerId: string) {
  const { rows: r } = await sql<{
    stay_id: string;
    bill_id: string;
    title: string;
    user_id: string;
    paid_by: string | null;
    payer_name: string | null;
    amount_paise: string | number;
    status: string;
    member: boolean;
  }>`select b.stay_id, b.id as bill_id, b.title, s.user_id, b.paid_by, p.display_name as payer_name,
            s.amount_paise, s.status::text as status,
            exists (select 1 from public.stay_members sm
                     where sm.stay_id = b.stay_id and sm.user_id = ${callerId}) as member
       from public.bill_shares s join public.bills b on b.id = s.bill_id
       left join public.profiles p on p.id = b.paid_by
      where s.id = ${shareId} for update of s`.execute(tx);
  const x = r[0];
  return x && x.member ? x : null;
}

const rupees = (paise: number) =>
  `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;

export function pgBillsRepository(db: Database, deps: { cipher: FieldCipher }): BillsRepository {
  const { cipher } = deps;
  return {
    async list(stayId, callerId) {
      const member = await sql`select 1 from public.stay_members
        where stay_id = ${stayId} and user_id = ${callerId}`.execute(db);
      if (!member.rows.length) return null;
      const bills = await rows(db, stayId);
      const { rows: t } = await sql<{ owe: string | number; owed: string | number }>`
        select coalesce(sum(s.amount_paise) filter (where s.user_id = ${callerId}
                          and b.paid_by is distinct from ${callerId}), 0) as owe,
               coalesce(sum(s.amount_paise) filter (where b.paid_by = ${callerId}
                          and s.user_id <> ${callerId}), 0) as owed
          from public.bill_shares s join public.bills b on b.id = s.bill_id
         where b.stay_id = ${stayId} and s.status = 'pending'`.execute(db);
      return { bills, youOwe: Number(t[0]!.owe), owedToYou: Number(t[0]!.owed) };
    },

    async create(stayId, callerId, bill) {
      return db.transaction().execute(async (tx) => {
        const s = await standing(tx, stayId, callerId);
        if (s.status !== 'ok') return s;
        const living = new Set(s.living);
        if (!living.has(bill.paidBy)) return { status: 'not_member' as const, path: 'body.paidBy' };
        let shares: { userId: string; amountPaise: number }[];
        if (bill.split === 'equal') {
          const amounts = equalShares(bill.amountPaise, s.living.length);
          // The payer first, so any odd paise fall on them (their share is settled anyway).
          const order = [bill.paidBy, ...s.living.filter((u) => u !== bill.paidBy).sort()];
          shares = order.map((userId, i) => ({ userId, amountPaise: amounts[i]! }));
        } else {
          const bad = bill.split.findIndex((x) => !living.has(x.userId));
          if (bad >= 0) return { status: 'not_member' as const, path: `body.split.${bad}.userId` };
          shares = bill.split;
        }
        const { rows: made } = await sql<{ id: string }>`
          insert into public.bills (stay_id, title, amount_paise, paid_by, due_on, created_by)
          values (${stayId}, ${bill.title}, ${bill.amountPaise}, ${bill.paidBy},
                  ${bill.dueOn}::date, ${callerId})
          returning id`.execute(tx);
        const billId = made[0]!.id;
        await tx
          .insertInto('bill_shares')
          .values(
            shares.map((x) => {
              const own = x.userId === bill.paidBy || x.amountPaise === 0;
              return {
                bill_id: billId,
                user_id: x.userId,
                amount_paise: x.amountPaise,
                status: own ? ('settled' as const) : ('pending' as const),
                settled_at: own ? sql<Date>`now()` : null,
                settled_by: own ? bill.paidBy : null,
              };
            }),
          )
          .execute();
        const debtors = shares
          .filter((x) => x.userId !== bill.paidBy && x.userId !== callerId && x.amountPaise > 0)
          .map((x) => x.userId);
        if (debtors.length)
          await sql`
            insert into public.notifications (user_id, type, title_key, params, deep_link)
            select u, 'stay.bill_added', 'notifications.stay.billAdded',
                   jsonb_build_object('stayId', ${stayId}::text), 'flatrimony://ghar'
              from unnest(${debtors}::uuid[]) as u`.execute(tx);
        return { status: 'ok' as const, bill: (await rows(tx, stayId, billId))[0]! };
      });
    },

    async settle(shareId, callerId) {
      return db.transaction().execute(async (tx) => {
        const x = await shareOf(tx, shareId, callerId);
        // Only the debtor or the payer.
        if (!x || (x.user_id !== callerId && x.paid_by !== callerId))
          return { status: 'not_found' as const };
        if (x.status === 'pending') {
          await sql`update public.bill_shares set status = 'settled', settled_at = now(),
                     settled_by = ${callerId} where id = ${shareId}`.execute(tx);
          const other = callerId === x.user_id ? x.paid_by : x.user_id;
          if (other && other !== callerId)
            await sql`insert into public.notifications (user_id, type, title_key, params, deep_link)
              values (${other}, 'stay.bill_settled', 'notifications.stay.billSettled',
                      jsonb_build_object('stayId', ${x.stay_id}::text), 'flatrimony://ghar')`.execute(
              tx,
            );
        }
        return { status: 'ok' as const, bill: (await rows(tx, x.stay_id, x.bill_id))[0]! };
      });
    },

    async upiLink(shareId, callerId) {
      return db.transaction().execute(async (tx) => {
        const x = await shareOf(tx, shareId, callerId);
        // Only the debtor asks for a link to pay their own share.
        if (!x || x.user_id !== callerId || !x.paid_by || x.paid_by === callerId)
          return { status: 'not_found' as const };
        if (x.status !== 'pending') return { status: 'settled' as const };
        const { rows: h } = await sql<{ upi_vpa_enc: Buffer }>`select upi_vpa_enc
          from public.payment_handles where user_id = ${x.paid_by}`.execute(tx);
        if (!h[0]) return { status: 'no_upi' as const };
        const vpa = cipher.decrypt(h[0].upi_vpa_enc, x.paid_by);
        const q = [
          ['pa', vpa],
          ['pn', x.payer_name ?? ''],
          ['am', rupees(Number(x.amount_paise))],
          ['cu', 'INR'],
          ['tn', x.title],
        ]
          .map(([k, v]) => `${k}=${encodeURIComponent(v!)}`)
          .join('&');
        return { status: 'ok' as const, uri: `upi://pay?${q}` };
      });
    },

    async getHandle(userId) {
      const { rows: h } = await sql<{ upi_vpa_enc: Buffer }>`select upi_vpa_enc
        from public.payment_handles where user_id = ${userId}`.execute(db);
      return h[0] ? cipher.decrypt(h[0].upi_vpa_enc, userId) : null;
    },

    async putHandle(userId, vpa) {
      await sql`insert into public.payment_handles (user_id, upi_vpa_enc)
        values (${userId}, ${cipher.encrypt(vpa, userId)})
        on conflict (user_id) do update set upi_vpa_enc = excluded.upi_vpa_enc, updated_at = now()`.execute(
        db,
      );
    },

    async deleteHandle(userId) {
      await sql`delete from public.payment_handles where user_id = ${userId}`.execute(db);
    },
  };
}

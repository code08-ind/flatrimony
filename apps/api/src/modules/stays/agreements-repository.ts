/**
 * House agreements in Postgres (v1.2; FR-HOME-04; docs/05 §8.20; docs/04 §15.38).
 *
 * A member living in an active stay writes a new version (the next number; they sign it at once).
 * The deposit shares recorded at that moment are copied into it, so everyone signs the same amounts.
 * Members living there sign the latest version only; when the last of them signs, everyone living
 * there is told. Any member of the stay (past ones too) reads every version.
 */
import { sql } from 'kysely';
import type { AgreementTerms } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

interface Person {
  userId: string;
  displayName: string;
}

export interface AgreementRow {
  id: string;
  version: number;
  terms: AgreementTerms;
  deposits: (Person & { amountInr: number })[];
  createdBy: string | null;
  createdAt: Date;
  signatures: (Person & { signedAt: Date })[];
  waitingFor: Person[];
  latest: boolean;
  allSigned: boolean;
}

export type AgreementStop = { status: 'not_found' } | { status: 'not_active' };

export interface AgreementsRepository {
  list(stayId: string, callerId: string): Promise<AgreementRow[] | null>;
  create(
    stayId: string,
    callerId: string,
    terms: AgreementTerms,
  ): Promise<{ status: 'ok'; agreement: AgreementRow } | AgreementStop>;
  sign(
    agreementId: string,
    callerId: string,
  ): Promise<{ status: 'ok'; agreement: AgreementRow } | AgreementStop | { status: 'superseded' }>;
}

interface Stored extends AgreementTerms {
  deposits?: { userId: string; amountInr: number }[];
}

const asDate = (d: Date | string) => (d instanceof Date ? d : new Date(d));

/** Every version of a stay's agreement, newest first. */
async function rows(tx: Database, stayId: string): Promise<AgreementRow[]> {
  const agreements = await sql<{
    id: string;
    version: number;
    terms: Stored;
    created_by: string | null;
    created_at: Date | string;
  }>`select id, version, terms, created_by, created_at from public.house_agreements
      where stay_id = ${stayId} order by version desc`.execute(tx);
  if (!agreements.rows.length) return [];
  const [signatures, living, names] = await Promise.all([
    sql<{ agreement_id: string; user_id: string; display_name: string; signed_at: Date | string }>`
      select s.agreement_id, s.user_id, p.display_name, s.signed_at
        from public.agreement_signatures s join public.profiles p on p.id = s.user_id
       where s.agreement_id = any(${agreements.rows.map((a) => a.id)}::uuid[])
       order by s.signed_at, s.user_id`.execute(tx),
    sql<{ user_id: string; display_name: string }>`
      select sm.user_id, p.display_name from public.stay_members sm
        join public.profiles p on p.id = sm.user_id
       where sm.stay_id = ${stayId} and sm.left_on is null
       order by p.display_name, sm.user_id`.execute(tx),
    sql<{ user_id: string; display_name: string }>`
      select sm.user_id, p.display_name from public.stay_members sm
        join public.profiles p on p.id = sm.user_id where sm.stay_id = ${stayId}`.execute(tx),
  ]);
  const nameOf = new Map(names.rows.map((n) => [n.user_id, n.display_name]));
  return agreements.rows.map((a, i) => {
    const signed = signatures.rows.filter((s) => s.agreement_id === a.id);
    const signedIds = new Set(signed.map((s) => s.user_id));
    const latest = i === 0;
    const waitingFor = latest
      ? living.rows
          .filter((m) => !signedIds.has(m.user_id))
          .map((m) => ({ userId: m.user_id, displayName: m.display_name }))
      : [];
    const { deposits = [], ...terms } = a.terms;
    return {
      id: a.id,
      version: a.version,
      terms,
      deposits: deposits.map((d) => ({ ...d, displayName: nameOf.get(d.userId) ?? '' })),
      createdBy: a.created_by,
      createdAt: asDate(a.created_at),
      signatures: signed.map((s) => ({
        userId: s.user_id,
        displayName: s.display_name,
        signedAt: asDate(s.signed_at),
      })),
      waitingFor,
      latest,
      allSigned: latest && living.rows.length > 0 && waitingFor.length === 0,
    };
  });
}

/** The stay locked, with whether the caller lives there now. */
async function standing(tx: Database, stayId: string, callerId: string) {
  const { rows: r } = await sql<{ status: string; current: boolean }>`
    select s.status::text as status,
           exists (select 1 from public.stay_members sm where sm.stay_id = s.id
                     and sm.user_id = ${callerId} and sm.left_on is null) as current
      from public.stays s where s.id = ${stayId} for update of s`.execute(tx);
  return r[0] ?? null;
}

async function notify(tx: Database, users: string[], type: string, key: string, stayId: string) {
  if (!users.length) return;
  await sql`
    insert into public.notifications (user_id, type, title_key, params, deep_link)
    select u, ${type}, ${key}, jsonb_build_object('stayId', ${stayId}::text), 'flatrimony://ghar'
      from unnest(${users}::uuid[]) as u`.execute(tx);
}

export function pgAgreementsRepository(db: Database): AgreementsRepository {
  return {
    async list(stayId, callerId) {
      const member = await sql`select 1 from public.stay_members
        where stay_id = ${stayId} and user_id = ${callerId}`.execute(db);
      return member.rows.length ? rows(db, stayId) : null;
    },

    async create(stayId, callerId, terms) {
      return db.transaction().execute(async (tx) => {
        const s = await standing(tx, stayId, callerId);
        if (!s || !s.current) return { status: 'not_found' as const };
        if (s.status !== 'active') return { status: 'not_active' as const };
        const deposits = (
          await sql<{ user_id: string; amount_inr: number }>`select user_id, amount_inr
            from public.deposit_shares where stay_id = ${stayId} order by user_id`.execute(tx)
        ).rows.map((d) => ({ userId: d.user_id, amountInr: d.amount_inr }));
        const stored: Stored = { ...terms, deposits };
        const { rows: made } = await sql<{ id: string }>`
          insert into public.house_agreements (stay_id, version, terms, created_by)
          values (${stayId},
                  (select coalesce(max(version), 0) + 1 from public.house_agreements
                    where stay_id = ${stayId}),
                  ${JSON.stringify(stored)}::jsonb, ${callerId})
          returning id`.execute(tx);
        await sql`insert into public.agreement_signatures (agreement_id, user_id)
          values (${made[0]!.id}, ${callerId})`.execute(tx);
        const others = (
          await sql<{ user_id: string }>`select user_id from public.stay_members
            where stay_id = ${stayId} and left_on is null and user_id <> ${callerId}`.execute(tx)
        ).rows.map((r) => r.user_id);
        await notify(
          tx,
          others,
          'stay.agreement_proposed',
          'notifications.stay.agreementProposed',
          stayId,
        );
        const all = await rows(tx, stayId);
        return { status: 'ok' as const, agreement: all[0]! };
      });
    },

    async sign(agreementId, callerId) {
      return db.transaction().execute(async (tx) => {
        const found = await sql<{ stay_id: string }>`select stay_id from public.house_agreements
          where id = ${agreementId}`.execute(tx);
        const stayId = found.rows[0]?.stay_id;
        if (!stayId) return { status: 'not_found' as const };
        // Locking the stay serialises signatures and new versions.
        const s = await standing(tx, stayId, callerId);
        if (!s || !s.current) return { status: 'not_found' as const };
        if (s.status !== 'active') return { status: 'not_active' as const };
        const before = await rows(tx, stayId);
        const target = before.find((a) => a.id === agreementId)!;
        if (!target.latest) return { status: 'superseded' as const };
        if (target.waitingFor.some((w) => w.userId === callerId)) {
          await sql`insert into public.agreement_signatures (agreement_id, user_id)
            values (${agreementId}, ${callerId}) on conflict do nothing`.execute(tx);
          const after = (await rows(tx, stayId))[0]!;
          if (after.allSigned)
            await notify(
              tx,
              (
                await sql<{ user_id: string }>`select user_id from public.stay_members
                  where stay_id = ${stayId} and left_on is null and user_id <> ${callerId}`.execute(
                  tx,
                )
              ).rows.map((r) => r.user_id),
              'stay.agreement_signed',
              'notifications.stay.agreementSigned',
              stayId,
            );
          return { status: 'ok' as const, agreement: after };
        }
        return { status: 'ok' as const, agreement: target };
      });
    },
  };
}

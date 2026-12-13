/**
 * The chore rota in Postgres (v1.2; FR-HOME-01; docs/05 §8.20; docs/04 §15.39).
 *
 * A chore's rotation is an ordered list of members; `current_index` points at whose turn it is,
 * due on `next_due_on`. Done: the turn moves to the next member and the day moves on by the
 * recurrence (never into the past: an overdue chore is next due today). Skip: the member moves to
 * the end of the rotation and the next one takes the same day. A member who moves out leaves every
 * rotation of the stay (a chore with nobody left stops).
 */
import { sql } from 'kysely';
import type { ChoreRecurrence } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

interface Person {
  userId: string;
  displayName: string;
}

export interface ChoreRow {
  id: string;
  title: string;
  recurrence: ChoreRecurrence;
  nextDueOn: string;
  assignee: Person;
  rotation: Person[];
  last: (Person & { dueOn: string; skipped: boolean; at: Date }) | null;
}

export interface ChoreFields {
  title: string;
  recurrence: ChoreRecurrence;
  rotation: string[];
  nextDueOn: string;
}

export type ChoreStop =
  | { status: 'not_found' }
  | { status: 'not_active' }
  | { status: 'not_member'; index: number }
  | { status: 'invalid_date' };

export interface ChoresRepository {
  list(stayId: string, callerId: string): Promise<ChoreRow[] | null>;
  create(
    stayId: string,
    callerId: string,
    fields: ChoreFields,
  ): Promise<{ status: 'ok'; chore: ChoreRow } | ChoreStop | { status: 'too_many' }>;
  update(
    choreId: string,
    callerId: string,
    fields: Partial<ChoreFields>,
  ): Promise<{ status: 'ok'; chore: ChoreRow } | ChoreStop>;
  remove(choreId: string, callerId: string): Promise<{ status: 'ok' } | ChoreStop>;
  turn(
    choreId: string,
    callerId: string,
    dueOn: string,
    action: 'complete' | 'skip',
  ): Promise<
    | { status: 'ok'; chore: ChoreRow }
    | ChoreStop
    | { status: 'not_your_turn' }
    | { status: 'not_due' }
    | { status: 'no_one_else' }
  >;
}

const IST_TODAY = sql`(now() at time zone 'Asia/Kolkata')::date`;
const STEP: Record<ChoreRecurrence, string> = {
  daily: '1 day',
  weekly: '7 days',
  monthly: '1 month',
};
const MAX_CHORES = 30;
const MAX_AHEAD_DAYS = 60;

const day = (d: Date | string) =>
  typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);

/** The active chores of a stay (or one chore), soonest due first. */
async function rows(tx: Database, stayId: string, choreId?: string): Promise<ChoreRow[]> {
  const chores = await sql<{
    id: string;
    title: string;
    recurrence: ChoreRecurrence;
    rotation: string[];
    current_index: number;
    next_due_on: string;
  }>`select id, title, recurrence::text as recurrence, rotation, current_index,
            next_due_on::text as next_due_on
       from public.chores
      where stay_id = ${stayId} and is_active
        and (${choreId ?? null}::uuid is null or id = ${choreId ?? null}::uuid)
      order by next_due_on, title, id`.execute(tx);
  if (!chores.rows.length) return [];
  const ids = chores.rows.map((c) => c.id);
  const [names, last] = await Promise.all([
    sql<{ id: string; display_name: string }>`select id, display_name from public.profiles
      where id = any(${[...new Set(chores.rows.flatMap((c) => c.rotation))]}::uuid[])`.execute(tx),
    sql<{
      chore_id: string;
      user_id: string;
      display_name: string;
      due_on: string;
      skipped: boolean;
      completed_at: Date | string;
    }>`select distinct on (cc.chore_id) cc.chore_id, cc.user_id, p.display_name,
              cc.due_on::text as due_on, cc.skipped, cc.completed_at
         from public.chore_completions cc join public.profiles p on p.id = cc.user_id
        where cc.chore_id = any(${ids}::uuid[])
        order by cc.chore_id, cc.completed_at desc, cc.id`.execute(tx),
  ]);
  const nameOf = new Map(names.rows.map((n) => [n.id, n.display_name]));
  const person = (userId: string): Person => ({ userId, displayName: nameOf.get(userId) ?? '' });
  return chores.rows.map((c) => {
    const order = [...c.rotation.slice(c.current_index), ...c.rotation.slice(0, c.current_index)];
    const l = last.rows.find((x) => x.chore_id === c.id);
    return {
      id: c.id,
      title: c.title,
      recurrence: c.recurrence,
      nextDueOn: day(c.next_due_on),
      assignee: person(order[0]!),
      rotation: order.map(person),
      last: l
        ? {
            userId: l.user_id,
            displayName: l.display_name,
            dueOn: day(l.due_on),
            skipped: l.skipped,
            at: l.completed_at instanceof Date ? l.completed_at : new Date(l.completed_at),
          }
        : null,
    };
  });
}

/** The stay locked, with whether the caller lives there now and who does. */
async function standing(tx: Database, stayId: string, callerId: string) {
  const { rows: r } = await sql<{ status: string; living: string[] }>`
    select s.status::text as status,
           array(select sm.user_id from public.stay_members sm
                  where sm.stay_id = s.id and sm.left_on is null) as living
      from public.stays s where s.id = ${stayId} for update of s`.execute(tx);
  const s = r[0];
  if (!s || !s.living.includes(callerId)) return { status: 'not_found' as const };
  if (s.status !== 'active') return { status: 'not_active' as const };
  return { status: 'ok' as const, living: new Set(s.living) };
}

/** The chore's stay, for a write by a member living there. */
async function choreStay(tx: Database, choreId: string) {
  const { rows: r } = await sql<{ stay_id: string }>`select stay_id from public.chores
    where id = ${choreId} and is_active`.execute(tx);
  return r[0]?.stay_id ?? null;
}

async function dayAllowed(tx: Database, d: string) {
  const { rows: r } = await sql<{ ok: boolean }>`select ${d}::date between ${IST_TODAY} - 1
    and ${IST_TODAY} + ${MAX_AHEAD_DAYS}::int as ok`.execute(tx);
  return r[0]!.ok;
}

function badMember(rotation: string[], living: Set<string>): number {
  return rotation.findIndex((u) => !living.has(u));
}

/** Takes a member out of every rotation of a stay (they moved out). Run inside the leave. */
export async function dropFromChoresIn(tx: Database, stayId: string, userId: string) {
  const chores = await sql<{ id: string; rotation: string[]; current_index: number }>`
    select id, rotation, current_index from public.chores
     where stay_id = ${stayId} and is_active and ${userId}::uuid = any(rotation)
     for update`.execute(tx);
  for (const c of chores.rows) {
    const at = c.rotation.indexOf(userId);
    const rotation = c.rotation.filter((u) => u !== userId);
    if (!rotation.length) {
      await sql`update public.chores set is_active = false where id = ${c.id}`.execute(tx);
      continue;
    }
    // The turn stays with whoever was next: an earlier member's removal shifts it back by one.
    let index = at < c.current_index ? c.current_index - 1 : c.current_index;
    if (index >= rotation.length) index = 0;
    await sql`update public.chores set rotation = ${rotation}::uuid[], current_index = ${index}
               where id = ${c.id}`.execute(tx);
  }
}

export function pgChoresRepository(db: Database): ChoresRepository {
  return {
    async list(stayId, callerId) {
      const member = await sql`select 1 from public.stay_members
        where stay_id = ${stayId} and user_id = ${callerId}`.execute(db);
      return member.rows.length ? rows(db, stayId) : null;
    },

    async create(stayId, callerId, f) {
      return db.transaction().execute(async (tx) => {
        const s = await standing(tx, stayId, callerId);
        if (s.status !== 'ok') return s;
        const bad = badMember(f.rotation, s.living);
        if (bad >= 0) return { status: 'not_member' as const, index: bad };
        if (!(await dayAllowed(tx, f.nextDueOn))) return { status: 'invalid_date' as const };
        const { rows: n } = await sql<{ n: number }>`select count(*)::int as n from public.chores
          where stay_id = ${stayId} and is_active`.execute(tx);
        if (n[0]!.n >= MAX_CHORES) return { status: 'too_many' as const };
        const { rows: made } = await sql<{ id: string }>`
          insert into public.chores (stay_id, title, recurrence, rotation, next_due_on, created_by)
          values (${stayId}, ${f.title}, ${f.recurrence}::public.chore_recurrence,
                  ${f.rotation}::uuid[], ${f.nextDueOn}::date, ${callerId})
          returning id`.execute(tx);
        return { status: 'ok' as const, chore: (await rows(tx, stayId, made[0]!.id))[0]! };
      });
    },

    async update(choreId, callerId, f) {
      return db.transaction().execute(async (tx) => {
        const stayId = await choreStay(tx, choreId);
        if (!stayId) return { status: 'not_found' as const };
        const s = await standing(tx, stayId, callerId);
        if (s.status !== 'ok') return s;
        if (f.rotation) {
          const bad = badMember(f.rotation, s.living);
          if (bad >= 0) return { status: 'not_member' as const, index: bad };
        }
        if (f.nextDueOn && !(await dayAllowed(tx, f.nextDueOn)))
          return { status: 'invalid_date' as const };
        await sql`update public.chores set
            title = coalesce(${f.title ?? null}, title),
            recurrence = coalesce(${f.recurrence ?? null}::public.chore_recurrence, recurrence),
            rotation = coalesce(${f.rotation ?? null}::uuid[], rotation),
            current_index = case when ${f.rotation ?? null}::uuid[] is null then current_index else 0 end,
            next_due_on = coalesce(${f.nextDueOn ?? null}::date, next_due_on)
          where id = ${choreId}`.execute(tx);
        return { status: 'ok' as const, chore: (await rows(tx, stayId, choreId))[0]! };
      });
    },

    async remove(choreId, callerId) {
      return db.transaction().execute(async (tx) => {
        const stayId = await choreStay(tx, choreId);
        if (!stayId) return { status: 'not_found' as const };
        const s = await standing(tx, stayId, callerId);
        if (s.status !== 'ok') return s;
        await sql`update public.chores set is_active = false where id = ${choreId}`.execute(tx);
        return { status: 'ok' as const };
      });
    },

    async turn(choreId, callerId, dueOn, action) {
      return db.transaction().execute(async (tx) => {
        const stayId = await choreStay(tx, choreId);
        if (!stayId) return { status: 'not_found' as const };
        const s = await standing(tx, stayId, callerId);
        if (s.status !== 'ok') return s;
        const { rows: r } = await sql<{
          rotation: string[];
          current_index: number;
          next_due_on: string;
          recurrence: ChoreRecurrence;
        }>`select rotation, current_index, next_due_on::text as next_due_on,
                  recurrence::text as recurrence
             from public.chores where id = ${choreId}`.execute(tx);
        const c = r[0]!;
        if (c.rotation[c.current_index] !== callerId) return { status: 'not_your_turn' as const };
        if (day(c.next_due_on) !== dueOn) return { status: 'not_due' as const };
        if (action === 'skip') {
          if (c.rotation.length < 2) return { status: 'no_one_else' as const };
          // In turn order from the next member, with the one skipping last.
          const i = c.current_index;
          const rotation = [...c.rotation.slice(i + 1), ...c.rotation.slice(0, i), callerId];
          await sql`update public.chores set rotation = ${rotation}::uuid[], current_index = 0
                     where id = ${choreId}`.execute(tx);
        } else {
          await sql`update public.chores set
              current_index = (current_index + 1) % cardinality(rotation),
              next_due_on = greatest((next_due_on + ${STEP[c.recurrence]}::interval)::date, ${IST_TODAY})
            where id = ${choreId}`.execute(tx);
        }
        await sql`insert into public.chore_completions (chore_id, user_id, due_on, skipped)
          values (${choreId}, ${callerId}, ${dueOn}::date, ${action === 'skip'})
          on conflict (chore_id, due_on, user_id) do update set skipped = excluded.skipped,
            completed_at = now()`.execute(tx);
        const chore = (await rows(tx, stayId, choreId))[0]!;
        if (chore.assignee.userId !== callerId)
          await sql`insert into public.notifications (user_id, type, title_key, params, deep_link)
            values (${chore.assignee.userId}, 'stay.chore_turn', 'notifications.stay.choreTurn',
                    jsonb_build_object('stayId', ${stayId}::text), 'flatrimony://ghar')`.execute(
            tx,
          );
        return { status: 'ok' as const, chore };
      });
    },
  };
}

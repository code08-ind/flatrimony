/**
 * The move-in log in Postgres (v1.1; FR-MOVE-01, 02; docs/05 §8.17; docs/04 §15.34).
 *
 *   * One log per active stay, started by any member living there.
 *   * Members add photos per room or item (re-encoded by the API, SHA-256 of the stored photo kept)
 *     with when each was taken, an optional place and a note; one removes their own photo.
 *   * Every member living there signs. A change after someone signed clears the signatures: they
 *     sign what is there now. Once everyone has signed, the log is locked with a SHA-256 over its
 *     items and is read-only (a database trigger keeps it so).
 *   * Past members still see it (evidence in a dispute); only current members of an active stay
 *     write. Anyone else: not found.
 */
import { createHash } from 'node:crypto';
import { MOVE_IN_LIMITS } from '@flatrimony/shared';
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';

export interface MoveInItemRow {
  id: string;
  roomLabel: string;
  note: string | null;
  storageKey: string;
  sha256: string;
  takenAt: Date;
  location: { lat: number; lng: number } | null;
  addedBy: string | null;
  createdAt: Date;
}

export interface MoveInLogRow {
  id: string;
  stayId: string;
  lockedAt: Date | null;
  contentHash: string | null;
  items: MoveInItemRow[];
  signatures: { userId: string; displayName: string; signedAt: Date }[];
  waitingFor: { userId: string; displayName: string }[];
}

export type MoveInStop =
  | { status: 'not_found' }
  /** The stay is not active (not confirmed yet, or ended): the log is read-only. */
  | { status: 'not_active' }
  | { status: 'locked' };

export interface MoveInRepository {
  /** The stay's log for any member (past ones too); 'not_found' for anyone else. */
  forStay(stayId: string, callerId: string): Promise<MoveInLogRow | null | 'not_found'>;
  start(
    stayId: string,
    callerId: string,
  ): Promise<{ status: 'ok'; log: MoveInLogRow; created: boolean } | MoveInStop>;
  /** A current member of the log's active stay, the log not locked. */
  writable(logId: string, callerId: string): Promise<{ status: 'ok' } | MoveInStop>;
  addItem(
    logId: string,
    callerId: string,
    item: {
      storageKey: string;
      sha256: Buffer;
      roomLabel: string;
      note: string | null;
      takenAt: Date;
      location: { lat: number; lng: number } | null;
    },
  ): Promise<{ status: 'ok'; log: MoveInLogRow } | MoveInStop | { status: 'full' }>;
  /** Removes the caller's own photo; returns its storage key to delete. */
  removeItem(
    logId: string,
    itemId: string,
    callerId: string,
  ): Promise<{ status: 'ok'; storageKey: string; log: MoveInLogRow } | MoveInStop>;
  sign(
    logId: string,
    callerId: string,
  ): Promise<
    { status: 'ok'; log: MoveInLogRow; lockedNow: boolean } | MoveInStop | { status: 'empty' }
  >;
}

const date = (v: Date | string) => (v instanceof Date ? v : new Date(v));

/** The canonical text the content hash is taken over: one line per item, oldest first. */
export function canonicalItems(items: readonly MoveInItemRow[]): string {
  return items
    .map((i) =>
      [
        i.id,
        i.sha256,
        i.roomLabel,
        i.note ?? '',
        i.takenAt.toISOString(),
        i.location ? `${i.location.lat},${i.location.lng}` : '',
      ].join('|'),
    )
    .join('\n');
}

async function logById(tx: Database, logId: string): Promise<MoveInLogRow | null> {
  const { rows } = await sql<{
    id: string;
    stay_id: string;
    locked_at: Date | string | null;
    content_hash: Buffer | null;
  }>`select id, stay_id, locked_at, content_hash from public.move_in_logs where id = ${logId}`.execute(
    tx,
  );
  const l = rows[0];
  if (!l) return null;
  const [items, signatures, waiting] = await Promise.all([
    sql<{
      id: string;
      room_label: string;
      note: string | null;
      storage_key: string;
      sha256: Buffer;
      taken_at: Date | string;
      lat: number | null;
      lng: number | null;
      added_by: string | null;
      created_at: Date | string;
    }>`select i.id, i.room_label, i.note, i.storage_key, i.sha256, i.taken_at,
              extensions.st_y(i.location::extensions.geometry) as lat,
              extensions.st_x(i.location::extensions.geometry) as lng,
              i.added_by, i.created_at
         from public.move_in_log_items i
        where i.log_id = ${logId} order by i.created_at, i.id`.execute(tx),
    sql<{ user_id: string; display_name: string; signed_at: Date | string }>`
      select s.user_id, p.display_name, s.signed_at from public.move_in_log_signatures s
        join public.profiles p on p.id = s.user_id
       where s.log_id = ${logId} order by s.signed_at, s.user_id`.execute(tx),
    sql<{ user_id: string; display_name: string }>`
      select sm.user_id, p.display_name from public.stay_members sm
        join public.profiles p on p.id = sm.user_id and p.deleted_at is null
       where sm.stay_id = ${l.stay_id} and sm.left_on is null
         and not exists (select 1 from public.move_in_log_signatures s
                          where s.log_id = ${logId} and s.user_id = sm.user_id)
       order by p.display_name, sm.user_id`.execute(tx),
  ]);
  return {
    id: l.id,
    stayId: l.stay_id,
    lockedAt: l.locked_at === null ? null : date(l.locked_at),
    contentHash: l.content_hash ? Buffer.from(l.content_hash).toString('hex') : null,
    items: items.rows.map((i) => ({
      id: i.id,
      roomLabel: i.room_label,
      note: i.note,
      storageKey: i.storage_key,
      sha256: Buffer.from(i.sha256).toString('hex'),
      takenAt: date(i.taken_at),
      location:
        i.lat === null || i.lng === null ? null : { lat: Number(i.lat), lng: Number(i.lng) },
      addedBy: i.added_by,
      createdAt: date(i.created_at),
    })),
    signatures: signatures.rows.map((s) => ({
      userId: s.user_id,
      displayName: s.display_name,
      signedAt: date(s.signed_at),
    })),
    waitingFor: waiting.rows.map((w) => ({ userId: w.user_id, displayName: w.display_name })),
  };
}

/** The log locked, with whether the caller may write to it. */
async function lockForWrite(
  tx: Database,
  logId: string,
  callerId: string,
): Promise<{ status: 'ok'; stayId: string } | MoveInStop> {
  const { rows } = await sql<{
    stay_id: string;
    locked: boolean;
    stay_status: string;
    current: boolean;
  }>`
    select l.stay_id, l.locked_at is not null as locked, s.status::text as stay_status,
           exists (select 1 from public.stay_members sm
                    where sm.stay_id = l.stay_id and sm.user_id = ${callerId}
                      and sm.left_on is null) as current
      from public.move_in_logs l join public.stays s on s.id = l.stay_id
     where l.id = ${logId}
     for update of l`.execute(tx);
  const r = rows[0];
  if (!r || !r.current) return { status: 'not_found' };
  if (r.stay_status !== 'active') return { status: 'not_active' };
  if (r.locked) return { status: 'locked' };
  return { status: 'ok', stayId: r.stay_id };
}

async function notifyMembers(tx: Database, stayId: string, exceptId: string, type: string) {
  await sql`
    insert into public.notifications (user_id, type, title_key, params, deep_link)
    select sm.user_id, ${type},
           ${`notifications.${type.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())}`},
           jsonb_build_object('stayId', ${stayId}::text), 'flatrimony://ghar'
      from public.stay_members sm
      join public.profiles p on p.id = sm.user_id and p.deleted_at is null
     where sm.stay_id = ${stayId} and sm.left_on is null and sm.user_id <> ${exceptId}`.execute(tx);
}

export function pgMoveInRepository(db: Database): MoveInRepository {
  return {
    async forStay(stayId, callerId) {
      const member = await sql`select 1 from public.stay_members
        where stay_id = ${stayId} and user_id = ${callerId}`.execute(db);
      if (!member.rows.length) return 'not_found';
      const { rows } = await sql<{ id: string }>`
        select id from public.move_in_logs where stay_id = ${stayId}`.execute(db);
      return rows[0] ? logById(db, rows[0].id) : null;
    },

    async start(stayId, callerId) {
      return db.transaction().execute(async (tx) => {
        const { rows } = await sql<{ status: string; current: boolean }>`
          select s.status::text as status,
                 exists (select 1 from public.stay_members sm where sm.stay_id = s.id
                           and sm.user_id = ${callerId} and sm.left_on is null) as current
            from public.stays s where s.id = ${stayId} for update of s`.execute(tx);
        const s = rows[0];
        if (!s || !s.current) return { status: 'not_found' as const };
        if (s.status !== 'active') return { status: 'not_active' as const };
        const made = await sql<{ id: string }>`
          insert into public.move_in_logs (stay_id, created_by) values (${stayId}, ${callerId})
          on conflict (stay_id) do nothing returning id`.execute(tx);
        const id =
          made.rows[0]?.id ??
          (
            await sql<{
              id: string;
            }>`select id from public.move_in_logs where stay_id = ${stayId}`.execute(tx)
          ).rows[0]!.id;
        return { status: 'ok' as const, log: (await logById(tx, id))!, created: !!made.rows[0] };
      });
    },

    async writable(logId, callerId) {
      return db.transaction().execute(async (tx) => {
        const out = await lockForWrite(tx, logId, callerId);
        return out.status === 'ok' ? { status: 'ok' as const } : out;
      });
    },

    async addItem(logId, callerId, item) {
      return db.transaction().execute(async (tx) => {
        const w = await lockForWrite(tx, logId, callerId);
        if (w.status !== 'ok') return w;
        const n = await sql<{ n: number }>`select count(*)::int as n from public.move_in_log_items
          where log_id = ${logId}`.execute(tx);
        if ((n.rows[0]?.n ?? 0) >= MOVE_IN_LIMITS.maxItems) return { status: 'full' as const };
        const point = item.location
          ? sql`extensions.st_point(${item.location.lng}, ${item.location.lat})::extensions.geography`
          : sql`null`;
        await sql`
          insert into public.move_in_log_items
            (log_id, added_by, room_label, note, storage_key, sha256, taken_at, location)
          values (${logId}, ${callerId}, ${item.roomLabel}, ${item.note}, ${item.storageKey},
                  ${item.sha256}, ${item.takenAt}, ${point})`.execute(tx);
        // The log changed: everyone signs what is there now.
        await sql`delete from public.move_in_log_signatures where log_id = ${logId}`.execute(tx);
        return { status: 'ok' as const, log: (await logById(tx, logId))! };
      });
    },

    async removeItem(logId, itemId, callerId) {
      return db.transaction().execute(async (tx) => {
        const w = await lockForWrite(tx, logId, callerId);
        if (w.status !== 'ok') return w;
        const gone = await sql<{ storage_key: string }>`
          delete from public.move_in_log_items
           where id = ${itemId} and log_id = ${logId} and added_by = ${callerId}
          returning storage_key`.execute(tx);
        if (!gone.rows[0]) return { status: 'not_found' as const };
        await sql`delete from public.move_in_log_signatures where log_id = ${logId}`.execute(tx);
        return {
          status: 'ok' as const,
          storageKey: gone.rows[0].storage_key,
          log: (await logById(tx, logId))!,
        };
      });
    },

    async sign(logId, callerId) {
      return db.transaction().execute(async (tx) => {
        const w = await lockForWrite(tx, logId, callerId);
        if (w.status !== 'ok') return w;
        const before = (await logById(tx, logId))!;
        if (before.items.length === 0) return { status: 'empty' as const };
        await sql`insert into public.move_in_log_signatures (log_id, user_id)
                  values (${logId}, ${callerId}) on conflict do nothing`.execute(tx);
        const after = (await logById(tx, logId))!;
        if (after.waitingFor.length > 0) {
          await notifyMembers(tx, w.stayId, callerId, 'stay.log_signed');
          return { status: 'ok' as const, log: after, lockedNow: false };
        }
        // Everyone living there signed: locked, with a hash over what they signed.
        const hash = createHash('sha256').update(canonicalItems(after.items)).digest();
        await sql`update public.move_in_logs set locked_at = now(), content_hash = ${hash}
                   where id = ${logId}`.execute(tx);
        await notifyMembers(tx, w.stayId, callerId, 'stay.log_locked');
        return { status: 'ok' as const, log: (await logById(tx, logId))!, lockedNow: true };
      });
    },
  };
}

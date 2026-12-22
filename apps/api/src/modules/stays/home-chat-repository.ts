/**
 * The home chat in Postgres (FR-CHAT-10; migration 0053; docs/05 §8.20): a group chat for the
 * members living in an active stay. Each member reads the messages sent since they joined (their
 * confirmation, else the day they joined); a member who left reads and writes nothing. A message a
 * moderator removed is gone from the chat.
 */
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';

export interface HomeMessageRow {
  id: string;
  senderId: string | null;
  senderName: string | null;
  body: string;
  createdAt: Date;
  clientId: string;
  /** The exact creation time as text, for the next page's cursor. */
  cursorAt: string;
}

export type HomeChatStop = { status: 'not_found' } | { status: 'not_active' };

export interface HomeChatRepository {
  /** Newest first; null for anyone not living in the stay now. Opening it reads its notification. */
  list(
    stayId: string,
    callerId: string,
    page: { limit: number; before?: { at: string; id: string } },
  ): Promise<HomeMessageRow[] | null>;
  send(
    stayId: string,
    callerId: string,
    clientId: string,
    body: string,
  ): Promise<
    | { status: 'ok'; message: HomeMessageRow; created: boolean }
    | { status: 'client_id_reused' }
    | HomeChatStop
  >;
}

const columns = sql`m.id, m.sender_id, p.display_name as sender_name, m.body, m.created_at, m.client_id,
  to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at`;

type Raw = {
  id: string;
  sender_id: string | null;
  sender_name: string | null;
  body: string;
  created_at: Date;
  client_id: string;
  cursor_at: string;
};
const toRow = (r: Raw): HomeMessageRow => ({
  id: r.id,
  senderId: r.sender_id,
  senderName: r.sender_name,
  body: r.body,
  createdAt: r.created_at,
  clientId: r.client_id,
  cursorAt: r.cursor_at,
});

export function pgHomeChatRepository(db: Database): HomeChatRepository {
  return {
    async list(stayId, callerId, page) {
      const { rows: me } = await sql<{ since: Date; active: boolean }>`
        select coalesce(sm.confirmed_at, sm.joined_on::timestamptz) as since,
               st.status = 'active' as active
          from public.stay_members sm join public.stays st on st.id = sm.stay_id
         where sm.stay_id = ${stayId} and sm.user_id = ${callerId} and sm.left_on is null`.execute(
        db,
      );
      if (!me[0]) return null;
      const before = page.before
        ? sql`and (m.created_at, m.id) < (${page.before.at}::timestamptz, ${page.before.id}::uuid)`
        : sql``;
      const { rows } = await sql<Raw>`
        select ${columns}
          from public.stay_messages m left join public.profiles p on p.id = m.sender_id
         where m.stay_id = ${stayId} and m.created_at >= ${me[0].since}
           and m.deleted_at is null
           ${before}
         order by m.created_at desc, m.id desc
         limit ${page.limit}`.execute(db);
      if (!page.before)
        await sql`update public.notifications set read_at = now()
                   where user_id = ${callerId} and type = 'stay.message' and read_at is null
                     and params ->> 'stayId' = ${stayId}`.execute(db);
      return rows.map(toRow);
    },

    async send(stayId, callerId, clientId, body) {
      return db.transaction().execute(async (tx) => {
        const { rows: s } = await sql<{ status: string; others: string[]; living: boolean }>`
          select st.status::text as status,
                 array(select sm.user_id from public.stay_members sm
                        where sm.stay_id = st.id and sm.left_on is null
                          and sm.user_id <> ${callerId}) as others,
                 exists (select 1 from public.stay_members sm where sm.stay_id = st.id
                           and sm.user_id = ${callerId} and sm.left_on is null) as living
            from public.stays st where st.id = ${stayId}
           for share of st`.execute(tx);
        const st = s[0];
        if (!st || !st.living) return { status: 'not_found' as const };
        if (st.status !== 'active') return { status: 'not_active' as const };

        // A retried send (same client id, sender and text) is the message already sent.
        const { rows: existing } = await sql<Raw>`
          select ${columns}
            from public.stay_messages m left join public.profiles p on p.id = m.sender_id
           where m.stay_id = ${stayId} and m.client_id = ${clientId}`.execute(tx);
        if (existing[0]) {
          if (existing[0].sender_id !== callerId || existing[0].body !== body)
            return { status: 'client_id_reused' as const };
          return { status: 'ok' as const, message: toRow(existing[0]), created: false };
        }

        const { rows } = await sql<Raw>`
          with m as (
            insert into public.stay_messages (stay_id, sender_id, body, client_id)
            values (${stayId}, ${callerId}, ${body}, ${clientId})
            returning *)
          select ${columns} from m left join public.profiles p on p.id = m.sender_id`.execute(tx);
        // One unread "new message at home" notification per member at a time.
        for (const other of st.others)
          await sql`
            insert into public.notifications (user_id, type, title_key, params, deep_link)
            select ${other}, 'stay.message', 'notifications.stay.message',
                   ${JSON.stringify({ stayId })}::jsonb, 'flatrimony://ghar/chat'
             where not exists (
               select 1 from public.notifications n
                where n.user_id = ${other} and n.type = 'stay.message' and n.read_at is null
                  and n.params ->> 'stayId' = ${stayId})`.execute(tx);
        return { status: 'ok' as const, message: toRow(rows[0]!), created: true };
      });
    },
  };
}

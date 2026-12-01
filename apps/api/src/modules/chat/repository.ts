/**
 * Matches and messages in Postgres (T5.2; FR-CHAT-01..05; docs/05 §8.9–8.10, docs/04 §6.6).
 *
 * A send is one transaction under an advisory lock per sender, so two sends at the same moment
 * cannot both pass the new-conversation cap (FR-CHAT-04), and the "first 5 messages" count used
 * for masking (FR-CHAT-05) is the one the message lands in. The database's own triggers check the
 * rest again (members only, open matches, visible text, receipts).
 */
import { sql } from 'kysely';
import { checkMessage, EARLY_MESSAGES, type ContentReason } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

export const DEFAULT_NEW_CONVERSATION_LIMIT = 10;
/** FR-CHAT-04: an account is new for 3 days, or until it has received replies in 2 chats. */
const NEW_ACCOUNT_DAYS = 3;
const NEW_ACCOUNT_REPLIES = 2;

export interface MatchRow {
  id: string;
  kind: 'person' | 'room';
  status: 'matched' | 'chatting' | 'met' | 'moving_in' | 'closed';
  listingId: string | null;
  listingTitle: string | null;
  breakdown: unknown;
  createdAt: Date;
  lastMessageAt: Date | null;
  /** Paging keys at Postgres' microsecond precision (a JS Date keeps only milliseconds). */
  cursorLast: string | null;
  cursorCreated: string;
  callerVerified: boolean;
  /** The caller is suspended now (they may read, not write). */
  callerSuspended: boolean;
  other: { id: string; displayName: string; verified: boolean; photoPath: string | null };
  /** A block either way (the match is closed by the block flow, T5.8; hidden meanwhile). */
  blocked: boolean;
  unreadCount: number;
  lastMessage: {
    senderId: string | null;
    kind: string;
    body: string | null;
    deleted: boolean;
    createdAt: Date;
  } | null;
}

export interface MessageRow {
  id: string;
  matchId: string;
  senderId: string | null;
  kind: 'text' | 'image' | 'system' | 'meetup' | 'contact_share';
  body: string | null;
  metadata: Record<string, unknown>;
  isFlagged: boolean;
  createdAt: Date;
  deliveredAt: Date | null;
  readAt: Date | null;
  deletedAt: Date | null;
  /** created_at at microsecond precision, for cursors. */
  cursorAt: string;
}

export type SendOutcome =
  | { status: 'ok'; message: MessageRow; created: boolean; reasons: ContentReason[] }
  | { status: 'closed' }
  | { status: 'conversation_limit'; limit: number };

export interface ChatRepository {
  /** The match as one of its members sees it; null when the caller is not a member. */
  match(matchId: string, callerId: string): Promise<MatchRow | null>;
  matches(
    callerId: string,
    opts: {
      closed: boolean;
      limit: number;
      after?: { at: string | null; created: string; id: string };
    },
  ): Promise<MatchRow[]>;
  /** Newest first, before the cursor. */
  messages(
    matchId: string,
    opts: { limit: number; before?: { at: string; id: string } },
  ): Promise<MessageRow[]>;
  /** The other member's messages reached the caller's app (FR-CHAT-02 receipts). */
  markDelivered(matchId: string, callerId: string): Promise<void>;
  /** Marks the other member's messages up to and including that one as read; how many changed. */
  markRead(matchId: string, callerId: string, upToMessageId: string): Promise<number | null>;
  send(write: {
    matchId: string;
    senderId: string;
    recipientId: string;
    clientId: string;
    body: string;
  }): Promise<SendOutcome>;
}

/** Midnight in India, today (the conversation cap resets then). */
const IST_MIDNIGHT = sql<Date>`(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`;

/** A timestamp as text at microsecond precision (UTC, ISO 8601). */
const exact = (column: string) =>
  sql<string>`to_char(${sql.ref(column)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const messageColumns = [
  'id',
  'match_id',
  'sender_id',
  'kind',
  'body',
  'metadata',
  'is_flagged',
  'created_at',
  'delivered_at',
  'read_at',
  'deleted_at',
] as const;

type MessageRecord = {
  id: string;
  match_id: string;
  sender_id: string | null;
  kind: string;
  body: string | null;
  metadata: unknown;
  is_flagged: boolean;
  created_at: Date | string;
  delivered_at: Date | string | null;
  read_at: Date | string | null;
  deleted_at: Date | string | null;
  cursor_at: string;
};

const date = (v: Date | string) => (v instanceof Date ? v : new Date(v));
const dateOrNull = (v: Date | string | null) => (v === null ? null : date(v));

const toMessage = (r: MessageRecord): MessageRow => ({
  id: r.id,
  matchId: r.match_id,
  senderId: r.sender_id,
  kind: r.kind as MessageRow['kind'],
  body: r.body,
  metadata: (typeof r.metadata === 'string' ? JSON.parse(r.metadata) : r.metadata) as Record<
    string,
    unknown
  >,
  isFlagged: r.is_flagged,
  createdAt: date(r.created_at),
  deliveredAt: dateOrNull(r.delivered_at),
  readAt: dateOrNull(r.read_at),
  deletedAt: dateOrNull(r.deleted_at),
  cursorAt: r.cursor_at,
});

export function pgChatRepository(db: Database): ChatRepository {
  /** Matches of the caller with everything the list and the header show. */
  function matchQuery(callerId: string) {
    return sql<{
      id: string;
      kind: 'person' | 'room';
      status: MatchRow['status'];
      listing_id: string | null;
      listing_title: string | null;
      breakdown: unknown;
      created_at: Date;
      last_message_at: Date | null;
      cursor_last: string | null;
      cursor_created: string;
      caller_verified: boolean;
      caller_suspended: boolean;
      other_id: string;
      other_name: string;
      other_verified: boolean;
      other_photo: string | null;
      blocked: boolean;
      unread: string;
      lm_sender: string | null;
      lm_kind: string | null;
      lm_body: string | null;
      lm_deleted: boolean | null;
      lm_created: Date | null;
    }>`
      select m.id, m.kind, m.status, m.listing_id, l.title as listing_title, m.breakdown,
             m.created_at, m.last_message_at,
             to_char(m.last_message_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_last,
             to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_created,
             me.is_identity_verified as caller_verified,
             coalesce(me.suspended_until > now(), false) as caller_suspended,
             o.id as other_id, o.display_name as other_name, o.is_identity_verified as other_verified,
             (select ph.storage_path from public.profile_photos ph
               where ph.user_id = o.id and ph.moderation_status <> 'rejected'
               order by ph.position limit 1) as other_photo,
             exists (select 1 from public.blocks b
                      where (b.blocker_id = ${callerId} and b.blocked_id = o.id)
                         or (b.blocker_id = o.id and b.blocked_id = ${callerId})) as blocked,
             (select count(*) from public.messages x
               where x.match_id = m.id and x.sender_id = o.id
                 and x.read_at is null and x.deleted_at is null) as unread,
             lm.sender_id as lm_sender, lm.kind as lm_kind, lm.body as lm_body,
             lm.deleted_at is not null as lm_deleted, lm.created_at as lm_created
        from public.matches m
        join public.profiles me on me.id = ${callerId} and me.deleted_at is null
        join public.profiles o
          on o.id = case when m.user_a = ${callerId} then m.user_b else m.user_a end
        left join public.listings l on l.id = m.listing_id and l.deleted_at is null
        left join lateral (
          select x.sender_id, x.kind, x.body, x.deleted_at, x.created_at
            from public.messages x
           where x.match_id = m.id
           order by x.created_at desc, x.id desc
           limit 1
        ) lm on m.status <> 'closed'
       where ${callerId} in (m.user_a, m.user_b)`;
  }

  type Raw = Awaited<ReturnType<ReturnType<typeof matchQuery>['execute']>>['rows'][number];
  const toMatch = (r: Raw): MatchRow => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    listingId: r.listing_id,
    listingTitle: r.listing_title,
    breakdown: r.breakdown,
    createdAt: date(r.created_at),
    lastMessageAt: r.last_message_at === null ? null : date(r.last_message_at),
    cursorLast: r.cursor_last,
    cursorCreated: r.cursor_created,
    callerVerified: r.caller_verified,
    callerSuspended: r.caller_suspended,
    other: {
      id: r.other_id,
      displayName: r.other_name,
      verified: r.other_verified,
      photoPath: r.other_photo,
    },
    blocked: r.blocked,
    unreadCount: Number(r.unread),
    lastMessage:
      r.lm_created === null
        ? null
        : {
            senderId: r.lm_sender,
            kind: r.lm_kind!,
            body: r.lm_body,
            deleted: r.lm_deleted === true,
            createdAt: date(r.lm_created),
          },
  });

  async function newConversationLimit(tx: Database): Promise<number> {
    const row = await tx
      .selectFrom('ref.app_config')
      .select('value')
      .where('key', '=', 'new_account_daily_conversations')
      .executeTakeFirst();
    const n = Number(row?.value);
    return Number.isInteger(n) && n > 0 && n <= 1000 ? n : DEFAULT_NEW_CONVERSATION_LIMIT;
  }

  return {
    async match(matchId, callerId) {
      const { rows } =
        await sql<Raw>`select * from (${matchQuery(callerId)}) q where q.id = ${matchId}`.execute(
          db,
        );
      return rows[0] ? toMatch(rows[0]) : null;
    },

    async matches(callerId, opts) {
      const after = opts.after;
      // lastMessageAt desc (never-written matches last), then createdAt desc, then id.
      const { rows } = await sql<Raw>`
        select * from (${matchQuery(callerId)}) q
         where ${opts.closed ? sql`q.status = 'closed'` : sql`q.status <> 'closed'`}
           and not q.blocked
           ${
             after
               ? sql`and (coalesce(q.last_message_at, '-infinity'::timestamptz), q.created_at, q.id)
                       < (coalesce(${after.at}::timestamptz, '-infinity'::timestamptz), ${after.created}::timestamptz, ${after.id}::uuid)`
               : sql``
           }
         order by coalesce(q.last_message_at, '-infinity'::timestamptz) desc, q.created_at desc, q.id desc
         limit ${opts.limit}`.execute(db);
      return rows.map(toMatch);
    },

    async messages(matchId, opts) {
      let q = db
        .selectFrom('messages')
        .select([...messageColumns, exact('created_at').as('cursor_at')])
        .where('match_id', '=', matchId)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(opts.limit);
      if (opts.before) {
        const { at, id } = opts.before;
        q = q.where(sql<boolean>`(created_at, id) < (${at}::timestamptz, ${id}::uuid)`);
      }
      return (await q.execute()).map((r) => toMessage(r as MessageRecord));
    },

    async markDelivered(matchId, callerId) {
      await db
        .updateTable('messages')
        .set({ delivered_at: sql`now()` })
        .where('match_id', '=', matchId)
        .where('sender_id', 'is not', null)
        .where('sender_id', '<>', callerId)
        .where('delivered_at', 'is', null)
        .execute();
    },

    async markRead(matchId, callerId, upToMessageId) {
      return db.transaction().execute(async (tx) => {
        const upTo = await tx
          .selectFrom('messages')
          .select('id')
          .where('id', '=', upToMessageId)
          .where('match_id', '=', matchId)
          .executeTakeFirst();
        if (!upTo) return null;
        const res = await tx
          .updateTable('messages')
          .set({
            delivered_at: sql`coalesce(delivered_at, now())`,
            read_at: sql`now()`,
          })
          .where('match_id', '=', matchId)
          .where('sender_id', 'is not', null)
          .where('sender_id', '<>', callerId)
          .where('read_at', 'is', null)
          .where(
            sql<boolean>`(created_at, id) <= (select u.created_at, u.id from public.messages u where u.id = ${upTo.id})`,
          )
          .executeTakeFirst();
        return Number(res.numUpdatedRows);
      });
    },

    async send(w) {
      return db.transaction().execute(async (tx) => {
        await sql`select pg_advisory_xact_lock(hashtextextended(${`chat:${w.senderId}`}, 0))`.execute(
          tx,
        );
        // A retried send (same client id) is the message already sent.
        const existing = await tx
          .selectFrom('messages')
          .select([...messageColumns, exact('created_at').as('cursor_at')])
          .where('match_id', '=', w.matchId)
          .where('client_id', '=', w.clientId)
          .executeTakeFirst();
        if (existing)
          return {
            status: 'ok' as const,
            message: toMessage(existing as MessageRecord),
            created: false,
            reasons: [],
          };

        const match = await tx
          .selectFrom('matches')
          .select('status')
          .where('id', '=', w.matchId)
          .forUpdate()
          .executeTakeFirst();
        if (!match || match.status === 'closed') return { status: 'closed' as const };

        const before = await tx
          .selectFrom('messages')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('match_id', '=', w.matchId)
          .where('sender_id', 'is not', null)
          .executeTakeFirstOrThrow();
        const earlier = Number(before.n);

        // FR-CHAT-04: starting a conversation (the first message of a chat) is capped per day for
        // new accounts (< 3 days old, or replies received in fewer than 2 chats).
        if (earlier === 0) {
          const { rows } = await sql<{ is_new: boolean }>`
            select (p.created_at > now() - make_interval(days => ${NEW_ACCOUNT_DAYS})
                    or (select count(distinct x.match_id) from public.messages x
                          join public.matches m on m.id = x.match_id
                         where ${w.senderId} in (m.user_a, m.user_b)
                           and x.sender_id is not null and x.sender_id <> ${w.senderId}) < ${NEW_ACCOUNT_REPLIES}
                   ) as is_new
              from public.profiles p where p.id = ${w.senderId}`.execute(tx);
          if (rows[0]?.is_new) {
            const limit = await newConversationLimit(tx);
            const { rows: started } = await sql<{ n: string }>`
              select count(*) as n from public.matches m
               where ${w.senderId} in (m.user_a, m.user_b)
                 and (select x.sender_id from public.messages x
                       where x.match_id = m.id and x.sender_id is not null
                       order by x.created_at, x.id limit 1) = ${w.senderId}
                 and (select min(x.created_at) from public.messages x
                       where x.match_id = m.id and x.sender_id is not null) >= ${IST_MIDNIGHT}`.execute(
              tx,
            );
            if (Number(started[0]?.n ?? 0) >= limit)
              return { status: 'conversation_limit' as const, limit };
          }
        }

        const check = checkMessage(w.body, { early: earlier < EARLY_MESSAGES });
        const inserted = await tx
          .insertInto('messages')
          .values({
            match_id: w.matchId,
            sender_id: w.senderId,
            kind: 'text',
            body: check.body,
            // Only that something was hidden: never what.
            metadata: JSON.stringify(check.masked ? { masked: true } : {}),
            client_id: w.clientId,
            is_flagged: check.flagged,
          })
          .returning([...messageColumns, exact('created_at').as('cursor_at')])
          .executeTakeFirstOrThrow();

        if (check.flagged) {
          // FR-CHAT-05: evidence for moderators and the broker score; ids and rules, never the text.
          await tx
            .insertInto('private.broker_signals')
            .values({
              user_id: w.senderId,
              signal: check.reasons.includes('scam_phrase') ? 'keyword' : 'payment_ask',
              weight: check.reasons.includes('scam_phrase') ? 10 : 15,
              details: JSON.stringify({
                matchId: w.matchId,
                messageId: inserted.id,
                reasons: check.reasons,
              }),
            })
            .execute();
        }

        // One unread "new message" notification per chat at a time (push delivery: T5.7).
        await sql`
          insert into public.notifications (user_id, type, title_key, params, deep_link)
          select ${w.recipientId}, 'message.received', 'notifications.message.received',
                 ${JSON.stringify({ matchId: w.matchId })}::jsonb, ${`flatrimony://matches/${w.matchId}`}
           where not exists (
             select 1 from public.notifications n
              where n.user_id = ${w.recipientId} and n.type = 'message.received'
                and n.read_at is null and n.params ->> 'matchId' = ${w.matchId})`.execute(tx);

        return {
          status: 'ok' as const,
          message: toMessage(inserted as MessageRecord),
          created: true,
          reasons: check.reasons,
        };
      });
    },
  };
}

/**
 * Matches and messages in Postgres (T5.2; FR-CHAT-01..05; docs/05 §8.9–8.10, docs/04 §6.6).
 *
 * A send is one transaction under an advisory lock per sender, so two sends at the same moment
 * cannot both pass the new-conversation cap (FR-CHAT-04), and the "first 5 messages" count used
 * for masking (FR-CHAT-05) is the one the message lands in. The database's own triggers check the
 * rest again (members only, open matches, visible text, receipts).
 */
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { checkMessage, EARLY_MESSAGES, type ContentReason } from '@flatrimony/shared';
import type { DB, Json } from '@flatrimony/db-types';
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
    warning: boolean;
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
  clientId: string;
  /** created_at at microsecond precision, for cursors. */
  cursorAt: string;
}

export type SendOutcome =
  | { status: 'ok'; message: MessageRow; created: boolean; reasons: ContentReason[] }
  | { status: 'closed' }
  /** A block either way, now. */
  | { status: 'not_found' }
  | { status: 'suspended' }
  /** One of the two is not (or no longer) DigiLocker-verified. */
  | { status: 'verification' }
  /** The client id was already used for a different message. */
  | { status: 'client_id_reused' }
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
  /** The match's message with the sender app's id, if one was sent (an image retry). */
  messageByClientId(matchId: string, clientId: string): Promise<MessageRow | null>;
  /** One message of the match by its id, or null. */
  messageById(matchId: string, messageId: string): Promise<MessageRow | null>;
  /** Marks the other member's messages up to and including that one as read; how many changed. */
  markRead(matchId: string, callerId: string, upToMessageId: string): Promise<number | null>;
  send(
    write: {
      matchId: string;
      senderId: string;
      recipientId: string;
      clientId: string;
    } & (
      | { kind?: 'text'; body: string }
      /** FR-CHAT-02: an image already re-encoded and stored under `key` (chat-images bucket). */
      | { kind: 'image'; image: { key: string; width: number; height: number } }
    ),
  ): Promise<SendOutcome>;
  /** Both members' house-rules quiz answers (FR-CHAT-09), unchecked JSON; null when not given. */
  houseRules(
    matchId: string,
    callerId: string,
    otherId: string,
  ): Promise<{ mine: unknown; theirs: unknown }>;
  /** Saves (or replaces) the caller's answers. */
  saveHouseRules(matchId: string, callerId: string, answers: object): Promise<void>;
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
  'client_id',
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
  client_id: string;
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
  clientId: r.client_id,
  cursorAt: r.cursor_at,
});

/** One unread "new message" notification per chat at a time (push delivery: T5.7). */
async function notifyRecipient(tx: Transaction<DB>, recipientId: string, matchId: string) {
  await sql`
    insert into public.notifications (user_id, type, title_key, params, deep_link)
    select ${recipientId}, 'message.received', 'notifications.message.received',
           ${JSON.stringify({ matchId })}::jsonb, ${`flatrimony://matches/${matchId}`}
     where not exists (
       select 1 from public.notifications n
        where n.user_id = ${recipientId} and n.type = 'message.received'
          and n.read_at is null and n.params ->> 'matchId' = ${matchId})`.execute(tx);
}

export function pgChatRepository(db: Database): ChatRepository {
  /**
   * The caller's matches with everything the list and the header show. The page is chosen from
   * `matches` alone first (status, block, cursor, order, limit), so the per-match details (the
   * other member, the unread count, the last message, the photo) are looked up for that page only.
   */
  function matchQuery(callerId: string, page: { where: RawBuilder<unknown>; limit?: number }) {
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
      lm_flagged: boolean | null;
      lm_created: Date | null;
    }>`
      with page as (
        select m.*,
               case when m.user_a = ${callerId} then m.user_b else m.user_a end as other_id,
               exists (select 1 from public.blocks b
                        where (b.blocker_id = ${callerId}
                               and b.blocked_id = case when m.user_a = ${callerId} then m.user_b else m.user_a end)
                           or (b.blocked_id = ${callerId}
                               and b.blocker_id = case when m.user_a = ${callerId} then m.user_b else m.user_a end)
                      ) as blocked
          from public.matches m
         where (m.user_a = ${callerId} or m.user_b = ${callerId})
      ),
      chosen as (
        select * from page m
         where ${page.where}
         order by coalesce(m.last_message_at, '-infinity'::timestamptz) desc, m.created_at desc, m.id desc
         ${page.limit === undefined ? sql`` : sql`limit ${page.limit}`}
      )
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
             m.blocked,
             (select count(*) from public.messages x
               where x.match_id = m.id and x.sender_id = o.id
                 and x.read_at is null and x.deleted_at is null) as unread,
             lm.sender_id as lm_sender, lm.kind as lm_kind, lm.body as lm_body,
             lm.deleted_at is not null as lm_deleted, lm.is_flagged as lm_flagged,
             lm.created_at as lm_created
        from chosen m
        join public.profiles me on me.id = ${callerId} and me.deleted_at is null
        -- A deleted member is gone from the list and the detail at once (docs/04 §12: every query
        -- filters deleted_at), though the match row waits for the purge.
        join public.profiles o on o.id = m.other_id and o.deleted_at is null
        left join public.listings l on l.id = m.listing_id and l.deleted_at is null
        left join lateral (
          select x.sender_id, x.kind, x.body, x.deleted_at, x.is_flagged, x.created_at
            from public.messages x
           where x.match_id = m.id
           order by x.created_at desc, x.id desc
           limit 1
        ) lm on m.status <> 'closed'
       order by coalesce(m.last_message_at, '-infinity'::timestamptz) desc, m.created_at desc, m.id desc`;
  }

  type Raw = Awaited<ReturnType<ReturnType<typeof matchQuery>['execute']>>['rows'][number];
  const toMatch = (r: Raw, callerId: string): MatchRow => ({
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
            // The recipient's warning, as on the message itself (FR-CHAT-05).
            warning: r.lm_flagged === true && r.lm_sender !== null && r.lm_sender !== callerId,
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
    async houseRules(matchId, callerId, otherId) {
      const rows = await db
        .selectFrom('private.house_rules_answers')
        .select(['user_id', 'answers'])
        .where('match_id', '=', matchId)
        .where('user_id', 'in', [callerId, otherId])
        .execute();
      const of = (id: string) => rows.find((r) => r.user_id === id)?.answers ?? null;
      return { mine: of(callerId), theirs: of(otherId) };
    },

    async saveHouseRules(matchId, callerId, answers) {
      const json = sql<Json>`${JSON.stringify(answers)}::jsonb`;
      await db
        .insertInto('private.house_rules_answers')
        .values({ match_id: matchId, user_id: callerId, answers: json })
        .onConflict((oc) =>
          oc
            .columns(['match_id', 'user_id'])
            .doUpdateSet({ answers: json, updated_at: sql`now()` }),
        )
        .execute();
    },

    async match(matchId, callerId) {
      const { rows } = await matchQuery(callerId, { where: sql`m.id = ${matchId}` }).execute(db);
      return rows[0] ? toMatch(rows[0], callerId) : null;
    },

    async matches(callerId, opts) {
      const after = opts.after;
      // lastMessageAt desc (never-written matches last), then createdAt desc, then id.
      const { rows } = await matchQuery(callerId, {
        where: sql`${opts.closed ? sql`m.status = 'closed'` : sql`m.status <> 'closed'`}
           and not m.blocked
           ${
             after
               ? sql`and (coalesce(m.last_message_at, '-infinity'::timestamptz), m.created_at, m.id)
                       < (coalesce(${after.at}::timestamptz, '-infinity'::timestamptz), ${after.created}::timestamptz, ${after.id}::uuid)`
               : sql``
           }`,
        limit: opts.limit,
      }).execute(db);
      return rows.map((r) => toMatch(r, callerId));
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
        // The chat is read: its "new message" notification is too (the badge, T5.7).
        await tx
          .updateTable('notifications')
          .set({ read_at: sql`now()` })
          .where('user_id', '=', callerId)
          .where('type', '=', 'message.received')
          .where('read_at', 'is', null)
          .where(sql<boolean>`params ->> 'matchId' = ${matchId}`)
          .execute();
        return Number(res.numUpdatedRows);
      });
    },

    async messageByClientId(matchId, clientId) {
      const row = await db
        .selectFrom('messages')
        .select([...messageColumns, exact('created_at').as('cursor_at')])
        .where('match_id', '=', matchId)
        .where('client_id', '=', clientId)
        .executeTakeFirst();
      return row ? toMessage(row as MessageRecord) : null;
    },

    async messageById(matchId, messageId) {
      const row = await db
        .selectFrom('messages')
        .select([...messageColumns, exact('created_at').as('cursor_at')])
        .where('match_id', '=', matchId)
        .where('id', '=', messageId)
        .executeTakeFirst();
      return row ? toMessage(row as MessageRecord) : null;
    },

    async send(w) {
      return db.transaction().execute(async (tx) => {
        await sql`select pg_advisory_xact_lock(hashtextextended(${`chat:${w.senderId}`}, 0))`.execute(
          tx,
        );
        const match = await tx
          .selectFrom('matches')
          .select(['status', 'user_a', 'user_b'])
          .where('id', '=', w.matchId)
          .forUpdate()
          .executeTakeFirst();
        if (!match || match.status === 'closed') return { status: 'closed' as const };

        // A retried send (same client id, same sender) is the message already sent; the same
        // client id with other text is a different message under a reused id.
        const existing = await tx
          .selectFrom('messages')
          .select([...messageColumns, exact('created_at').as('cursor_at')])
          .where('match_id', '=', w.matchId)
          .where('client_id', '=', w.clientId)
          .executeTakeFirst();
        if (existing) {
          // The stored text may have been masked when it was sent: either form is the same text.
          // An image retried is the image already sent (its upload was spent by the first try).
          const same =
            existing.sender_id === w.senderId &&
            existing.deleted_at === null &&
            ('image' in w
              ? existing.kind === 'image'
              : existing.kind === 'text' &&
                (existing.body === w.body ||
                  existing.body === checkMessage(w.body, { early: true }).body));
          if (!same) return { status: 'client_id_reused' as const };
          return {
            status: 'ok' as const,
            message: toMessage(existing as MessageRecord),
            created: false,
            reasons: [],
          };
        }

        // Checked again inside the transaction (the route checked before it started): a block,
        // a suspension or a lost verification that lands meanwhile stops the message.
        const { rows: gate } = await sql<{
          blocked: boolean;
          suspended: boolean;
          sender_verified: boolean;
          recipient_verified: boolean;
        }>`
          select exists (select 1 from public.blocks b
                          where (b.blocker_id = ${w.senderId} and b.blocked_id = ${w.recipientId})
                             or (b.blocker_id = ${w.recipientId} and b.blocked_id = ${w.senderId})) as blocked,
                 coalesce(s.suspended_until > now(), false) as suspended,
                 s.is_identity_verified as sender_verified,
                 r.is_identity_verified as recipient_verified
            from public.profiles s, public.profiles r
           where s.id = ${w.senderId} and r.id = ${w.recipientId}`.execute(tx);
        const g = gate[0];
        if (!g || g.blocked) return { status: 'not_found' as const };
        if (g.suspended) return { status: 'suspended' as const };
        if (!g.sender_verified || !g.recipient_verified) return { status: 'verification' as const };

        // Messages people wrote: share notes (contact_share) and system messages never count, for
        // masking or for the new-conversation cap.
        const { rows: counts } = await sql<{ mine: string; theirs: string }>`
          select count(*) filter (where sender_id = ${w.senderId}) as mine,
                 count(*) filter (where sender_id = ${w.recipientId}) as theirs
            from public.messages where match_id = ${w.matchId} and sender_id is not null and kind in ('text', 'image')`.execute(
          tx,
        );
        const mine = Number(counts[0]?.mine ?? 0);
        const theirs = Number(counts[0]?.theirs ?? 0);
        const earlier = mine + theirs;

        // FR-CHAT-04: starting a conversation (the first message of a chat) is capped per day for
        // new accounts (< 3 days old, or replies received in fewer than 2 chats).
        if (earlier === 0) {
          const { rows } = await sql<{ is_new: boolean }>`
            select (p.created_at > now() - make_interval(days => ${NEW_ACCOUNT_DAYS})
                    -- Replies: chats where the other member wrote after the sender's first message.
                    or (select count(distinct x.match_id) from public.messages x
                          join public.matches m on m.id = x.match_id
                         where ${w.senderId} in (m.user_a, m.user_b)
                           and x.sender_id is not null and x.sender_id <> ${w.senderId} and x.kind in ('text', 'image')
                           and exists (select 1 from public.messages y
                                        where y.match_id = x.match_id and y.sender_id = ${w.senderId} and y.kind in ('text', 'image')
                                          and (y.created_at, y.id) < (x.created_at, x.id))) < ${NEW_ACCOUNT_REPLIES}
                   ) as is_new
              from public.profiles p where p.id = ${w.senderId}`.execute(tx);
          if (rows[0]?.is_new) {
            const limit = await newConversationLimit(tx);
            const { rows: started } = await sql<{ n: string }>`
              select count(*) as n from public.matches m
               where ${w.senderId} in (m.user_a, m.user_b)
                 and (select x.sender_id from public.messages x
                       where x.match_id = m.id and x.sender_id is not null and x.kind in ('text', 'image')
                       order by x.created_at, x.id limit 1) = ${w.senderId}
                 and (select min(x.created_at) from public.messages x
                       where x.match_id = m.id and x.sender_id is not null and x.kind in ('text', 'image')) >= ${IST_MIDNIGHT}`.execute(
              tx,
            );
            if (Number(started[0]?.n ?? 0) >= limit)
              return { status: 'conversation_limit' as const, limit };
          }
        }

        if ('image' in w) {
          // No text to check: images are reported like any message (FR-CHAT-06).
          const image = await tx
            .insertInto('messages')
            .values({
              match_id: w.matchId,
              sender_id: w.senderId,
              kind: 'image',
              body: null,
              metadata: JSON.stringify({ image: w.image }),
              client_id: w.clientId,
            })
            .returning([...messageColumns, exact('created_at').as('cursor_at')])
            .executeTakeFirstOrThrow();
          await notifyRecipient(tx, w.recipientId, w.matchId);
          return {
            status: 'ok' as const,
            message: toMessage(image as MessageRecord),
            created: true,
            reasons: [],
          };
        }

        // FR-CHAT-05: masked until both have written EARLY_MESSAGES each (one member writing alone
        // cannot end it).
        const early = mine < EARLY_MESSAGES || theirs < EARLY_MESSAGES;
        // The sender's last few messages (the last 30 minutes), for a number split over messages.
        const previous = early
          ? (
              await tx
                .selectFrom('messages')
                .select(['body', 'created_at'])
                .where('match_id', '=', w.matchId)
                .where('sender_id', '=', w.senderId)
                .where('deleted_at', 'is', null)
                .where('created_at', '>', sql<Date>`now() - interval '30 minutes'`)
                .where('kind', '=', 'text')
                .orderBy('created_at', 'desc')
                .orderBy('id', 'desc')
                .limit(3)
                .execute()
            )
              .reverse()
              .map((r) => r.body ?? '')
          : [];
        const check = checkMessage(w.body, { early, previous });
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

        await notifyRecipient(tx, w.recipientId, w.matchId);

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

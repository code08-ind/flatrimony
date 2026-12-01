/**
 * Matches and messages (docs/05 §8.9–8.10; FR-CHAT-01..05). `.strict()` objects make an accidental
 * extra field (a phone, the other member's answers) a test failure.
 */
import { z } from 'zod';
import { MatchStatus, MessageKind } from '../enums.js';
import { IsoDateTime, Uuid } from '../primitives.js';
import { RishtaReport } from './rishta.js';

/** A message as a member of its match sees it. */
export const Message = z
  .object({
    id: Uuid,
    matchId: Uuid,
    /** Null for system messages (and once the sender's account is gone). */
    senderId: Uuid.nullable(),
    kind: MessageKind,
    /** Null for a deleted message (a tombstone) and for kinds without text. */
    body: z.string().nullable(),
    /** Ids and event names for system, meet-up and contact-share messages; never personal data. */
    metadata: z.record(z.string(), z.unknown()),
    createdAt: IsoDateTime,
    deliveredAt: IsoDateTime.nullable(),
    readAt: IsoDateTime.nullable(),
    deleted: z.boolean(),
    /** To the recipient only: the message used scam or broker words (FR-CHAT-05). */
    warning: z.boolean(),
    /** To the sender only: contact details were hidden (FR-CHAT-03). */
    masked: z.boolean(),
    /** To the sender only: the app's id for the message, to settle its pending copy. */
    clientId: Uuid.nullable(),
  })
  .strict();
export type Message = z.infer<typeof Message>;

export const MessagePage = z.object({
  data: z.array(Message),
  page: z.object({ nextCursor: z.string().nullable(), hasMore: z.boolean() }),
});
export type MessagePage = z.infer<typeof MessagePage>;

export const MessagesQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(50),
    cursor: z.string().max(200).optional(),
  })
  .strict();

/** `POST /matches/{matchId}/messages`. Image messages are P1 (FR-CHAT-02). */
export const SendMessageRequest = z
  .object({
    /** The app's id for the message: a retried send is one message. */
    clientId: Uuid,
    kind: z.literal('text'),
    body: z.string().min(1).max(2000),
  })
  .strict();
export type SendMessageRequest = z.infer<typeof SendMessageRequest>;

export const ReadRequest = z.object({ upToMessageId: Uuid }).strict();
export const ReadResponse = z.object({ read: z.number().int().min(0) }).strict();

/** Why the caller cannot send yet (FR-CHAT-01), or null when they can. */
export const ChatBlocker = z.enum([
  'verification.required',
  'verification.other_party_pending',
  'match.closed',
]);

/** A match in the caller's list (the Rishtas tab). */
export const MatchSummary = z
  .object({
    id: Uuid,
    kind: z.enum(['person', 'room']),
    status: MatchStatus,
    other: z
      .object({
        id: Uuid,
        displayName: z.string(),
        photoUrl: z.url().nullable(),
        verified: z.boolean(),
      })
      .strict(),
    /** A room match's room (null for a person match, or once the room was deleted). */
    listing: z.object({ id: Uuid, title: z.string() }).strict().nullable(),
    /** The newest message, for the list's preview (null before the first, and for closed chats). */
    lastMessage: z
      .object({
        senderId: Uuid.nullable(),
        kind: MessageKind,
        body: z.string().nullable(),
        deleted: z.boolean(),
        /** The recipient's scam warning, as on the message (FR-CHAT-05). */
        warning: z.boolean(),
        createdAt: IsoDateTime,
      })
      .strict()
      .nullable(),
    unreadCount: z.number().int().min(0),
    chatBlocker: ChatBlocker.nullable(),
    createdAt: IsoDateTime,
    lastMessageAt: IsoDateTime.nullable(),
  })
  .strict();
export type MatchSummary = z.infer<typeof MatchSummary>;

export const MatchesQuery = z
  .object({
    status: z.enum(['active', 'closed']).default('active'),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().max(200).optional(),
  })
  .strict();

export const MatchPage = z.object({
  data: z.array(MatchSummary),
  page: z.object({ nextCursor: z.string().nullable(), hasMore: z.boolean() }),
});
export type MatchPage = z.infer<typeof MatchPage>;

/** `GET /matches/{matchId}`: the chat header, with the Rishta report from match time. */
export const MatchDetail = MatchSummary.extend({ rishta: RishtaReport }).strict();
export type MatchDetail = z.infer<typeof MatchDetail>;

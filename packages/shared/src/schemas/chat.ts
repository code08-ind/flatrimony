/**
 * Matches and messages (docs/05 §8.9–8.10; FR-CHAT-01..05). `.strict()` objects make an accidental
 * extra field (a phone, the other member's answers) a test failure.
 */
import { z } from 'zod';
import { MatchStatus, MessageKind } from '../enums.js';
import { IsoDateTime, Uuid } from '../primitives.js';
import { QueuedPhotoStatus } from './me.js';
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

/**
 * `GET /matches/{matchId}/photo-uploads/{uploadId}`: a queued chat photo (`QueuedPhotoStatus`) and,
 * once it is done, the message it became (as the sender sees it), so the app needs no second read.
 */
export const ChatPhotoStatus = QueuedPhotoStatus.extend({ message: Message.nullable() }).strict();
export type ChatPhotoStatus = z.infer<typeof ChatPhotoStatus>;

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

/**
 * `POST /matches/{matchId}/messages`: text, or an image (FR-CHAT-02, P1) uploaded first to the key
 * from `POST /matches/{matchId}/messages/image-upload-url`. An image message's `metadata` is
 * `{ url, width, height }` (a 1-hour signed URL; null if Storage is out of reach).
 */
export const SendMessageRequest = z.discriminatedUnion('kind', [
  z
    .object({
      /** The app's id for the message: a retried send is one message. */
      clientId: Uuid,
      kind: z.literal('text'),
      body: z.string().min(1).max(2000),
    })
    .strict(),
  z
    .object({
      clientId: Uuid,
      kind: z.literal('image'),
      storageKey: z.string().min(1).max(200),
    })
    .strict(),
]);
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

/**
 * The house-rules quiz (FR-CHAT-09): five questions both members of a match answer in chat. The
 * answers are compared side by side once both have answered; a member sees the other's answers
 * only after giving their own, so nobody copies.
 */
export const HOUSE_RULES = {
  guests: ['never_overnight', 'with_notice', 'any_time'],
  cleaning: ['rota', 'own_mess', 'hired_help'],
  bills: ['equal', 'by_use'],
  quiet: ['after_10pm', 'after_midnight', 'no_fixed'],
  groceries: ['shared', 'separate', 'mix'],
} as const;
export type HouseRuleQuestion = keyof typeof HOUSE_RULES;
export const HOUSE_RULE_QUESTIONS = Object.keys(HOUSE_RULES) as HouseRuleQuestion[];

export const HouseRulesAnswers = z
  .object({
    guests: z.enum(HOUSE_RULES.guests),
    cleaning: z.enum(HOUSE_RULES.cleaning),
    bills: z.enum(HOUSE_RULES.bills),
    quiet: z.enum(HOUSE_RULES.quiet),
    groceries: z.enum(HOUSE_RULES.groceries),
  })
  .strict();
export type HouseRulesAnswers = z.infer<typeof HouseRulesAnswers>;

/** `GET|PUT /v1/matches/{matchId}/house-rules`. `theirs` stays null until `mine` is set. */
export const HouseRules = z
  .object({
    mine: HouseRulesAnswers.nullable(),
    theirsAnswered: z.boolean(),
    theirs: HouseRulesAnswers.nullable(),
  })
  .strict();
export type HouseRules = z.infer<typeof HouseRules>;

/**
 * A live video tour in a chat (FR-SAFE-06; docs/05 §8.10): offered when one of the two members is
 * relocating and the chat is open. `joinUrl` is the caller's own link to the provider's room.
 */
export const VideoTour = z
  .object({
    id: Uuid,
    startedBy: Uuid.nullable(),
    startedAt: IsoDateTime,
    expiresAt: IsoDateTime,
    joinUrl: z.url({ protocol: /^https?$/ }),
  })
  .strict();
export type VideoTour = z.infer<typeof VideoTour>;

/** `GET /matches/{id}/video-tour`: whether a tour may start here, and the one going on. */
export const VideoTourState = z
  .object({ allowed: z.boolean(), tour: VideoTour.nullable() })
  .strict();
export type VideoTourState = z.infer<typeof VideoTourState>;

/** How long a video tour lasts at most. */
export const VIDEO_TOUR_MAX_MINUTES = 30;

/**
 * Stays (v1.1; docs/05 §8.16; FR-PASS-02): when a match is "Rishta pakka" (moving_in), either member
 * starts a stay; the other confirms and it becomes active. A member leaves with a date; with fewer
 * than two left the stay ends and counts as a past stay on each Passport.
 */
import { z } from 'zod';
import { StayStatus } from '../enums.js';
import { IsoDate, IsoDateTime, LatLng, Uuid } from '../primitives.js';

/** How far a start or leaving date may be from today (IST), in days (docs/05 §8.16). */
export const STAY_LIMITS = { maxPastDays: 60, maxAheadDays: 60 } as const;

export const StayMember = z
  .object({
    userId: Uuid,
    displayName: z.string(),
    joinedOn: IsoDate,
    leftOn: IsoDate.nullable(),
    /** The later day they plan to move out: they keep the home until it is over. */
    leavingOn: IsoDate.nullable(),
    confirmed: z.boolean(),
    /**
     * Housemates agreeing to remove them: everyone else living there must. Null for the caller
     * themself (they are not told), and where fewer than two people could agree.
     */
    removal: z
      .object({
        votes: z.number().int().nonnegative(),
        needed: z.number().int().positive(),
        mine: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type StayMember = z.infer<typeof StayMember>;

/** A stay as one of its members sees it. */
export const Stay = z
  .object({
    id: Uuid,
    status: StayStatus,
    /** The match it started from (null once that match is gone). */
    matchId: Uuid.nullable(),
    listingId: Uuid.nullable(),
    startedOn: IsoDate,
    endedOn: IsoDate.nullable(),
    createdBy: Uuid.nullable(),
    createdAt: IsoDateTime,
    members: z.array(StayMember),
  })
  .strict();
export type Stay = z.infer<typeof Stay>;

/** `GET /stays/current`: the caller's stay they have not left (pending or active), if any. */
export const CurrentStay = z.object({ data: Stay.nullable() }).strict();
export type CurrentStay = z.infer<typeof CurrentStay>;

/** `POST /stays` (verified members of a moving_in match). */
export const StartStayRequest = z.object({ matchId: Uuid, startedOn: IsoDate }).strict();
export type StartStayRequest = z.infer<typeof StartStayRequest>;

/**
 * `POST /stays/{stayId}/members/me/leave`. Leaving a stay not yet confirmed calls it off. Today or
 * earlier is at once; a later day is a plan (`leavingOn`), which `DELETE` takes back.
 */
export const LeaveStayRequest = z.object({ leftOn: IsoDate }).strict();
export type LeaveStayRequest = z.infer<typeof LeaveStayRequest>;

/** Review rounds (FR-PASS-03, 04; docs/05 §8.16). */
export const REVIEW_LIMITS = {
  /** The first round opens this many days after a stay starts. */
  firstRoundDays: 30,
  /** Then one every this many months. */
  repeatMonths: 6,
  /** Inputs stay hidden until everyone submitted, or this many days pass. */
  revealDays: 14,
  referenceMinChars: 20,
  referenceMaxChars: 500,
} as const;

export const ReviewTrigger = z.enum(['day_30', 'move_out', 'six_months']);
export const ConfirmationVerdict = z.enum(['confirmed', 'disputed']);

export const HabitConfirmationInput = z
  .object({ toUserId: Uuid, tagId: z.string().min(1).max(40), verdict: ConfirmationVerdict })
  .strict();

/** The caller's open review round (`GET /review-rounds/current`). */
export const ReviewRound = z
  .object({
    id: Uuid,
    stayId: Uuid,
    trigger: ReviewTrigger,
    dueOn: IsoDate,
    /** Inputs are shown on this date at the latest. */
    revealAt: IsoDateTime,
    /** The caller has submitted their confirmations. */
    submitted: z.boolean(),
    /** Members of the round who have not submitted yet (the caller included). */
    waitingFor: z.number().int().nonnegative(),
    /** The other members the caller reviews. */
    members: z.array(z.object({ userId: Uuid, displayName: z.string() }).strict()),
    /** Habit tags, in the caller's language. */
    tags: z.array(z.object({ id: z.string(), label: z.string() }).strict()),
    /** What the caller entered so far (never anyone else's before the reveal). */
    mine: z
      .object({
        confirmations: z.array(HabitConfirmationInput),
        references: z.array(z.object({ toUserId: Uuid, body: z.string() }).strict()),
      })
      .strict(),
  })
  .strict();
export type ReviewRound = z.infer<typeof ReviewRound>;
export const CurrentReviewRound = z.object({ data: ReviewRound.nullable() }).strict();

/** `POST /review-rounds/{roundId}/habit-confirmations`: all of the caller's verdicts at once. */
export const SubmitConfirmationsRequest = z
  .object({ confirmations: z.array(HabitConfirmationInput).max(200) })
  .strict();

/** `POST /review-rounds/{roundId}/references`. */
export const ReferenceRequest = z
  .object({
    toUserId: Uuid,
    body: z
      .string()
      .trim()
      .min(REVIEW_LIMITS.referenceMinChars)
      .max(REVIEW_LIMITS.referenceMaxChars),
  })
  .strict();

/** A reference shown on a Passport, to members the person has matched with (FR-PASS-05). */
export const PassportReference = z
  .object({ id: Uuid, body: z.string(), writtenOn: IsoDate })
  .strict();
export type PassportReference = z.infer<typeof PassportReference>;

/** A Passport item about the caller (`GET /me/passport`), revealed and not removed (FR-PASS-06). */
export const MyPassportItem = z
  .object({
    id: Uuid,
    kind: z.enum(['confirmation', 'reference']),
    /** A confirmation: the habit, in the caller's language. */
    label: z.string().nullable(),
    /** A reference: its text. */
    body: z.string().nullable(),
    writtenOn: IsoDate,
    /** The caller has an open flag on it. */
    flagged: z.boolean(),
  })
  .strict();
export type MyPassportItem = z.infer<typeof MyPassportItem>;
export const MyPassport = z.object({ items: z.array(MyPassportItem) }).strict();

/** `POST /passport/items/{itemId}/flag` (the person it is about). */
export const FlagPassportItemRequest = z
  .object({
    /** Unfair or untrue, or abusive (abusive goes first in the queue). */
    reason: z.enum(['unfair', 'abusive']),
    details: z
      .string()
      .trim()
      .max(1000)
      .optional()
      .transform((s) => (s ? s : undefined)),
  })
  .strict();
export type FlagPassportItemInput = z.input<typeof FlagPassportItemRequest>;

/** Move-in log (v1.1; FR-MOVE-01, 02; docs/05 §8.17). */
export const MOVE_IN_LIMITS = {
  maxItems: 60,
  roomMaxChars: 40,
  noteMaxChars: 300,
  /** A photo is from the last 30 days (when it was taken, as the app recorded it). */
  takenWithinDays: 30,
} as const;

export const MoveInLogItem = z
  .object({
    id: Uuid,
    roomLabel: z.string(),
    note: z.string().nullable(),
    /** A 1-hour signed link to the photo (null if the link could not be made). */
    url: z.string().nullable(),
    /** SHA-256 of the stored photo, hex. */
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    takenAt: IsoDateTime,
    location: LatLng.nullable(),
    addedBy: Uuid.nullable(),
    createdAt: IsoDateTime,
  })
  .strict();
export type MoveInLogItem = z.infer<typeof MoveInLogItem>;

export const MoveInLog = z
  .object({
    id: Uuid,
    stayId: Uuid,
    /** Locked once every member living there signed: read-only from then on. */
    lockedAt: IsoDateTime.nullable(),
    /** SHA-256 over the items when locked, hex (tamper evidence). */
    contentHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    items: z.array(MoveInLogItem),
    signatures: z.array(
      z.object({ userId: Uuid, displayName: z.string(), signedAt: IsoDateTime }).strict(),
    ),
    /** Members living there who have not signed yet. */
    waitingFor: z.array(z.object({ userId: Uuid, displayName: z.string() }).strict()),
  })
  .strict();
export type MoveInLog = z.infer<typeof MoveInLog>;
export const CurrentMoveInLog = z.object({ data: MoveInLog.nullable() }).strict();

/** `POST /move-in-logs/{logId}/items`: confirm an uploaded photo. */
export const AddMoveInItemRequest = z
  .object({
    storageKey: z.string().min(1).max(200),
    roomLabel: z.string().trim().min(1).max(MOVE_IN_LIMITS.roomMaxChars),
    note: z
      .string()
      .trim()
      .max(MOVE_IN_LIMITS.noteMaxChars)
      .optional()
      .transform((s) => (s ? s : undefined)),
    takenAt: IsoDateTime,
    location: LatLng.optional(),
  })
  .strict();
export type AddMoveInItemInput = z.input<typeof AddMoveInItemRequest>;

/** Deposit shares (v1.1; FR-MOVE-03; docs/05 §8.17). Whole rupees. */
export const DEPOSIT_LIMITS = { maxAmountInr: 5_000_000, paidToMaxChars: 80 } as const;

export const DepositShare = z
  .object({
    userId: Uuid,
    displayName: z.string(),
    amountInr: z.number().int(),
    paidTo: z.string(),
    /** That member said it is right. */
    acknowledged: z.boolean(),
    recordedBy: Uuid.nullable(),
    recordedAt: IsoDateTime,
  })
  .strict();
export type DepositShare = z.infer<typeof DepositShare>;
export const DepositShares = z
  .object({ data: z.array(DepositShare), allAcknowledged: z.boolean() })
  .strict();
export type DepositShares = z.infer<typeof DepositShares>;

/** `PUT /stays/{stayId}/deposit-shares`: every share at once (replaces the earlier record). */
export const PutDepositSharesRequest = z
  .object({
    shares: z
      .array(
        z
          .object({
            userId: Uuid,
            amountInr: z.number().int().min(0).max(DEPOSIT_LIMITS.maxAmountInr),
            paidTo: z.string().trim().min(1).max(DEPOSIT_LIMITS.paidToMaxChars),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
export type PutDepositSharesInput = z.input<typeof PutDepositSharesRequest>;

/** Replacement finder (v1.1; FR-REPL-01..03; docs/05 §8.18). */
export const ReplacementCandidate = z
  .object({
    userId: Uuid,
    displayName: z.string(),
    likedAt: IsoDateTime,
    /** Every remaining member's verdict so far. */
    approvals: z.array(
      z.object({ approverId: Uuid, verdict: z.enum(['approved', 'rejected']) }).strict(),
    ),
    /**
     * rejected: someone said no; approved: everyone staying said yes and the candidate is asked;
     * declined: the candidate said no; otherwise pending.
     */
    status: z.enum(['pending', 'approved', 'rejected', 'declined']),
    /** Verified with DigiLocker: needed before they can say yes. */
    verified: z.boolean(),
  })
  .strict();
export type ReplacementCandidate = z.infer<typeof ReplacementCandidate>;

export const ReplacementRequest = z
  .object({
    id: Uuid,
    stayId: Uuid,
    status: z.enum(['open', 'filled', 'cancelled']),
    moveOutOn: IsoDate,
    leavingUserId: Uuid.nullable(),
    leavingName: z.string().nullable(),
    /** The listing candidates like: a draft copied from the stay's, to finish and publish. */
    listingId: Uuid.nullable(),
    listingStatus: z.string().nullable(),
    acceptedCandidateId: Uuid.nullable(),
    acceptedName: z.string().nullable(),
    /** The members staying, who approve candidates. */
    remaining: z.array(z.object({ userId: Uuid, displayName: z.string() }).strict()),
    candidates: z.array(ReplacementCandidate),
  })
  .strict();
export type ReplacementRequest = z.infer<typeof ReplacementRequest>;
export const CurrentReplacement = z.object({ data: ReplacementRequest.nullable() }).strict();

/** A home whose members all chose the caller (`GET /me/replacement-offers`): theirs to accept. */
export const ReplacementOffer = z
  .object({
    requestId: Uuid,
    moveInOn: IsoDate,
    listingId: Uuid,
    listingTitle: z.string(),
    area: z.string(),
    /** Who they would live with. */
    flatmates: z.array(z.string()),
  })
  .strict();
export type ReplacementOffer = z.infer<typeof ReplacementOffer>;
export const ReplacementOffers = z.object({ data: z.array(ReplacementOffer) }).strict();
/** `POST /replacements/{requestId}/answer`: the chosen candidate's own yes (verified) or no. */
export const ReplacementAnswerRequest = z.object({ accept: z.boolean() }).strict();

export const StartReplacementRequest = z.object({ moveOutOn: IsoDate }).strict();
export const LinkReplacementListingRequest = z.object({ listingId: Uuid }).strict();
export const ReplacementApprovalRequest = z
  .object({ candidateId: Uuid, verdict: z.enum(['approved', 'rejected']) })
  .strict();

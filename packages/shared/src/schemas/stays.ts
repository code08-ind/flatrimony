/**
 * Stays (v1.1; docs/05 §8.16; FR-PASS-02): when a match is "Rishta pakka" (moving_in), either member
 * starts a stay; the other confirms and it becomes active. A member leaves with a date; with fewer
 * than two left the stay ends and counts as a past stay on each Passport.
 */
import { z } from 'zod';
import { StayStatus } from '../enums.js';
import { IsoDate, IsoDateTime, Uuid } from '../primitives.js';

/** How far a start or leaving date may be from today (IST), in days (docs/05 §8.16). */
export const STAY_LIMITS = { maxPastDays: 60, maxAheadDays: 60 } as const;

export const StayMember = z
  .object({
    userId: Uuid,
    displayName: z.string(),
    joinedOn: IsoDate,
    leftOn: IsoDate.nullable(),
    confirmed: z.boolean(),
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

/** `POST /stays/{stayId}/members/me/leave`. Leaving a stay not yet confirmed calls it off. */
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

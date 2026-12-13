/**
 * Pehli Mulaqat — meet-ups and "Still interested?" (docs/05 §8.9, §8.11; FR-MEET-01..03).
 */
import { z } from 'zod';
import { MeetupStatus } from '../enums.js';
import { IsoDateTime, LatLng, Uuid } from '../primitives.js';

/** A meet-up as either member of its match sees it. */
export const Meetup = z
  .object({
    id: Uuid,
    matchId: Uuid,
    proposedBy: Uuid,
    startsAt: IsoDateTime,
    /** The public place (a flat visit has none: the flat's address is shared separately). */
    placeName: z.string(),
    placeLocation: LatLng.nullable(),
    isFlatVisit: z.boolean(),
    status: MeetupStatus,
    respondedBy: Uuid.nullable(),
    respondedAt: IsoDateTime.nullable(),
    /** Members who checked in at the meeting (FR-SAFE-05). */
    checkedInBy: z.array(Uuid),
    createdAt: IsoDateTime,
  })
  .strict();
export type Meetup = z.infer<typeof Meetup>;

export const MeetupList = z.object({ data: z.array(Meetup) }).strict();
export type MeetupList = z.infer<typeof MeetupList>;

/** `POST /matches/{matchId}/meetups` (FR-MEET-01). */
export const ProposeMeetupRequest = z
  .object({
    /** At least an hour ahead and within 30 days (`422 meetup.invalid_time`). */
    startsAt: IsoDateTime,
    /** A public place; for a flat visit, what the planner calls it ("The flat"). */
    placeName: z.string().trim().min(1).max(120),
    placeLocation: LatLng.optional(),
    /** Room matches only; never with a point (the address share shows the flat, FR-LST-06). */
    isFlatVisit: z.boolean().default(false),
  })
  .strict();
export type ProposeMeetupRequest = z.infer<typeof ProposeMeetupRequest>;

export const RespondMeetupRequest = z.object({ response: z.enum(['accept', 'decline']) }).strict();

/** `POST /matches/{matchId}/decision` (FR-MEET-03): private, never shown to the other member. */
export const DecisionRequest = z.object({ stillInterested: z.boolean() }).strict();

/** `GET /matches/{matchId}/decision`: whether the question is open and the caller answered. */
export const DecisionState = z
  .object({
    /** A meet-up happened (completed, or accepted and its time passed) in an open match. */
    open: z.boolean(),
    /** The caller's own answer, once given (never the other member's). */
    mine: z.boolean().nullable(),
  })
  .strict();
export type DecisionState = z.infer<typeof DecisionState>;

/** Meet-up limits (docs/05 §8.11). */
export const MEETUP_LIMITS = {
  minLeadMinutes: 60,
  maxAheadDays: 30,
  /** Check-in at the meeting (FR-SAFE-05): from this long before the start… */
  checkInBeforeMinutes: 30,
  /** …until this long after it. */
  checkInAfterMinutes: 180,
} as const;

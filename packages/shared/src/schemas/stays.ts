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

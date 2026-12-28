/**
 * Safety: trusted contacts, live location sharing during a visit, SOS and the share page for
 * trusted contacts (docs/05 §8.12; FR-SAFE-01..03).
 */
import { z } from 'zod';
import { EmailAddress } from '../email.js';
import { IsoDateTime, Uuid } from '../primitives.js';

/** Safety limits (FR-SAFE-01, 02; docs/04 §6.7). */
export const SAFETY_LIMITS = {
  maxContacts: 3,
  /** A session ends by itself after this many minutes at most. */
  maxSessionMinutes: 180,
  /** Location points per upload. */
  maxPointsPerBatch: 20,
  /** The only emergency number Flatrimony shows (founder rule). */
  emergencyNumber: '112',
} as const;

const ContactName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  // One line of visible text: no line breaks, invisible or direction-control characters.
  .refine((s) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s), 'One line of plain text');

/** A trusted contact as its member sees it: the address only as a hint (`a…@gmail.com`). */
export const TrustedContact = z
  .object({ id: Uuid, name: z.string(), emailHint: z.string(), createdAt: IsoDateTime })
  .strict();
export type TrustedContact = z.infer<typeof TrustedContact>;

export const TrustedContactList = z.object({ data: z.array(TrustedContact) }).strict();
export type TrustedContactList = z.infer<typeof TrustedContactList>;

/** `POST /me/trusted-contacts` (at most 3). */
export const AddTrustedContactRequest = z
  .object({ name: ContactName, email: EmailAddress })
  .strict();
export type AddTrustedContactRequest = z.infer<typeof AddTrustedContactRequest>;

/** The email to one trusted contact: sent, still being tried, or not delivered. */
export const SafetyAlert = z
  .object({ name: z.string(), status: z.enum(['pending', 'sent', 'failed']) })
  .strict();
export type SafetyAlert = z.infer<typeof SafetyAlert>;

/** A safety session as its member sees it. */
export const SafetySession = z
  .object({
    id: Uuid,
    type: z.enum(['visit', 'sos']),
    meetupId: Uuid.nullable(),
    startedAt: IsoDateTime,
    expiresAt: IsoDateTime,
    endedAt: IsoDateTime.nullable(),
    /** The page trusted contacts open (no app needed). Only in the answer that starts it. */
    shareUrl: z.string().optional(),
    alerts: z.array(SafetyAlert),
  })
  .strict();
export type SafetySession = z.infer<typeof SafetySession>;

/** `GET /safety/sessions/current`: the member's live session, if any. */
export const CurrentSafetySession = z.object({ session: SafetySession.nullable() }).strict();
export type CurrentSafetySession = z.infer<typeof CurrentSafetySession>;

/** `POST /safety/sessions` (FR-SAFE-02). */
export const StartSafetySessionRequest = z
  .object({
    type: z.literal('visit'),
    meetupId: Uuid.optional(),
    durationMin: z.number().int().min(15).max(SAFETY_LIMITS.maxSessionMinutes).default(180),
  })
  .strict();
export type StartSafetySessionRequest = z.infer<typeof StartSafetySessionRequest>;

/** One location fix from the phone. */
export const SafetyPoint = z
  .object({
    recordedAt: IsoDateTime,
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracyM: z.number().min(0).max(100_000).optional(),
  })
  .strict();
export type SafetyPoint = z.infer<typeof SafetyPoint>;

/** `POST /safety/sessions/{sessionId}/locations` (at most 20 a call). */
export const SafetyPointsRequest = z
  .object({ points: z.array(SafetyPoint).min(1).max(SAFETY_LIMITS.maxPointsPerBatch) })
  .strict();
export type SafetyPointsRequest = z.infer<typeof SafetyPointsRequest>;

/**
 * `POST /safety/sos` (FR-SAFE-03): never refused for its extras. A location or meet-up that does
 * not validate is dropped, unknown fields are ignored, and a missing body is an SOS all the same.
 */
export const SosRequest = z
  .object({
    location: z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        accuracyM: z.number().min(0).max(100_000).optional().catch(undefined),
      })
      .optional()
      .catch(undefined),
    meetupId: Uuid.optional().catch(undefined),
  })
  .catch({});
export type SosRequest = z.infer<typeof SosRequest>;

export const SosResponse = z
  .object({
    emergencyNumber: z.literal(SAFETY_LIMITS.emergencyNumber),
    session: SafetySession,
  })
  .strict();
export type SosResponse = z.infer<typeof SosResponse>;

/** `GET /public/safety/{token}`: what a trusted contact's page shows (410 once over). */
export const PublicSafetyView = z
  .object({
    firstName: z.string(),
    type: z.enum(['visit', 'sos']),
    startedAt: IsoDateTime,
    expiresAt: IsoDateTime,
    lastLocation: z
      .object({
        lat: z.number(),
        lng: z.number(),
        accuracyM: z.number().nullable(),
        recordedAt: IsoDateTime,
      })
      .strict()
      .nullable(),
    meetup: z.object({ placeName: z.string(), startsAt: IsoDateTime }).strict().nullable(),
    emergencyNumber: z.literal(SAFETY_LIMITS.emergencyNumber),
  })
  .strict();
export type PublicSafetyView = z.infer<typeof PublicSafetyView>;

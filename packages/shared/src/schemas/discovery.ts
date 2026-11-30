/**
 * Discovery (docs/05 §7, §8.7; FR-DISC-01, 04, 05, 11, 12): what a member sees of other members and
 * their rooms. `.strict()` objects make an accidental extra field (an exact pin, a phone, an
 * address) a test failure.
 */
import { z } from 'zod';
import { Furnishing, RoomType } from '../enums.js';
import { IsoDate, IsoDateTime, LatLng, Uuid } from '../primitives.js';
import { ListingRules } from './listing.js';
import { PublicProfile } from './profile.js';
import { RishtaReport } from './rishta.js';

export const DiscoveryMode = z.enum(['rooms', 'people']);
export type DiscoveryMode = z.infer<typeof DiscoveryMode>;

/** A live room as seekers see it: never the exact pin or the address (FR-LST-06). */
export const ListingSummary = z
  .object({
    id: Uuid,
    title: z.string(),
    area: z.object({ id: z.number().int(), slug: z.string(), name: z.string() }),
    /** The ~500 m grid point (docs/04 §8.2), never the exact pin. */
    approxLocation: LatLng,
    bhk: z.number().int(),
    roomType: RoomType,
    furnishing: Furnishing,
    availableFrom: IsoDate,
    minLeaseMonths: z.number().int(),
    totalFlatmates: z.number().int(),
    currentFlatmates: z.number().int(),
    rentPerPersonInr: z.number().int(),
    depositPerPersonInr: z.number().int(),
    /** Rent plus each person's share of the recurring costs (FR-LST-03). */
    trueMonthlyPerPersonInr: z.number().int(),
    rules: ListingRules,
    coverPhotoUrl: z.url().nullable(),
    hasWalkthroughVideo: z.boolean(),
    lastConfirmedAt: IsoDateTime.nullable(),
  })
  .strict();
export type ListingSummary = z.infer<typeof ListingSummary>;

export const DeckCard = z
  .object({
    kind: z.enum(['person', 'room']),
    person: PublicProfile,
    listing: ListingSummary.optional(),
    rishta: RishtaReport,
    /** Up to 3 labels for the card (FR-DISC-04). */
    sharedHabits: z.array(z.string()).max(3),
    /** FR-DISC-12: a gendered room shown to an unverified viewer; liking it needs verification. */
    locked: z.boolean().optional(),
  })
  .strict();
export type DeckCard = z.infer<typeof DeckCard>;

export const DeckPage = z.object({
  data: z.array(DeckCard),
  page: z.object({ nextCursor: z.string().nullable(), hasMore: z.boolean() }),
});
export type DeckPage = z.infer<typeof DeckPage>;

/** `GET /discover/deck` and `/discover/list` query. The list's filters only narrow (FR-DISC-01). */
export const DeckQuery = z
  .object({
    mode: DiscoveryMode,
    limit: z.coerce.number().int().min(1).max(50).default(20),
    cursor: z.string().max(200).optional(),
  })
  .strict();
export const ListQuery = DeckQuery.extend({
  areaId: z.coerce.number().int().positive().optional(),
  maxRentInr: z.coerce.number().int().positive().max(200_000).optional(),
}).strict();

/** `GET /discover/map`: approximate pins (the ~500 m grid point), at most 200. */
export const MapQuery = z
  .object({
    mode: z.literal('rooms'),
    bbox: z
      .string()
      .regex(/^-?\d+(\.\d+)?(,-?\d+(\.\d+)?){3}$/)
      .transform((s) => s.split(',').map(Number) as [number, number, number, number]),
  })
  .strict();
export const MapPins = z.object({
  pins: z.array(
    z
      .object({
        listingId: Uuid,
        approxLocation: LatLng,
        rentPerPersonInr: z.number().int(),
        score: z.number().int().min(0).max(100),
      })
      .strict(),
  ),
});
export type MapPins = z.infer<typeof MapPins>;

/** `GET /profiles/{userId}`: a member as the caller may see them, with the Rishta report. */
export const ProfileDetail = z.object({ profile: PublicProfile, rishta: RishtaReport });
export type ProfileDetail = z.infer<typeof ProfileDetail>;

/**
 * FR-DISC-11: why the deck is empty and a one-tap fix. `estimatedMore` is how many more candidates
 * the change would bring: counted by the real candidate query, never guessed, and an upper bound
 * (deal-breakers can still remove some; counts stop at 300). Shown as "up to N".
 */
export const EmptyHint = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('widen_budget'),
    toMaxInr: z.number().int(),
    estimatedMore: z.number().int(),
  }),
  z.object({ code: z.literal('widen_move_in'), toDate: IsoDate, estimatedMore: z.number().int() }),
  z.object({ code: z.literal('add_areas'), estimatedMore: z.number().int() }),
  z.object({ code: z.literal('verify_identity') }),
  z.object({ code: z.literal('complete_profile') }),
  z.object({ code: z.literal('check_back_later') }),
]);
export type EmptyHint = z.infer<typeof EmptyHint>;
export const EmptyHints = z.object({ hints: z.array(EmptyHint) });
export type EmptyHints = z.infer<typeof EmptyHints>;

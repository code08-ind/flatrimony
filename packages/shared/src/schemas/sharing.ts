/**
 * Sharing a number and an address in a chat (docs/05 §8.6, §8.9; FR-CHAT-03, FR-LST-06).
 * `.strict()`: nothing but what both members agreed to show.
 */
import { z } from 'zod';
import { LatLng } from '../primitives.js';

/** `GET /matches/{matchId}/sharing`, and the answer to both share calls. */
export const SharingState = z
  .object({
    contact: z
      .object({
        /** The caller tapped "Share my number". */
        mine: z.boolean(),
        /** The other member did. */
        theirs: z.boolean(),
        /** Both numbers, only once both have shared (FR-CHAT-03), as +91 numbers. */
        numbers: z.object({ mine: z.string(), theirs: z.string() }).strict().nullable(),
      })
      .strict(),
    address: z
      .object({
        /** The caller owns this room match's room and may share its address. */
        canShare: z.boolean(),
        shared: z.boolean(),
        /** The exact address and pin, once the owner shared them (FR-LST-06). */
        place: z.object({ address: z.string().nullable(), location: LatLng }).strict().nullable(),
      })
      .strict(),
  })
  .strict();
export type SharingState = z.infer<typeof SharingState>;

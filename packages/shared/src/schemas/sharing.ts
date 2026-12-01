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
        /** The caller's side in a room match (null for a person match, or once the room is gone). */
        role: z.enum(['owner', 'seeker']).nullable(),
        /** The caller owns this room match's room and has not shared its address yet. */
        canShare: z.boolean(),
        /** The caller is this room match's seeker and has not asked for the address yet. */
        canRequest: z.boolean(),
        /** The seeker asked. */
        requested: z.boolean(),
        /** The owner shared. */
        shared: z.boolean(),
        /** The exact address and pin, once both agreed: asked and shared (FR-LST-06). */
        place: z.object({ address: z.string().nullable(), location: LatLng }).strict().nullable(),
      })
      .strict(),
  })
  .strict();
export type SharingState = z.infer<typeof SharingState>;

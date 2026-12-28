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
        /** False while accounts have no phone number: the apps then hide "Share my number". */
        enabled: z.boolean(),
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
    /**
     * The room its owner showed in this person match (T5.4 follow-up), as a card: what Discover
     * shows of a room, never its address (that follows `address`). Null in a room match (its room
     * is the match's own) and until a room is shown.
     */
    room: z
      .object({
        listingId: z.uuid(),
        /** The caller showed it (it is their room). */
        mine: z.boolean(),
        title: z.string(),
        areaName: z.string().nullable(),
        bhk: z.number().int(),
        rentPerPersonInr: z.number().int(),
        availableFrom: z.string(),
        /** A 1-hour link to the cover photo, when there is one. */
        coverUrl: z.url().nullable(),
        /** Still live; a paused, expired or removed room shows as no longer available. */
        live: z.boolean(),
      })
      .strict()
      .nullable(),
    /**
     * The caller's live rooms they could show in this person match: none in a room match, once a
     * room is shown, or for a room whose gender rule the other member does not meet.
     */
    roomOptions: z.array(z.object({ listingId: z.uuid(), title: z.string() }).strict()),
  })
  .strict();

/** `POST /matches/{matchId}/room-share`: show one of the caller's live rooms in a person match. */
export const ShareRoomRequest = z.object({ listingId: z.uuid() }).strict();
export type ShareRoomRequest = z.infer<typeof ShareRoomRequest>;
export type SharingState = z.infer<typeof SharingState>;

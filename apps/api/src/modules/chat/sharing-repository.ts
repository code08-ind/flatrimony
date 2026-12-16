/**
 * Sharing a number and a flat's address in a chat, in Postgres (T5.4; FR-CHAT-03, FR-LST-06;
 * docs/05 §8.6, §8.9).
 *
 *   * Numbers: each member taps "Share my number" (public.contact_shares); both numbers are read
 *     from auth.users only once both have tapped.
 *   * Address: in a room match, the seeker asks for it (public.address_requests) and the room's
 *     owner shares it (public.address_shares), in either order; the exact address and pin are
 *     decrypted for the two members only once both have (FR-LST-06: both sides agree).
 *   * A room in a person match (T5.4 follow-up; public.match_rooms): an owner shows one of their
 *     live rooms (for the other member's gender), once; its address then follows the same rule.
 *
 * Each share is one transaction: the match row is locked, the gates are checked again (open,
 * no block, both verified, not suspended), the share is recorded once, a note is added to the
 * chat, the other member is notified, and the audit log records it (ids only).
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';
import type { FieldCipher } from '@flatrimony/field-crypto';

export interface SharingRow {
  contact: { mine: boolean; theirs: boolean; numbers: { mine: string; theirs: string } | null };
  address: {
    role: 'owner' | 'seeker' | null;
    /** The caller owns the room and has not shared it yet. */
    canShare: boolean;
    /** The caller is the room match's seeker and has not asked yet. */
    canRequest: boolean;
    requested: boolean;
    shared: boolean;
    place: { address: string | null; location: { lat: number; lng: number } } | null;
  };
  /** The room shown in a person match; `coverKey` is signed by the route. */
  room: {
    listingId: string;
    mine: boolean;
    title: string;
    areaName: string | null;
    bhk: number;
    rentPerPersonInr: number;
    availableFrom: string;
    coverKey: string | null;
    live: boolean;
  } | null;
  roomOptions: { listingId: string; title: string }[];
}

export type ShareOutcome =
  | { status: 'ok'; created: boolean }
  | { status: 'not_found' }
  | { status: 'closed' }
  | { status: 'suspended' }
  | { status: 'verification_required' }
  | { status: 'verification_other' }
  /** Not this member's room to share, or not a room match. */
  | { status: 'not_owner' }
  /** The owner asked for their own room's address, or not a room match. */
  | { status: 'not_seeker' }
  /** The room has no address yet (or was deleted). */
  | { status: 'no_address' }
  /** A room match (its room is its own), or a person match that already shows a room. */
  | { status: 'room_taken' }
  /** Not the caller's own live room. */
  | { status: 'room_unavailable' }
  /** The room's gender rule does not include the other member (women-only, men-only). */
  | { status: 'room_not_allowed' };

export interface SharingRepository {
  /** What the caller may see; null when they are not a member (or a block stands either way). */
  state(matchId: string, callerId: string, locale?: 'en' | 'hi'): Promise<SharingRow | null>;
  shareNumber(matchId: string, callerId: string): Promise<ShareOutcome>;
  shareAddress(matchId: string, callerId: string): Promise<ShareOutcome>;
  requestAddress(matchId: string, callerId: string): Promise<ShareOutcome>;
  /** Shows one of the caller's live rooms in a person match. */
  shareRoom(matchId: string, callerId: string, listingId: string): Promise<ShareOutcome>;
}

/** "919876543210" (auth.users) → "+91 98765 43210". */
export function displayPhone(stored: string | null): string {
  const digits = (stored ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91'))
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return digits ? `+${digits}` : '';
}

export function pgSharingRepository(
  db: Database,
  deps: { cipher: FieldCipher },
): SharingRepository {
  /** The match as the caller's, with both members' states, locked when `lock` (writes). */
  async function load(tx: Database, matchId: string, callerId: string, lock: boolean) {
    const { rows } = await sql<{
      id: string;
      kind: 'person' | 'room';
      status: string;
      listing_id: string | null;
      other_id: string;
      blocked: boolean;
      caller_verified: boolean;
      caller_suspended: boolean;
      other_verified: boolean;
      other_usable: boolean;
      other_gender: 'female' | 'male' | null;
      shown_listing_id: string | null;
    }>`
      select m.id, m.kind, m.status, m.listing_id,
             o.verified_gender as other_gender,
             (select mr.listing_id from public.match_rooms mr where mr.match_id = m.id) as shown_listing_id,
             case when m.user_a = ${callerId} then m.user_b else m.user_a end as other_id,
             exists (select 1 from public.blocks b
                      where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
                         or (b.blocker_id = m.user_b and b.blocked_id = m.user_a)) as blocked,
             me.is_identity_verified as caller_verified,
             coalesce(me.suspended_until > now(), false) as caller_suspended,
             o.is_identity_verified as other_verified,
             (o.deleted_at is null and coalesce(o.suspended_until <= now(), true)) as other_usable
        from public.matches m
        join public.profiles me on me.id = ${callerId} and me.deleted_at is null
        join public.profiles o
          on o.id = case when m.user_a = ${callerId} then m.user_b else m.user_a end
       where m.id = ${matchId} and ${callerId} in (m.user_a, m.user_b)
       ${lock ? sql`for update of m` : sql``}`.execute(tx);
    return rows[0] ?? null;
  }

  type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;
  const gate = (m: Loaded | null): ShareOutcome | null => {
    if (!m || m.blocked) return { status: 'not_found' };
    if (m.status === 'closed') return { status: 'closed' };
    if (m.caller_suspended) return { status: 'suspended' };
    if (!m.caller_verified) return { status: 'verification_required' };
    if (!m.other_verified) return { status: 'verification_other' };
    return null;
  };

  /** A note in the chat (a contact-share message by the sharer: ids and the event, no text). */
  async function note(tx: Database, matchId: string, senderId: string, event: string) {
    await tx
      .insertInto('messages')
      .values({
        match_id: matchId,
        sender_id: senderId,
        kind: 'contact_share',
        body: null,
        metadata: JSON.stringify({ event }),
        client_id: randomUUID(),
      })
      .execute();
  }

  async function notify(tx: Database, userId: string, matchId: string, type: string) {
    await tx
      .insertInto('notifications')
      .values({
        user_id: userId,
        type,
        title_key: `notifications.${type}`,
        params: JSON.stringify({ matchId }),
        deep_link: `flatrimony://matches/${matchId}`,
      })
      .execute();
  }

  async function audit(tx: Database, actorId: string, action: string, matchId: string) {
    await tx
      .insertInto('private.audit_log')
      .values({
        actor_id: actorId,
        actor_role: 'user',
        action,
        target_type: 'match',
        target_id: matchId,
        metadata: JSON.stringify({}),
      })
      .execute();
  }

  return {
    async state(matchId, callerId, locale = 'en') {
      const m = await load(db, matchId, callerId, false);
      if (!m || m.blocked) return null;
      const shares = await db
        .selectFrom('contact_shares')
        .select('user_id')
        .where('match_id', '=', matchId)
        .execute();
      // What was shared shows only while the chat could carry on: open, both still verified, neither
      // suspended, the other member's account still there (the same gates as writing).
      const usable =
        m.status !== 'closed' &&
        m.caller_verified &&
        m.other_verified &&
        !m.caller_suspended &&
        m.other_usable;
      const mine = shares.some((s) => s.user_id === callerId);
      const theirs = shares.some((s) => s.user_id === m.other_id);
      // Numbers only for an open chat both members shared in (FR-CHAT-03).
      let numbers: SharingRow['contact']['numbers'] = null;
      if (mine && theirs && usable) {
        const { rows } = await sql<{ id: string; phone: string | null }>`
          select id, phone from auth.users where id in (${callerId}, ${m.other_id})`.execute(db);
        const phoneOf = (id: string) => displayPhone(rows.find((r) => r.id === id)?.phone ?? null);
        numbers = { mine: phoneOf(callerId), theirs: phoneOf(m.other_id) };
      }

      let address: SharingRow['address'] = {
        role: null,
        canShare: false,
        canRequest: false,
        requested: false,
        shared: false,
        place: null,
      };
      // The room whose address this chat is about: a room match's own, or the one shown in it.
      const roomListingId = m.kind === 'room' ? m.listing_id : m.shown_listing_id;
      if (roomListingId) {
        const { rows } = await sql<{
          owner_id: string;
          address_enc: Buffer | null;
          lat: number;
          lng: number;
          shared: boolean;
          requested: boolean;
        }>`
          select l.owner_id, l.address_enc,
                 extensions.st_y(l.location_exact::extensions.geometry) as lat,
                 extensions.st_x(l.location_exact::extensions.geometry) as lng,
                 exists (select 1 from public.address_shares a
                          where a.match_id = ${matchId} and a.listing_id = l.id) as shared,
                 exists (select 1 from public.address_requests q
                          where q.match_id = ${matchId} and q.listing_id = l.id) as requested
            from public.listings l
           where l.id = ${roomListingId} and l.deleted_at is null`.execute(db);
        const l = rows[0];
        if (l) {
          const open = usable;
          const owner = l.owner_id === callerId;
          const agreed = l.shared && l.requested && open;
          address = {
            role: owner ? 'owner' : 'seeker',
            canShare: open && owner && !l.shared && l.address_enc !== null,
            canRequest: open && !owner && !l.requested,
            requested: l.requested,
            shared: l.shared,
            // FR-LST-06: the exact place only once both agreed (asked and shared), while open.
            place: agreed
              ? {
                  address: l.address_enc ? deps.cipher.decrypt(l.address_enc, roomListingId) : null,
                  location: { lat: Number(l.lat), lng: Number(l.lng) },
                }
              : null,
          };
        }
      }
      // The room card, and the rooms the caller could still show (person matches only).
      let room: SharingRow['room'] = null;
      let roomOptions: SharingRow['roomOptions'] = [];
      if (m.kind === 'person' && m.shown_listing_id) {
        const { rows } = await sql<{
          owner_id: string;
          title: string;
          area_name: string | null;
          bhk: number;
          rent_per_person_inr: number;
          available_from: string;
          live: boolean;
          cover_key: string | null;
        }>`
          select l.owner_id, l.title,
                 case when ${locale} = 'hi' then a.name_hi else a.name_en end as area_name,
                 l.bhk, l.rent_per_person_inr, l.available_from::text as available_from,
                 (l.status = 'active' and l.deleted_at is null) as live,
                 (select lm.storage_key from public.listing_media lm
                   where lm.listing_id = l.id and lm.kind = 'photo'
                     and lm.moderation_status <> 'rejected'
                   order by lm.position limit 1) as cover_key
            from public.listings l
            left join ref.areas a on a.id = l.area_id
           where l.id = ${m.shown_listing_id}`.execute(db);
        const r = rows[0];
        if (r && usable)
          room = {
            listingId: m.shown_listing_id,
            mine: r.owner_id === callerId,
            title: r.title,
            areaName: r.area_name,
            bhk: r.bhk,
            rentPerPersonInr: r.rent_per_person_inr,
            availableFrom: r.available_from,
            coverKey: r.live ? r.cover_key : null,
            live: r.live,
          };
      } else if (m.kind === 'person' && usable) {
        const { rows } = await sql<{ id: string; title: string }>`
          select l.id, l.title
            from public.listings l
            left join public.listing_rules r on r.listing_id = l.id
           where l.owner_id = ${callerId} and l.status = 'active' and l.deleted_at is null
             and (r.gender_rule is null or r.gender_rule = 'any'
                  or (r.gender_rule = 'female_only' and ${m.other_gender} = 'female')
                  or (r.gender_rule = 'male_only' and ${m.other_gender} = 'male'))
           order by l.created_at
           limit 20`.execute(db);
        roomOptions = rows.map((r) => ({ listingId: r.id, title: r.title }));
      }
      return { contact: { mine, theirs, numbers }, address, room, roomOptions };
    },

    async shareNumber(matchId, callerId) {
      return db.transaction().execute(async (tx) => {
        const m = await load(tx, matchId, callerId, true);
        const stop = gate(m);
        if (stop) return stop;
        const inserted = await tx
          .insertInto('contact_shares')
          .values({ match_id: matchId, user_id: callerId })
          .onConflict((oc) => oc.doNothing())
          .returning('user_id')
          .executeTakeFirst();
        if (!inserted) return { status: 'ok' as const, created: false };
        await note(tx, matchId, callerId, 'number_shared');
        await notify(tx, m!.other_id, matchId, 'contact.shared');
        await audit(tx, callerId, 'pii.share.phone', matchId);
        return { status: 'ok' as const, created: true };
      });
    },

    async shareAddress(matchId, callerId) {
      return db.transaction().execute(async (tx) => {
        const m = await load(tx, matchId, callerId, true);
        const stop = gate(m);
        if (stop) return stop;
        // A room match's own room, or the room shown in a person match.
        const roomId = m!.kind === 'room' ? m!.listing_id : m!.shown_listing_id;
        if (m!.kind === 'person' && !roomId) return { status: 'not_owner' as const };
        // A room match whose room was deleted (listing_id set null, or soft-deleted) has no address.
        if (!roomId) return { status: 'no_address' as const };
        const listing = await tx
          .selectFrom('listings')
          .select(['owner_id', 'address_enc', 'deleted_at'])
          .where('id', '=', roomId)
          .executeTakeFirst();
        if (!listing || listing.owner_id !== callerId) return { status: 'not_owner' as const };
        if (listing.deleted_at !== null) return { status: 'no_address' as const };
        if (!listing.address_enc) return { status: 'no_address' as const };
        const inserted = await tx
          .insertInto('address_shares')
          .values({ match_id: matchId, listing_id: roomId, shared_by: callerId })
          .onConflict((oc) => oc.doNothing())
          .returning('match_id')
          .executeTakeFirst();
        if (!inserted) return { status: 'ok' as const, created: false };
        await note(tx, matchId, callerId, 'address_shared');
        await notify(tx, m!.other_id, matchId, 'address.shared');
        await audit(tx, callerId, 'pii.share.address', matchId);
        return { status: 'ok' as const, created: true };
      });
    },

    async requestAddress(matchId, callerId) {
      return db.transaction().execute(async (tx) => {
        const m = await load(tx, matchId, callerId, true);
        const stop = gate(m);
        if (stop) return stop;
        const roomId = m!.kind === 'room' ? m!.listing_id : m!.shown_listing_id;
        if (!roomId) return { status: 'not_seeker' as const };
        const listing = await tx
          .selectFrom('listings')
          .select('owner_id')
          .where('id', '=', roomId)
          .where('deleted_at', 'is', null)
          .executeTakeFirst();
        if (!listing) return { status: 'not_found' as const };
        if (listing.owner_id === callerId) return { status: 'not_seeker' as const };
        const inserted = await tx
          .insertInto('address_requests')
          .values({ match_id: matchId, listing_id: roomId, requested_by: callerId })
          .onConflict((oc) => oc.doNothing())
          .returning('match_id')
          .executeTakeFirst();
        if (!inserted) return { status: 'ok' as const, created: false };
        await note(tx, matchId, callerId, 'address_requested');
        await notify(tx, m!.other_id, matchId, 'address.requested');
        return { status: 'ok' as const, created: true };
      });
    },

    async shareRoom(matchId, callerId, listingId) {
      return db.transaction().execute(async (tx) => {
        const m = await load(tx, matchId, callerId, true);
        const stop = gate(m);
        if (stop) return stop;
        if (m!.kind !== 'person') return { status: 'room_taken' as const };
        if (m!.shown_listing_id)
          return m!.shown_listing_id === listingId
            ? { status: 'ok' as const, created: false }
            : { status: 'room_taken' as const };
        const listing = await tx
          .selectFrom('listings')
          .leftJoin('listing_rules', 'listing_rules.listing_id', 'listings.id')
          .select([
            'listings.owner_id',
            'listings.status',
            'listings.deleted_at',
            'listing_rules.gender_rule',
          ])
          .where('listings.id', '=', listingId)
          .forUpdate('listings')
          .executeTakeFirst();
        if (
          !listing ||
          listing.owner_id !== callerId ||
          listing.status !== 'active' ||
          listing.deleted_at !== null
        )
          return { status: 'room_unavailable' as const };
        // Founder rule: a women-only room only for a DigiLocker-verified woman (and men-only alike).
        if (
          (listing.gender_rule === 'female_only' && m!.other_gender !== 'female') ||
          (listing.gender_rule === 'male_only' && m!.other_gender !== 'male')
        )
          return { status: 'room_not_allowed' as const };
        await tx
          .insertInto('match_rooms')
          .values({ match_id: matchId, listing_id: listingId, shared_by: callerId })
          .execute();
        await note(tx, matchId, callerId, 'room_shared');
        await notify(tx, m!.other_id, matchId, 'room.shared');
        await audit(tx, callerId, 'match.room_shown', matchId);
        return { status: 'ok' as const, created: true };
      });
    },
  };
}

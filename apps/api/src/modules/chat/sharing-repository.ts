/**
 * Sharing a number and a flat's address in a chat, in Postgres (T5.4; FR-CHAT-03, FR-LST-06;
 * docs/05 §8.6, §8.9).
 *
 *   * Numbers: each member taps "Share my number" (public.contact_shares); both numbers are read
 *     from auth.users only once both have tapped.
 *   * Address: in a room match, the room's owner shares its exact address and pin with that match
 *     (public.address_shares); the address is decrypted only for its two members.
 *
 * Each share is one transaction: the match row is locked, the gates are checked again (open,
 * no block, both verified, not suspended), the share is recorded once, a note is added to the
 * chat, the other member is notified, and the audit log records it (ids only).
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';
import type { FieldCipher } from '../../lib/field-crypto.js';

export interface SharingRow {
  contact: { mine: boolean; theirs: boolean; numbers: { mine: string; theirs: string } | null };
  address: {
    canShare: boolean;
    shared: boolean;
    place: { address: string | null; location: { lat: number; lng: number } } | null;
  };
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
  /** The room has no address yet (or was deleted). */
  | { status: 'no_address' };

export interface SharingRepository {
  /** What the caller may see; null when they are not a member (or a block stands either way). */
  state(matchId: string, callerId: string): Promise<SharingRow | null>;
  shareNumber(matchId: string, callerId: string): Promise<ShareOutcome>;
  shareAddress(matchId: string, callerId: string): Promise<ShareOutcome>;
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
    }>`
      select m.id, m.kind, m.status, m.listing_id,
             case when m.user_a = ${callerId} then m.user_b else m.user_a end as other_id,
             exists (select 1 from public.blocks b
                      where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
                         or (b.blocker_id = m.user_b and b.blocked_id = m.user_a)) as blocked,
             me.is_identity_verified as caller_verified,
             coalesce(me.suspended_until > now(), false) as caller_suspended,
             o.is_identity_verified as other_verified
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
    async state(matchId, callerId) {
      const m = await load(db, matchId, callerId, false);
      if (!m || m.blocked) return null;
      const shares = await db
        .selectFrom('contact_shares')
        .select('user_id')
        .where('match_id', '=', matchId)
        .execute();
      const mine = shares.some((s) => s.user_id === callerId);
      const theirs = shares.some((s) => s.user_id === m.other_id);
      // Numbers only for an open chat both members shared in (FR-CHAT-03).
      let numbers: SharingRow['contact']['numbers'] = null;
      if (mine && theirs && m.status !== 'closed') {
        const { rows } = await sql<{ id: string; phone: string | null }>`
          select id, phone from auth.users where id in (${callerId}, ${m.other_id})`.execute(db);
        const phoneOf = (id: string) => displayPhone(rows.find((r) => r.id === id)?.phone ?? null);
        numbers = { mine: phoneOf(callerId), theirs: phoneOf(m.other_id) };
      }

      let address: SharingRow['address'] = { canShare: false, shared: false, place: null };
      if (m.kind === 'room' && m.listing_id) {
        const { rows } = await sql<{
          owner_id: string;
          address_enc: Buffer | null;
          lat: number;
          lng: number;
          shared: boolean;
        }>`
          select l.owner_id, l.address_enc,
                 extensions.st_y(l.location_exact::extensions.geometry) as lat,
                 extensions.st_x(l.location_exact::extensions.geometry) as lng,
                 exists (select 1 from public.address_shares a
                          where a.match_id = ${matchId} and a.listing_id = l.id) as shared
            from public.listings l
           where l.id = ${m.listing_id} and l.deleted_at is null`.execute(db);
        const l = rows[0];
        if (l) {
          const open = m.status !== 'closed';
          address = {
            canShare: open && l.owner_id === callerId && l.address_enc !== null,
            shared: l.shared,
            // FR-LST-06: the exact place only once shared, and only while the chat is open.
            place:
              l.shared && open
                ? {
                    address: l.address_enc
                      ? deps.cipher.decrypt(l.address_enc, m.listing_id)
                      : null,
                    location: { lat: Number(l.lat), lng: Number(l.lng) },
                  }
                : null,
          };
        }
      }
      return { contact: { mine, theirs, numbers }, address };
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
        if (m!.kind !== 'room' || !m!.listing_id) return { status: 'not_owner' as const };
        const listing = await tx
          .selectFrom('listings')
          .select(['owner_id', 'address_enc'])
          .where('id', '=', m!.listing_id)
          .where('deleted_at', 'is', null)
          .executeTakeFirst();
        if (!listing || listing.owner_id !== callerId) return { status: 'not_owner' as const };
        if (!listing.address_enc) return { status: 'no_address' as const };
        const inserted = await tx
          .insertInto('address_shares')
          .values({ match_id: matchId, listing_id: m!.listing_id, shared_by: callerId })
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
  };
}

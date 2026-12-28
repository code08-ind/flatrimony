/**
 * Sharing a number and a flat's address in a chat, on Postgres through HTTP (T5.4; FR-CHAT-03,
 * FR-LST-06; docs/05 §8.6, §8.9): numbers only once both shared, the owner sharing the room's
 * exact address and pin with that room's match, notes in the chat, notifications, the audit log,
 * and every gate (members only, blocks, verification, ended chats, owners only, rooms without an
 * address). Skipped without DATABASE_URL.
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SharingState } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { createFieldCipher } from '@flatrimony/field-crypto';
import { mockSmsProvider } from '@flatrimony/texting';
import { displayPhone, pgSharingRepository } from '../../src/modules/chat/sharing-repository.js';

const url = process.env.DATABASE_URL;
const KEY = randomBytes(32);

describe.skipIf(!url)('sharing numbers and addresses (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  const cipher = createFieldCipher(KEY);

  async function member(
    name: string,
    verified = true,
    gender: 'female' | 'male' = 'female',
  ): Promise<{ id: string; phone: string }> {
    const id = randomUUID();
    users.push(id);
    const phone = `9195${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated', ${phone})`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, ${name}, 'need_room', ${verified}, ${verified ? gender : null}::public.verified_gender)`.execute(
        tx,
      );
    });
    return { id, phone };
  }

  /** A room of `owner`, with an encrypted address unless `address` is null. */
  async function room(owner: string, address: string | null): Promise<string> {
    const id = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type, furnishing,
          available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr,
          published_at, last_confirmed_at, expires_at, address_enc)
        values (${id}, ${owner}, 'active', 'Sunny room near Cyber Hub', (select min(id) from ref.areas),
          extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
          '2026-12-15', 3, 2, 18000, 36000, now(), now(), now() + interval '7 days',
          ${address === null ? null : cipher.encrypt(address, id)})`.execute(tx);
    });
    return id;
  }

  async function match(x: string, y: string, listingId: string | null = null): Promise<string> {
    const [a, b] = x < y ? [x, y] : [y, x];
    const id = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, listing_id, score, breakdown)
      values (${id}, ${a}, ${b}, ${listingId ? 'room' : 'person'}, ${listingId}, 80, '{}'::jsonb)`.execute(
      db,
    );
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const get = async (user: string, m: string) =>
    app.inject({ method: 'GET', url: `/v1/matches/${m}/sharing`, headers: as(user) });
  const share = (user: string, m: string, what: 'contact' | 'address' | 'address-request') =>
    app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/${what === 'address-request' ? 'address-request' : `${what}-share`}`,
      headers: as(user),
    });

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({
        ...process.env,
        NODE_ENV: 'test',
        APP_ENV: 'local',
        FIELD_ENCRYPTION_KEY: `v1:${KEY.toString('base64')}`,
      }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      smsProvider: mockSmsProvider(),
      sharingRepo: (deps) => pgSharingRepository(db, deps),
    });
  });

  afterAll(async () => {
    if (users.length) {
      await sql`update public.listings set deleted_at = now() where owner_id in (${sql.join(users)})`.execute(
        db,
      );
      await sql`delete from public.listings where owner_id in (${sql.join(users)})`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('numbers appear only once both members have shared (FR-CHAT-03)', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const m = await match(asha.id, meera.id);
    expect(SharingState.parse((await get(asha.id, m)).json()).contact).toEqual({
      enabled: true,
      mine: false,
      theirs: false,
      numbers: null,
    });
    const first = await share(asha.id, m, 'contact');
    expect(first.statusCode).toBe(201);
    expect(SharingState.parse(first.json()).contact).toEqual({
      enabled: true,
      mine: true,
      theirs: false,
      numbers: null,
    });
    expect((await share(asha.id, m, 'contact')).statusCode).toBe(200);
    // Meera sees that Asha shared, but no number yet.
    expect(SharingState.parse((await get(meera.id, m)).json()).contact).toEqual({
      enabled: true,
      mine: false,
      theirs: true,
      numbers: null,
    });
    const both = SharingState.parse((await share(meera.id, m, 'contact')).json());
    expect(both.contact.numbers).toEqual({
      mine: displayPhone(meera.phone),
      theirs: displayPhone(asha.phone),
    });
    expect(both.contact.numbers!.theirs).toMatch(/^\+91 \d{5} \d{5}$/);
    // A note in the chat for each share, a notification and an audit entry, with ids only.
    const notes = await sql<{ n: string }>`select count(*) as n from public.messages
      where match_id = ${m} and kind = 'contact_share' and body is null`.execute(db);
    expect(Number(notes.rows[0]!.n)).toBe(2);
    const audit = await sql<{
      action: string;
      metadata: unknown;
    }>`select action, metadata from private.audit_log
      where target_id = ${m} order by id`.execute(db);
    expect(audit.rows.map((r) => r.action)).toEqual(['pii.share.phone', 'pii.share.phone']);
    expect(JSON.stringify(audit.rows)).not.toContain(asha.phone.slice(2));
  });

  it('numbers hide again when a member is no longer verified or is suspended', async () => {
    const a = await member('Lata');
    const b = await member('Mira');
    const m = await match(a.id, b.id);
    await share(a.id, m, 'contact');
    await share(b.id, m, 'contact');
    expect(SharingState.parse((await get(a.id, m)).json()).contact.numbers).not.toBeNull();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`update public.profiles set is_identity_verified = false, verified_gender = null where id = ${b.id}`.execute(
        tx,
      );
    });
    expect(SharingState.parse((await get(a.id, m)).json()).contact.numbers).toBeNull();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`update public.profiles set is_identity_verified = true, verified_gender = 'female',
        suspended_until = now() + interval '1 day' where id = ${b.id}`.execute(tx);
    });
    expect(SharingState.parse((await get(a.id, m)).json()).contact.numbers).toBeNull();
  });

  it('gates: outsiders and blocks 404, verification, ended chats', async () => {
    const a = await member('Isha');
    const b = await member('Neha');
    const outsider = await member('Dev');
    const m = await match(a.id, b.id);
    expect((await get(outsider.id, m)).statusCode).toBe(404);
    expect((await share(outsider.id, m, 'contact')).statusCode).toBe(404);
    const pending = await member('Kavya', false);
    const m2 = await match(a.id, pending.id);
    expect((await share(a.id, m2, 'contact')).json().code).toBe('verification.other_party_pending');
    expect((await share(pending.id, m2, 'contact')).json().code).toBe('verification.required');
    // Both shared, then the chat ends: the numbers are no longer shown.
    await share(a.id, m, 'contact');
    await share(b.id, m, 'contact');
    await sql`update public.matches set status = 'closed', closed_at = now(), closed_reason = 'unmatched', closed_by = ${a.id}
      where id = ${m}`.execute(db);
    expect(SharingState.parse((await get(a.id, m)).json()).contact.numbers).toBeNull();
    expect((await share(a.id, m, 'contact')).json().code).toBe('match.closed');
    const m3 = await match(a.id, outsider.id);
    await sql`insert into public.blocks (blocker_id, blocked_id) values (${outsider.id}, ${a.id})`.execute(
      db,
    );
    expect((await get(a.id, m3)).statusCode).toBe(404);
  });

  it('the owner shares the exact address and pin with that room match (FR-LST-06)', async () => {
    const owner = await member('Meera');
    const seeker = await member('Ritu');
    const r = await room(owner.id, 'Flat 1203, Tower B, DLF Phase 2, Gurugram');
    const m = await match(owner.id, seeker.id, r);
    const before = SharingState.parse((await get(seeker.id, m)).json()).address;
    expect(before).toEqual({
      role: 'seeker',
      canShare: false,
      canRequest: true,
      requested: false,
      shared: false,
      place: null,
    });
    expect(SharingState.parse((await get(owner.id, m)).json()).address.canShare).toBe(true);
    // The seeker cannot share someone else's address.
    expect((await share(seeker.id, m, 'address')).statusCode).toBe(409);
    expect((await share(owner.id, m, 'address')).statusCode).toBe(201);
    // Offered, not yet asked for: nobody sees the exact place (FR-LST-06: both sides agree).
    const offered = SharingState.parse((await get(seeker.id, m)).json()).address;
    expect(offered).toMatchObject({
      shared: true,
      requested: false,
      canRequest: true,
      place: null,
    });
    // The owner cannot ask for their own room's address.
    expect((await share(owner.id, m, 'address-request')).statusCode).toBe(409);
    expect((await share(seeker.id, m, 'address-request')).statusCode).toBe(201);
    const after = SharingState.parse((await get(seeker.id, m)).json()).address;
    expect(after).toEqual({
      role: 'seeker',
      canShare: false,
      canRequest: false,
      requested: true,
      shared: true,
      place: {
        address: 'Flat 1203, Tower B, DLF Phase 2, Gurugram',
        location: { lat: 28.4951, lng: 77.0891 },
      },
    });
    const audit = await sql<{
      action: string;
    }>`select action from private.audit_log where target_id = ${m}`.execute(db);
    expect(audit.rows.map((x) => x.action)).toEqual(['pii.share.address']);
  });

  it('the seeker can ask first; the place shows once the owner shares', async () => {
    const owner = await member('Gita');
    const seeker = await member('Hema');
    const r = await room(owner.id, 'House 7, Sector 62, Noida');
    const m = await match(owner.id, seeker.id, r);
    expect((await share(seeker.id, m, 'address-request')).statusCode).toBe(201);
    expect(SharingState.parse((await get(owner.id, m)).json()).address).toMatchObject({
      role: 'owner',
      requested: true,
      canShare: true,
      place: null,
    });
    await share(owner.id, m, 'address');
    expect(SharingState.parse((await get(owner.id, m)).json()).address.place?.address).toBe(
      'House 7, Sector 62, Noida',
    );
    const notes = await sql<{
      event: string;
    }>`select metadata ->> 'event' as event from public.messages
      where match_id = ${m} and kind = 'contact_share' order by created_at`.execute(db);
    expect(notes.rows.map((n) => n.event)).toEqual(['address_requested', 'address_shared']);
  });

  it('share notes never count as messages (masking and the new-chat cap)', async () => {
    const a = await member('Jaya');
    const b = await member('Kiran');
    const m = await match(a.id, b.id);
    await share(a.id, m, 'contact');
    const counted = await sql<{ n: string }>`select count(*) as n from public.messages
      where match_id = ${m} and sender_id is not null and kind in ('text', 'image')`.execute(db);
    expect(Number(counted.rows[0]!.n)).toBe(0);
  });

  it('no address to share: a person match, or a room without one', async () => {
    const owner = await member('Sana');
    const seeker = await member('Tara');
    const person = await match(owner.id, seeker.id);
    expect((await share(owner.id, person, 'address')).statusCode).toBe(409);
    const other = await member('Uma');
    const bare = await room(owner.id, null);
    const m = await match(owner.id, other.id, bare);
    expect(SharingState.parse((await get(owner.id, m)).json()).address.canShare).toBe(false);
    expect((await share(owner.id, m, 'address')).json().code).toBe('listing.incomplete');
  });

  /** The room's flatmate rule (a room without rules counts as any). */
  const ruleOf = (listingId: string, gender: 'female_only' | 'male_only' | 'any') =>
    sql`insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule,
          pets_allowed, smoking_allowed, gender_rule)
        values (${listingId}, true, 'any', 'allowed', false, false, ${gender}::public.gender_preference)`.execute(
      db,
    );
  const showRoom = (user: string, m: string, listingId: string) =>
    app.inject({
      method: 'POST',
      url: `/v1/matches/${m}/room-share`,
      headers: as(user),
      payload: { listingId },
    });

  it('a person match: the owner shows a live room, then its address takes both steps', async () => {
    const ravi = await member('Ravi', true, 'male');
    const asha = await member('Asha');
    const sunny = await room(ravi.id, 'Tower B, Flat 1203, DLF Phase 2');
    const womenOnly = await room(ravi.id, 'House 4, Sector 62');
    await ruleOf(womenOnly, 'female_only');
    const m = await match(ravi.id, asha.id);

    // Before: Ravi may show either room (Asha is a verified woman); Asha has none to show.
    const before = SharingState.parse((await get(ravi.id, m)).json());
    expect(before.room).toBeNull();
    expect(before.roomOptions.map((o) => o.listingId).sort()).toEqual([sunny, womenOnly].sort());
    expect(SharingState.parse((await get(asha.id, m)).json()).roomOptions).toEqual([]);
    // Nobody can show someone else's room; no address before a room is shown.
    expect((await showRoom(asha.id, m, sunny)).statusCode).toBe(409);
    expect((await share(asha.id, m, 'address-request')).statusCode).toBe(409);

    const shown = await showRoom(ravi.id, m, womenOnly);
    expect(shown.statusCode, shown.body).toBe(201);
    const mine = SharingState.parse(shown.json());
    expect(mine.room).toMatchObject({ listingId: womenOnly, mine: true, bhk: 3, live: true });
    expect(mine.roomOptions).toEqual([]);
    expect(mine.address).toMatchObject({ role: 'owner', canShare: true, place: null });
    const theirs = SharingState.parse((await get(asha.id, m)).json());
    expect(theirs.room).toMatchObject({
      listingId: womenOnly,
      mine: false,
      title: 'Sunny room near Cyber Hub',
      rentPerPersonInr: 18000,
    });
    expect(theirs.room!.areaName).toEqual(expect.any(String));
    expect(theirs.address).toMatchObject({ role: 'seeker', canRequest: true });
    // Again: the same room is fine (200); another one is not (one room per person match).
    expect((await showRoom(ravi.id, m, womenOnly)).statusCode).toBe(200);
    expect((await showRoom(ravi.id, m, sunny)).statusCode).toBe(409);

    // FR-LST-06 as in a room match: Asha asks, Ravi shares, then both see the place.
    expect((await share(asha.id, m, 'address-request')).statusCode).toBe(201);
    const agreed = SharingState.parse((await share(ravi.id, m, 'address')).json());
    expect(agreed.address.place?.address).toBe('House 4, Sector 62');
    expect(SharingState.parse((await get(asha.id, m)).json()).address.place?.address).toBe(
      'House 4, Sector 62',
    );

    // A note in the chat, Asha notified, the audit log (ids only).
    const notes = await sql<{ event: string }>`select metadata->>'event' as event
      from public.messages where match_id = ${m} and kind = 'contact_share' order by created_at`.execute(
      db,
    );
    expect(notes.rows.map((r) => r.event)).toEqual([
      'room_shared',
      'address_requested',
      'address_shared',
    ]);
    const told = await sql<{ type: string }>`select type from public.notifications
      where user_id = ${asha.id} and type = 'room.shared'`.execute(db);
    expect(told.rows).toHaveLength(1);
    const audit = await sql<{ n: string }>`select count(*) as n from private.audit_log
      where action = 'match.room_shown' and target_id = ${m}`.execute(db);
    expect(Number(audit.rows[0]!.n)).toBe(1);

    // Paused later: the card stays, as no longer available, without a cover link.
    await sql`update public.listings set status = 'paused' where id = ${womenOnly}`.execute(db);
    expect(SharingState.parse((await get(asha.id, m)).json()).room).toMatchObject({
      live: false,
      coverUrl: null,
    });
  });

  it('a women-only room is never shown to a man; only live rooms, only person matches', async () => {
    const ravi = await member('Ravi', true, 'male');
    const karan = await member('Karan', true, 'male');
    const womenOnly = await room(ravi.id, 'House 4, Sector 62');
    await ruleOf(womenOnly, 'female_only');
    const open = await room(ravi.id, 'Tower B, Flat 1203');
    const m = await match(ravi.id, karan.id);
    expect(
      SharingState.parse((await get(ravi.id, m)).json()).roomOptions.map((o) => o.listingId),
    ).toEqual([open]);
    const refused = await showRoom(ravi.id, m, womenOnly);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().title).toBe('This room is not for them');
    // A paused room, or a room match (its room is its own), cannot take one.
    const setStatus = (status: 'paused' | 'active') =>
      db.transaction().execute(async (tx) => {
        await sql`set local session_replication_role = replica`.execute(tx);
        await sql`update public.listings set status = ${status}::public.listing_status
                   where id = ${open}`.execute(tx);
      });
    await setStatus('paused');
    expect((await showRoom(ravi.id, m, open)).statusCode).toBe(409);
    await setStatus('active');
    const roomMatch = await match(ravi.id, karan.id, open);
    expect((await showRoom(ravi.id, roomMatch, open)).statusCode).toBe(409);
    expect(SharingState.parse((await get(ravi.id, roomMatch)).json()).roomOptions).toEqual([]);
    // Outsiders: 404.
    const outsider = await member('Neha');
    expect((await showRoom(outsider.id, m, open)).statusCode).toBe(404);
  });
});

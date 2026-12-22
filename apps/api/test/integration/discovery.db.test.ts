/**
 * Discovery on Postgres through the HTTP routes (T4.4; docs/05 §8.7): decks, lists, map pins,
 * empty hints and profile detail, and the docs/04 §10 requirement at the API level: a man or an
 * unverified viewer never receives a women-only owner or profile from either mode. Members and live
 * rooms are inserted with triggers off for that transaction (no photos, videos or identity records
 * needed); the candidate functions and every check after them are the real ones. Skipped without
 * DATABASE_URL.
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeckPage, EmptyHints, MapPins, ProfileDetail } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { memoryPhotoStorage } from '../../src/lib/photo-storage.js';
import { memoryVideoStorage } from '../../src/lib/video-storage.js';
import { pgDiscoveryRepository } from '../../src/modules/discovery/repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('discovery (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  let area: number;
  let otherArea: number;

  interface MemberOpts {
    name: string;
    intent?: 'need_room' | 'have_room' | 'pair_up';
    category?: 'professional' | 'women_only';
    gender?: 'female' | 'male' | null;
    budget?: [number, number];
    pref?: 'any' | 'female_only' | 'male_only';
    smoking?: 'no' | 'yes';
    importance?: Record<string, string>;
    areaId?: number;
    paused?: boolean;
    photos?: number;
  }

  async function member(o: MemberOpts): Promise<string> {
    const id = randomUUID();
    users.push(id);
    const phone = `9194${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated', ${phone})`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent, category, is_identity_verified, verified_gender, date_of_birth, is_paused)
        values (${id}, ${o.name}, ${o.intent ?? 'need_room'}::public.user_intent, ${o.category ?? 'professional'}::public.user_category,
                ${o.gender != null}, ${o.gender ?? null}::public.verified_gender, '1998-08-15', ${o.paused ?? false})`.execute(
        tx,
      );
      const [min, max] = o.budget ?? [10000, 25000];
      await sql`insert into public.preferences (user_id, budget_min_inr, budget_max_inr, move_in_from, move_in_to, flatmate_gender_pref)
        values (${id}, ${min}, ${max}, '2026-12-01', '2026-12-31', ${o.pref ?? 'any'}::public.gender_preference)`.execute(
        tx,
      );
      await sql`insert into public.lifestyle (user_id, bedtime, wake_time, cleaning, smoking, pets, food, guests)
        values (${id}, '23:00', '07:00', 'daily', ${o.smoking ?? 'no'}::public.smoking_habit, 'love', 'veg', 'rarely')`.execute(
        tx,
      );
      await sql`insert into public.preference_areas (user_id, area_id) values (${id}, ${o.areaId ?? area})`.execute(
        tx,
      );
      for (const [attribute, importance] of Object.entries(o.importance ?? {}))
        await sql`insert into public.lifestyle_importance (user_id, attribute, importance)
          values (${id}, ${attribute}::public.lifestyle_attribute, ${importance}::public.importance_level)`.execute(
          tx,
        );
      for (let i = 0; i < (o.photos ?? 0); i += 1)
        await sql`insert into public.profile_photos (user_id, storage_path, position, moderation_status)
          values (${id}, ${`${id}/${randomUUID()}.webp`}, ${i}, 'approved')`.execute(tx);
    });
    return id;
  }

  async function room(
    owner: string,
    o: { rent?: number; gender?: string; areaId?: number } = {},
  ): Promise<string> {
    const id = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type, furnishing,
          available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr,
          published_at, last_confirmed_at, expires_at)
        values (${id}, ${owner}, 'active', 'Sunny room near Cyber Hub', ${o.areaId ?? area},
          extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
          '2026-12-15', 3, 2, ${o.rent ?? 18000}, 36000, now(), now(), now() + interval '7 days')`.execute(
        tx,
      );
      await sql`insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule, pets_allowed, smoking_allowed, gender_rule)
        values (${id}, true, 'any', 'allowed', true, true, ${o.gender ?? 'any'}::public.gender_preference)`.execute(
        tx,
      );
      await sql`insert into public.listing_costs (listing_id, maintenance_inr, wifi_inr) values (${id}, 1500, 500)`.execute(
        tx,
      );
    });
    return id;
  }

  const get = (viewer: string, path: string, locale = 'en') =>
    app.inject({
      method: 'GET',
      url: `/v1${path}`,
      headers: { authorization: `Bearer ${viewer}.t.t`, 'accept-language': locale },
    });
  const deck = async (viewer: string, mode: 'rooms' | 'people', extra = '') => {
    const res = await get(viewer, `/discover/deck?mode=${mode}&limit=50${extra}`);
    expect(res.statusCode, res.body).toBe(200);
    return DeckPage.parse(res.json());
  };

  let woman: string;
  let man: string;
  let unverified: string;
  let owner: string;
  let womenOnlyOwner: string;
  let womenOnlySeeker: string;
  let unverifiedWomenOnly: string;
  let baseRoom: string;
  let womenOnlyRoom: string;
  let femaleOnlyRoom: string;
  let cheapRoom: string;

  beforeAll(async () => {
    db = createDatabase(url!);
    const areas = await sql<{ id: number }>`select id from ref.areas order by id limit 2`.execute(
      db,
    );
    area = areas.rows[0]!.id;
    otherArea = areas.rows[1]!.id;
    woman = await member({ name: 'Asha', gender: 'female', photos: 2 });
    man = await member({ name: 'Rahul', gender: 'male' });
    unverified = await member({ name: 'Sam' });
    owner = await member({ name: 'Meera', intent: 'have_room', gender: 'female', photos: 1 });
    womenOnlyOwner = await member({
      name: 'Neha',
      intent: 'have_room',
      category: 'women_only',
      gender: 'female',
    });
    womenOnlySeeker = await member({ name: 'Kavya', category: 'women_only', gender: 'female' });
    unverifiedWomenOnly = await member({ name: 'Kiran', category: 'women_only' });
    baseRoom = await room(owner);
    femaleOnlyRoom = await room(owner, { gender: 'female_only' });
    womenOnlyRoom = await room(womenOnlyOwner);
    // Built before any deck is cached (a new room joins a cached deck within 10 minutes).
    cheapRoom = await room(owner, { rent: 12000 });
    app = await buildApp({
      env: loadEnv({ NODE_ENV: 'test' }),
      // The bearer token names the member (a stub verifier).
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      discoveryRepo: pgDiscoveryRepository(db),
      photoStorage: memoryPhotoStorage(),
      listingPhotoStorage: memoryPhotoStorage(),
      videoStorage: memoryVideoStorage(),
    });
  });

  afterAll(async () => {
    await app?.close();
    if (users.length) {
      await sql`delete from public.listings where owner_id in (${sql.join(users)})`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await db.destroy();
  });

  describe('women-only at the API (FR-SAFE-04, docs/04 §10)', () => {
    it('a verified woman gets the women-only owner’s room and the women-only member', async () => {
      const rooms = await deck(woman, 'rooms');
      expect(rooms.data.map((c) => c.listing?.id)).toEqual(expect.arrayContaining([womenOnlyRoom]));
      const people = await deck(woman, 'people');
      expect(people.data.map((c) => c.person.id)).toContain(womenOnlySeeker);
    });

    it.each([
      ['a verified man', () => man],
      ['an unverified member', () => unverified],
    ])('%s never gets a women-only owner or member, in either mode or by link', async (_, who) => {
      const viewer = who();
      const all = [...(await deck(viewer, 'rooms')).data, ...(await deck(viewer, 'people')).data];
      expect(all.some((c) => c.person.category === 'women_only')).toBe(false);
      expect(all.some((c) => c.listing?.id === womenOnlyRoom)).toBe(false);
      expect((await get(viewer, `/profiles/${womenOnlySeeker}`)).statusCode).toBe(404);
      expect((await get(viewer, `/profiles/${womenOnlyOwner}`)).statusCode).toBe(404);
    });

    it('a women-only member DigiLocker has not verified reaches nobody', async () => {
      for (const viewer of [woman, man, unverified]) {
        expect(
          (await deck(viewer, 'people')).data.some((c) => c.person.id === unverifiedWomenOnly),
        ).toBe(false);
        expect((await get(viewer, `/profiles/${unverifiedWomenOnly}`)).statusCode).toBe(404);
      }
    });
  });

  describe('the deck', () => {
    it('cards carry the public profile, the room summary and a Rishta report', async () => {
      const page = await deck(woman, 'rooms');
      const card = page.data.find((c) => c.listing?.id === baseRoom)!;
      expect(card.kind).toBe('room');
      expect(card.person.id).toBe(owner);
      expect(card.person.photos).toHaveLength(1);
      expect(card.person).not.toHaveProperty('phone');
      expect(card.listing).toMatchObject({
        rentPerPersonInr: 18000,
        trueMonthlyPerPersonInr: 20000,
      });
      // The ~500 m point, never the exact pin.
      expect(card.listing!.approxLocation).not.toEqual({ lat: 28.4951, lng: 77.0891 });
      expect(card.rishta.score).toBe(100);
      expect(card.sharedHabits).toHaveLength(3);
      expect(card.sharedHabits[0]).toBe('Similar bedtimes');
      expect(card.locked).toBeUndefined();
    });

    it('a member who hides their age shows none on cards or profile detail (FR-PRIV-04)', async () => {
      const shown = (await deck(woman, 'rooms')).data.find((c) => c.person.id === owner)!;
      expect(shown.person.age).toBeGreaterThanOrEqual(18);
      await sql`update public.profiles set hide_age = true where id = ${owner}`.execute(db);
      try {
        const detail = ProfileDetail.parse((await get(woman, `/profiles/${owner}`)).json());
        expect(detail.profile.age).toBeNull();
        // The cache keeps only the deck's order; cards are filled from the profile on each read.
        const card = (await deck(woman, 'rooms')).data.find((c) => c.person.id === owner)!;
        expect(card.person.age).toBeNull();
      } finally {
        await sql`update public.profiles set hide_age = false where id = ${owner}`.execute(db);
      }
    });

    it('the Passport counts stays the member lived in and left (FR-PASS-05)', async () => {
      const before = ProfileDetail.parse((await get(woman, `/profiles/${owner}`)).json());
      expect(before.profile.passport.pastStays).toBe(0);
      const stay = randomUUID();
      const pending = randomUUID();
      await sql`insert into public.stays (id, status, started_on, ended_on, activated_at) values
        (${stay}, 'ended', current_date - 90, current_date - 10, now() - interval '90 days')`.execute(
        db,
      );
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, left_on, confirmed_at) values
        (${stay}, ${owner}, current_date - 90, current_date - 10, now()),
        (${stay}, ${woman}, current_date - 90, current_date - 10, now())`.execute(db);
      // A stay nobody confirmed yet is not a past stay.
      await sql`insert into public.stays (id, started_on) values (${pending}, current_date)`.execute(
        db,
      );
      await sql`insert into public.stay_members (stay_id, user_id, joined_on) values
        (${pending}, ${owner}, current_date)`.execute(db);
      // A revealed round: the woman confirmed "tidy" and disputed "night_owl", and wrote a
      // reference; an unrevealed round's inputs stay hidden.
      const revealed = randomUUID();
      const hidden = randomUUID();
      await sql`insert into public.review_rounds (id, stay_id, trigger, due_on, opened_at, reveal_at, revealed_at) values
        (${revealed}, ${stay}, 'day_30', current_date - 60, now() - interval '60 days', now() - interval '46 days', now() - interval '50 days'),
        (${hidden}, ${stay}, 'move_out', current_date - 10, now() - interval '1 day', now() + interval '13 days', null)`.execute(
        db,
      );
      await sql`insert into public.review_round_members (round_id, user_id) values
        (${revealed}, ${owner}), (${revealed}, ${woman}), (${hidden}, ${owner}), (${hidden}, ${woman})`.execute(
        db,
      );
      await sql`insert into public.habit_confirmations (round_id, from_user, to_user, tag_id, verdict) values
        (${revealed}, ${woman}, ${owner}, 'tidy', 'confirmed'),
        (${revealed}, ${woman}, ${owner}, 'night_owl', 'disputed'),
        (${hidden}, ${woman}, ${owner}, 'pays_on_time', 'confirmed')`.execute(db);
      await sql`insert into public.flatmate_references (round_id, from_user, to_user, body) values
        (${revealed}, ${woman}, ${owner}, 'A calm, tidy flatmate who always paid on time.')`.execute(
        db,
      );
      try {
        const after = ProfileDetail.parse((await get(woman, `/profiles/${owner}`)).json());
        expect(after.profile.passport.pastStays).toBe(1);
        // Counts of confirmations only, never disputes or an unrevealed round's.
        expect(after.profile.passport.habitConfirmations).toEqual([
          { tagId: 'tidy', label: 'Tidy', confirmedBy: 1 },
        ]);
        expect(after.profile.passport.hasReferences).toBe(true);
        // Not matched: no reference text.
        expect(after.references).toBeUndefined();
        const hi = ProfileDetail.parse((await get(woman, `/profiles/${owner}`, 'hi')).json());
        expect(hi.profile.passport.habitConfirmations[0]!.label).not.toBe('Tidy');
        // In an open match: the references show.
        const [a, b] = owner < woman ? [owner, woman] : [woman, owner];
        const m = randomUUID();
        await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown)
          values (${m}, ${a}, ${b}, 'person', 80, '{}'::jsonb)`.execute(db);
        try {
          const matched = ProfileDetail.parse((await get(woman, `/profiles/${owner}`)).json());
          expect(matched.references?.map((r) => r.body)).toEqual([
            'A calm, tidy flatmate who always paid on time.',
          ]);
        } finally {
          await sql`delete from public.matches where id = ${m}`.execute(db);
        }
      } finally {
        await sql`delete from public.stays where id in (${stay}, ${pending})`.execute(db);
      }
    });

    it('in Hindi too', async () => {
      const res = await get(woman, '/discover/deck?mode=rooms&limit=5', 'hi');
      const page = DeckPage.parse(res.json());
      expect(page.data[0]!.sharedHabits[0]).toBe('सोने का समय मिलता-जुलता');
    });

    it('gendered rooms are locked for an unverified viewer (FR-DISC-12)', async () => {
      const page = await deck(unverified, 'rooms');
      const locked = page.data.find((c) => c.listing?.id === femaleOnlyRoom);
      expect(locked?.locked).toBe(true);
      expect(page.data.find((c) => c.listing?.id === baseRoom)?.locked).toBeUndefined();
    });

    it('a deal-breaker removes a card; the biggest gap is said neutrally', async () => {
      const strict = await member({
        name: 'Ira',
        gender: 'female',
        importance: { smoking: 'dealbreaker' },
      });
      const smoker = await member({ name: 'Tara', gender: 'female', smoking: 'yes' });
      expect((await deck(strict, 'people')).data.some((c) => c.person.id === smoker)).toBe(false);
      const detail = ProfileDetail.parse((await get(woman, `/profiles/${smoker}`)).json());
      expect(detail.rishta.biggestGap).toEqual({
        attribute: 'smoking',
        label: 'Smoking',
        you: 'No',
        them: 'Yes',
      });
    });

    it('pages without repeats, and hides a card swiped since the deck was built', async () => {
      const seeker = await member({ name: 'Pooja', gender: 'female' });
      const first = DeckPage.parse(
        (await get(seeker, '/discover/deck?mode=people&limit=2')).json(),
      );
      expect(first.data).toHaveLength(2);
      expect(first.page.hasMore).toBe(true);
      const second = DeckPage.parse(
        (
          await get(seeker, `/discover/deck?mode=people&limit=2&cursor=${first.page.nextCursor}`)
        ).json(),
      );
      const ids = [...first.data, ...second.data].map((c) => c.person.id);
      expect(new Set(ids).size).toBe(ids.length);
      // A swipe on the first card of the cached deck: gone from the next read at once.
      await sql`insert into public.swipes (swiper_id, target_id, action) values (${seeker}, ${ids[0]}, 'pass')`.execute(
        db,
      );
      const again = await deck(seeker, 'people');
      expect(again.data.map((c) => c.person.id)).not.toContain(ids[0]);
    });

    it('a changed preference rebuilds the cached deck', async () => {
      const seeker = await member({ name: 'Ritu', gender: 'female' });
      expect((await deck(seeker, 'rooms')).data.some((c) => c.listing?.id === baseRoom)).toBe(true);
      await sql`update public.preferences set budget_max_inr = 15000, updated_at = now() + interval '1 second' where user_id = ${seeker}`.execute(
        db,
      );
      expect((await deck(seeker, 'rooms')).data.some((c) => c.listing?.id === baseRoom)).toBe(
        false,
      );
    });

    it('rooms are for members looking for one', async () => {
      const res = await get(owner, '/discover/deck?mode=rooms');
      expect(res.statusCode).toBe(422);
      expect(res.json().errors[0]).toMatchObject({
        path: 'querystring.mode',
        code: 'mode_not_available',
      });
      expect((await get(owner, '/discover/deck?mode=people')).statusCode).toBe(200);
    });

    it('needs a finished profile; a suspended member gets nothing', async () => {
      const blank = randomUUID();
      expect((await get(blank, '/discover/deck?mode=people')).statusCode).toBe(409);
      const suspended = await member({ name: 'Zoya', gender: 'female' });
      await sql`update public.profiles set suspended_until = now() + interval '1 day' where id = ${suspended}`.execute(
        db,
      );
      expect((await get(suspended, '/discover/deck?mode=people')).statusCode).toBe(403);
    });
  });

  describe('a cached deck is checked again on every read', () => {
    it('a block, a pause or a switch to women-only hides cards and map pins at once', async () => {
      const viewer = await member({ name: 'Mira', gender: 'male' });
      const switcher = await member({ name: 'Rina', intent: 'have_room', gender: 'female' });
      const theirRoom = await room(switcher);
      const blocker = await member({ name: 'Uma', gender: 'female' });
      const pauser = await member({ name: 'Gita', gender: 'female' });
      const roomsBefore = (await deck(viewer, 'rooms')).data.map((c) => c.listing?.id);
      expect(roomsBefore).toContain(theirRoom);
      const peopleBefore = (await deck(viewer, 'people')).data.map((c) => c.person.id);
      expect(peopleBefore).toEqual(expect.arrayContaining([blocker, pauser]));
      const box = '/discover/map?mode=rooms&bbox=76.9,28.3,77.3,28.7';
      const pinned = MapPins.parse((await get(viewer, box)).json()).pins;
      expect(pinned.map((p) => p.listingId)).toContain(theirRoom);
      // A pin names the owner, so the app opens the same profile as a card.
      expect(pinned.find((p) => p.listingId === theirRoom)?.ownerId).toBe(switcher);

      // Within the 10 minutes the deck stays cached.
      await sql`update public.profiles set category = 'women_only' where id = ${switcher}`.execute(
        db,
      );
      await sql`insert into public.blocks (blocker_id, blocked_id) values (${blocker}, ${viewer})`.execute(
        db,
      );
      await sql`update public.profiles set is_paused = true where id = ${pauser}`.execute(db);

      expect((await deck(viewer, 'rooms')).data.some((c) => c.listing?.id === theirRoom)).toBe(
        false,
      );
      expect(
        MapPins.parse((await get(viewer, box)).json()).pins.some((p) => p.listingId === theirRoom),
      ).toBe(false);
      const peopleAfter = (await deck(viewer, 'people')).data.map((c) => c.person.id);
      expect(peopleAfter).not.toContain(blocker);
      expect(peopleAfter).not.toContain(pauser);
    });

    it('rooms and people keep separate cached decks', async () => {
      const both = await member({ name: 'Nisha', gender: 'female' });
      await deck(both, 'rooms');
      await deck(both, 'people');
      const rows = await sql<{
        mode: string;
      }>`select mode from public.deck_cache where user_id = ${both} order by mode`.execute(db);
      expect(rows.rows.map((r) => r.mode)).toEqual(['people', 'rooms']);
    });
  });

  describe('list, map and hints', () => {
    it('the list narrows by area and rent, never widens', async () => {
      const all = DeckPage.parse((await get(woman, '/discover/list?mode=rooms&limit=50')).json());
      const narrow = DeckPage.parse(
        (await get(woman, '/discover/list?mode=rooms&limit=50&maxRentInr=15000')).json(),
      );
      // Other rooms in a shared local database may match too: check the rule, not the count.
      expect(narrow.data.map((c) => c.listing?.id)).toContain(cheapRoom);
      expect(narrow.data.map((c) => c.listing?.id)).not.toContain(baseRoom);
      expect(narrow.data.every((c) => c.listing!.rentPerPersonInr <= 15000)).toBe(true);
      expect(all.data.length).toBeGreaterThan(narrow.data.length);
      const elsewhere = DeckPage.parse(
        (await get(woman, `/discover/list?mode=rooms&areaId=${otherArea}`)).json(),
      );
      expect(elsewhere.data.every((c) => c.listing!.area.id === otherArea)).toBe(true);
      expect(elsewhere.data.map((c) => c.listing?.id)).not.toContain(cheapRoom);
      expect((await get(woman, '/discover/list?mode=people&areaId=1')).statusCode).toBe(422);
    });

    it('map pins are approximate and inside the box', async () => {
      const res = await get(woman, '/discover/map?mode=rooms&bbox=76.9,28.3,77.3,28.7');
      const pins = MapPins.parse(res.json()).pins;
      expect(pins.length).toBeGreaterThan(0);
      for (const p of pins) {
        expect(p).not.toHaveProperty('location_exact');
        expect(p.approxLocation.lng).toBeGreaterThanOrEqual(76.9);
      }
      expect(
        (await get(woman, '/discover/map?mode=rooms&bbox=77.3,28.3,76.9,28.7')).statusCode,
      ).toBe(422);
      expect(
        MapPins.parse((await get(woman, '/discover/map?mode=rooms&bbox=70,10,70.1,10.1')).json())
          .pins,
      ).toEqual([]);
    });

    it('empty hints count what a wider budget would bring', async () => {
      const tight = await member({ name: 'Diya', gender: 'female', budget: [10000, 16000] });
      const hints = EmptyHints.parse(
        (await get(tight, '/discover/empty-hints?mode=rooms')).json(),
      ).hints;
      expect(hints[0]).toMatchObject({ code: 'widen_budget', toMaxInr: 20000 });
      expect((hints[0] as { estimatedMore: number }).estimatedMore).toBeGreaterThan(0);
      // Counting never changes the member's own preferences.
      const prefs = await sql<{
        max: number;
      }>`select budget_max_inr as max from public.preferences where user_id = ${tight}`.execute(db);
      expect(prefs.rows[0]!.max).toBe(16000);
      const unverifiedHints = EmptyHints.parse(
        (await get(unverified, '/discover/empty-hints?mode=people')).json(),
      ).hints;
      expect(unverifiedHints.some((h) => h.code === 'verify_identity')).toBe(true);
    });

    it('with fewer than 3 areas, the hint counts what the nearest areas would bring', async () => {
      // The area nearest the rooms' area: adding areas reaches those rooms.
      const near = (
        await sql<{ id: number }>`select b.id from ref.areas a, ref.areas b
          where a.id = ${area} and b.id <> a.id and b.is_active
          order by extensions.st_distance(a.centroid, b.centroid) limit 1`.execute(db)
      ).rows[0]!.id;
      const faraway = await member({ name: 'Esha', gender: 'female', areaId: near });
      const hints = EmptyHints.parse(
        (await get(faraway, '/discover/empty-hints?mode=rooms')).json(),
      ).hints;
      const add = hints.find((h) => h.code === 'add_areas') as
        { code: 'add_areas'; estimatedMore: number } | undefined;
      expect(add?.estimatedMore).toBeGreaterThan(0);
      // Counting leaves the member's areas as they were.
      const areas = await sql<{ id: number }>`select area_id as id from public.preference_areas
        where user_id = ${faraway}`.execute(db);
      expect(areas.rows).toEqual([{ id: near }]);

      // With 3 areas already there is nothing to add.
      const full = await member({ name: 'Gita', gender: 'female', areaId: near });
      await sql`insert into public.preference_areas (user_id, area_id)
        select ${full}, id from ref.areas where id not in (${near}) and is_active order by id limit 2`.execute(
        db,
      );
      const fullHints = EmptyHints.parse(
        (await get(full, '/discover/empty-hints?mode=rooms')).json(),
      ).hints;
      expect(fullHints.some((h) => h.code === 'add_areas')).toBe(false);
    });
  });

  describe('flatmate preferences by link (founder decision 2026-11-30)', () => {
    it('a preference hides the profile by link too, both ways, except within an open match', async () => {
      const wantsWomen = await member({ name: 'Leela', gender: 'female', pref: 'female_only' });
      const viewerMan = await member({ name: 'Arjun', gender: 'male' });
      // She wants women flatmates: a man cannot open her profile by link.
      expect((await get(viewerMan, `/profiles/${wantsWomen}`)).statusCode).toBe(404);
      // A woman can.
      expect((await get(woman, `/profiles/${wantsWomen}`)).statusCode).toBe(200);
      // He wants male flatmates: he cannot open a woman's profile either.
      const wantsMen = await member({ name: 'Karan', gender: 'male', pref: 'male_only' });
      expect((await get(wantsMen, `/profiles/${woman}`)).statusCode).toBe(404);
      // An unverified member never fits a gender preference.
      expect((await get(unverified, `/profiles/${wantsWomen}`)).statusCode).toBe(404);
      // An open match keeps them visible to each other; a closed one does not.
      const [a, b] = viewerMan < wantsWomen ? [viewerMan, wantsWomen] : [wantsWomen, viewerMan];
      await sql`insert into public.matches (user_a, user_b, kind, score, breakdown)
        values (${a}, ${b}, 'person', 70, '{}')`.execute(db);
      expect((await get(viewerMan, `/profiles/${wantsWomen}`)).statusCode).toBe(200);
      await sql`update public.matches set status = 'closed', closed_at = now(), closed_reason = 'unmatched'
        where user_a = ${a} and user_b = ${b}`.execute(db);
      expect((await get(viewerMan, `/profiles/${wantsWomen}`)).statusCode).toBe(404);
    });

    it('a preference changed while a deck is cached applies at once', async () => {
      const viewerMan = await member({ name: 'Vikram', gender: 'male' });
      const changer = await member({ name: 'Sara', gender: 'female' });
      expect((await deck(viewerMan, 'people')).data.map((c) => c.person.id)).toContain(changer);
      await sql`update public.preferences set flatmate_gender_pref = 'female_only' where user_id = ${changer}`.execute(
        db,
      );
      expect((await deck(viewerMan, 'people')).data.map((c) => c.person.id)).not.toContain(changer);
    });
  });

  describe('card impressions (new-member boost)', () => {
    it('counts each viewer once for new members only; 50 viewers end the boost', async () => {
      const viewer = await member({ name: 'Ira', gender: 'female', areaId: otherArea });
      const fresh = await member({ name: 'Tara', gender: 'female', areaId: otherArea });
      const seen = await member({ name: 'Uma', gender: 'female', areaId: otherArea });
      const old = await member({ name: 'Veda', gender: 'female', areaId: otherArea });
      await sql`update public.profiles set created_at = now() - interval '30 days' where id = ${old}`.execute(
        db,
      );
      // Uma's card has already been shown to 50 other members.
      const others = Array.from({ length: 50 }, () => randomUUID());
      users.push(...others);
      await db.transaction().execute(async (tx) => {
        await sql`set local session_replication_role = replica`.execute(tx);
        for (const o of others) {
          await sql`insert into auth.users (id, aud, role) values (${o}, 'authenticated', 'authenticated')`.execute(
            tx,
          );
          await sql`insert into public.profiles (id, display_name, intent) values (${o}, 'Seen', 'need_room')`.execute(
            tx,
          );
        }
      });
      for (const o of others)
        await sql`insert into private.card_impressions (target_id, viewer_id) values (${seen}, ${o})`.execute(
          db,
        );

      const all: string[] = [];
      let cursor = '';
      for (;;) {
        const page = await deck(viewer, 'people', cursor ? `&cursor=${cursor}` : '');
        all.push(...page.data.map((c) => c.person.id));
        if (!page.page.nextCursor) break;
        cursor = encodeURIComponent(page.page.nextCursor);
      }
      expect(all).toEqual(expect.arrayContaining([fresh, seen, old]));
      // Same score; only Tara still has the boost.
      expect(all.indexOf(fresh)).toBeLessThan(all.indexOf(seen));

      const rows = async () =>
        (
          await sql<{ target_id: string }>`select target_id from private.card_impressions
            where viewer_id = ${viewer} order by target_id`.execute(db)
        ).rows.map((r) => r.target_id);
      const recorded = await rows();
      expect(recorded).toEqual(expect.arrayContaining([fresh, seen]));
      expect(recorded).not.toContain(old); // joined 30 days ago: not new, not counted
      // Seeing the deck again counts nobody twice.
      await deck(viewer, 'people');
      expect(await rows()).toEqual(recorded);
    });
  });

  describe('profile detail', () => {
    it('others see only approved photos; waiting and rejected ones stay hidden', async () => {
      const lena = await member({ name: 'Lena', gender: 'female', photos: 3 });
      await sql`update public.profile_photos set moderation_status =
          (case position when 0 then 'pending' when 1 then 'rejected' else 'approved' end)::public.moderation_status
         where user_id = ${lena}`.execute(db);
      const detail = ProfileDetail.parse((await get(woman, `/profiles/${lena}`)).json());
      expect(detail.profile.photos).toHaveLength(1);
    });

    it('with the room: every photo in order and the walkthrough video, only while it is live', async () => {
      const keys = [0, 1, 2].map(() => `${baseRoom}/${randomUUID()}.webp`);
      const videoKey = `${baseRoom}/${randomUUID()}.mp4`;
      await db.transaction().execute(async (tx) => {
        await sql`set local session_replication_role = replica`.execute(tx);
        for (const [i, key] of keys.entries())
          await sql`insert into public.listing_media (listing_id, kind, storage_bucket, storage_key, sha256, position)
            values (${baseRoom}, 'photo', 'listing-photos', ${key}, ${randomBytes(32)}, ${i})`.execute(
            tx,
          );
        await sql`insert into public.listing_media (listing_id, kind, storage_bucket, storage_key, sha256, position, duration_s, recorded_in_app, captured_at, integrity_verdict)
          values (${baseRoom}, 'walkthrough_video', 'r2-walkthroughs', ${videoKey}, ${randomBytes(32)}, 0, 45, true, now(), 'meets_device_integrity')`.execute(
          tx,
        );
      });
      const see = async (path: string) =>
        ProfileDetail.parse((await get(woman, `/profiles/${path}`)).json()).room;
      const shown = (await see(`${owner}?listing=${baseRoom}`))!;
      expect(shown.listing.id).toBe(baseRoom);
      expect(shown.photoUrls).toHaveLength(3);
      shown.photoUrls.forEach((u, i) => expect(decodeURIComponent(u)).toContain(keys[i]!));
      expect(decodeURIComponent(shown.videoUrl!)).toContain(videoKey);
      // Not asked for, someone else's room, or no longer live: no room.
      expect(await see(owner)).toBeUndefined();
      expect(await see(`${womenOnlyOwner}?listing=${baseRoom}`)).toBeUndefined();
      await sql`update public.listings set status = 'paused' where id = ${baseRoom}`.execute(db);
      expect(await see(`${owner}?listing=${baseRoom}`)).toBeUndefined();
      await db.transaction().execute(async (tx) => {
        await sql`set local session_replication_role = replica`.execute(tx);
        await sql`update public.listings set status = 'active' where id = ${baseRoom}`.execute(tx);
      });
    });

    it('a visible member with a Rishta report; blocked, paused, self and unknown are 404', async () => {
      const ok = await get(woman, `/profiles/${owner}`);
      expect(ok.statusCode).toBe(200);
      expect(ProfileDetail.parse(ok.json()).profile.displayName).toBe('Meera');
      expect((await get(woman, `/profiles/${woman}`)).statusCode).toBe(404);
      expect((await get(woman, `/profiles/${randomUUID()}`)).statusCode).toBe(404);
      const blocker = await member({ name: 'Anu', gender: 'female' });
      await sql`insert into public.blocks (blocker_id, blocked_id) values (${blocker}, ${woman})`.execute(
        db,
      );
      expect((await get(woman, `/profiles/${blocker}`)).statusCode).toBe(404);
      const paused = await member({ name: 'Lata', gender: 'female', paused: true });
      expect((await get(woman, `/profiles/${paused}`)).statusCode).toBe(404);
    });
  });
});

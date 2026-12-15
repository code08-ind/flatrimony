/**
 * Swipes and matches on Postgres through HTTP (T4.5; FR-DISC-06, 08, 09, 12; docs/05 §8.8): person
 * and room matches in either order, notifications, the daily like limit, re-swiping a pass after
 * 30 days, locked rooms, cards outside the caller's deck, super likes without Move Pass,
 * idempotency, two members liking each other at the same moment, and the likes-received count.
 * Members and live rooms are inserted with triggers off for that transaction. Skipped without
 * DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SwipeResponse } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgDiscoveryRepository } from '../../src/modules/discovery/repository.js';
import { pgPaymentsRepository } from '../../src/modules/payments/repository.js';
import { pgSwipeRepository } from '../../src/modules/discovery/swipes-repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('swipes and matches (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  let area: number;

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
        await sql`insert into public.profile_photos (user_id, storage_path, position)
          values (${id}, ${`${id}/${randomUUID()}.webp`}, ${i})`.execute(tx);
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

  const swipe = (viewer: string, body: object, key: string = randomUUID()) =>
    app.inject({
      method: 'POST',
      url: '/v1/swipes',
      headers: { authorization: `Bearer ${viewer}.t.t`, 'idempotency-key': key },
      payload: body,
    });
  const ok = async (viewer: string, body: object) => {
    const res = await swipe(viewer, body);
    expect(res.statusCode, res.body).toBe(200);
    return SwipeResponse.parse(res.json());
  };
  const notifications = async (userId: string) =>
    (
      await sql<{
        type: string;
        deep_link: string;
      }>`select type, deep_link from public.notifications where user_id = ${userId}`.execute(db)
    ).rows;

  beforeAll(async () => {
    db = createDatabase(url!);
    area = (await sql<{ id: number }>`select min(id) as id from ref.areas`.execute(db)).rows[0]!.id;
    app = await buildApp({
      env: loadEnv({ NODE_ENV: 'test' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      discoveryRepo: pgDiscoveryRepository(db),
      swipeRepo: pgSwipeRepository(db),
      paymentsRepo: pgPaymentsRepository(db),
    });
  });

  afterAll(async () => {
    await app?.close();
    await sql`update ref.app_config set value = '50' where key = 'daily_like_limit'`.execute(db);
    if (users.length) {
      await sql`delete from public.listings where owner_id in (${sql.join(users)})`.execute(db);
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await db.destroy();
  });

  it('two people who like each other match; both are notified', async () => {
    const a = await member({ name: 'Asha', gender: 'female' });
    const b = await member({ name: 'Bina', gender: 'female' });
    const first = await ok(a, { targetUserId: b, action: 'like' });
    expect(first).toEqual({ matched: false, remainingLikesToday: 49 });
    const second = await ok(b, { targetUserId: a, action: 'like' });
    expect(second.matched).toBe(true);
    expect(second.match).toMatchObject({ status: 'matched', listingId: null });
    expect(second.match!.rishta.score).toBe(100);
    const id = second.match!.id;
    for (const u of [a, b])
      expect(await notifications(u)).toEqual([
        { type: 'match.created', deep_link: `flatrimony://matches/${id}` },
      ]);
    const m = await sql<{ kind: string }>`select kind from public.matches where id = ${id}`.execute(
      db,
    );
    expect(m.rows[0]!.kind).toBe('person');
  });

  it('a room match, in either order: the seeker likes the room, the owner likes the seeker', async () => {
    const owner = await member({ name: 'Meera', intent: 'have_room', gender: 'female' });
    const flat = await room(owner);
    const seeker = await member({ name: 'Charu', gender: 'female' });
    expect(
      (await ok(seeker, { targetUserId: owner, listingId: flat, action: 'like' })).matched,
    ).toBe(false);
    const back = await ok(owner, { targetUserId: seeker, action: 'like' });
    expect(back.match).toMatchObject({ listingId: flat });

    // The other order: the owner likes first (a member who joined since the owner's deck was
    // built shows up on the next build).
    const seeker2 = await member({ name: 'Devi', gender: 'female' });
    await sql`delete from public.deck_cache where user_id = ${owner}`.execute(db);
    expect((await ok(owner, { targetUserId: seeker2, action: 'like' })).matched).toBe(false);
    const done = await ok(seeker2, { targetUserId: owner, listingId: flat, action: 'like' });
    expect(done.match).toMatchObject({ listingId: flat });
    const kinds = await sql<{
      kind: string;
    }>`select kind from public.matches where listing_id = ${flat}`.execute(db);
    expect(kinds.rows.map((r) => r.kind)).toEqual(['room', 'room']);
  });

  it('an owner\u2019s like completes a match for every room the seeker liked, in a stable order', async () => {
    const owner = await member({ name: 'Tanvi', intent: 'have_room', gender: 'female' });
    const flats = [await room(owner), await room(owner)].sort();
    const seeker = await member({ name: 'Usha', gender: 'female' });
    for (const flat of flats)
      await ok(seeker, { targetUserId: owner, listingId: flat, action: 'like' });
    const back = await ok(owner, { targetUserId: seeker, action: 'like' });
    expect(back.matches!.map((m) => m.listingId)).toEqual(flats);
    expect(back.match!.listingId).toBe(flats[0]);
    const n = await sql<{
      n: string;
    }>`select count(*) as n from public.notifications where user_id = ${seeker}`.execute(db);
    expect(Number(n.rows[0]!.n)).toBe(2);
  });

  it('a room paused after the deck was built cannot be liked (no match on a dead listing)', async () => {
    const owner = await member({ name: 'Vidya', intent: 'have_room', gender: 'female' });
    const flat = await room(owner);
    const seeker = await member({ name: 'Yashi', gender: 'female' });
    // The seeker's deck is built with the room in it, and the owner already liked the seeker.
    await app.inject({
      method: 'GET',
      url: '/v1/discover/deck?mode=rooms',
      headers: { authorization: `Bearer ${seeker}.t.t` },
    });
    await ok(owner, { targetUserId: seeker, action: 'like' });
    await sql`update public.listings set status = 'paused' where id = ${flat}`.execute(db);
    expect(
      (await swipe(seeker, { targetUserId: owner, listingId: flat, action: 'like' })).statusCode,
    ).toBe(404);
    const m = await sql<{
      n: string;
    }>`select count(*) as n from public.matches where listing_id = ${flat}`.execute(db);
    expect(Number(m.rows[0]!.n)).toBe(0);
  });

  it('a room whose week is over cannot be liked, even before the expiry job marks it', async () => {
    const owner = await member({ name: 'Kusum', intent: 'have_room', gender: 'female' });
    const flat = await room(owner);
    const seeker = await member({ name: 'Lavanya', gender: 'female' });
    await app.inject({
      method: 'GET',
      url: '/v1/discover/deck?mode=rooms',
      headers: { authorization: `Bearer ${seeker}.t.t` },
    });
    await sql`update public.listings set expires_at = now() - interval '1 hour' where id = ${flat}`.execute(
      db,
    );
    expect(
      (await swipe(seeker, { targetUserId: owner, listingId: flat, action: 'like' })).statusCode,
    ).toBe(404);
  });

  it('a pass answered again after 30 days can complete a match', async () => {
    const a = await member({ name: 'Zoya', gender: 'female' });
    const b = await member({ name: 'Amrita', gender: 'female' });
    await ok(a, { targetUserId: b, action: 'pass' });
    await ok(b, { targetUserId: a, action: 'like' });
    await sql`update public.swipes set created_at = now() - interval '31 days' where swiper_id = ${a} and target_id = ${b}`.execute(
      db,
    );
    await sql`delete from public.deck_cache where user_id = ${a}`.execute(db);
    expect((await ok(a, { targetUserId: b, action: 'like' })).matched).toBe(true);
  });

  it('answering an already-answered card again says so (409), whatever the key', async () => {
    const a = await member({ name: 'Bhavna', gender: 'female' });
    const b = await member({ name: 'Chitra', gender: 'female' });
    await ok(a, { targetUserId: b, action: 'like' });
    await sql`delete from public.deck_cache where user_id = ${a}`.execute(db);
    expect((await swipe(a, { targetUserId: b, action: 'pass' })).statusCode).toBe(409);
  });

  it('owners cannot swipe rooms; nobody swipes themselves or a card outside their deck', async () => {
    const owner = await member({ name: 'Neha', intent: 'have_room', gender: 'female' });
    const flat = await room(owner);
    const man = await member({ name: 'Rahul', gender: 'male' });
    const womenOnly = await member({ name: 'Kavya', category: 'women_only', gender: 'female' });
    const rich = await member({ name: 'Ira', gender: 'female', budget: [80000, 90000] });
    expect(
      (await swipe(owner, { targetUserId: owner, listingId: flat, action: 'like' })).statusCode,
    ).toBe(422);
    expect((await swipe(man, { targetUserId: man, action: 'like' })).statusCode).toBe(404);
    // Women-only (FR-SAFE-04) and a budget mismatch: not on his deck, so 404 (never "forbidden").
    expect((await swipe(man, { targetUserId: womenOnly, action: 'like' })).statusCode).toBe(404);
    expect((await swipe(man, { targetUserId: rich, action: 'like' })).statusCode).toBe(404);
    expect((await swipe(man, { targetUserId: randomUUID(), action: 'pass' })).statusCode).toBe(404);
    // A room named against the wrong owner.
    expect(
      (await swipe(man, { targetUserId: rich, listingId: flat, action: 'like' })).statusCode,
    ).toBe(404);
  });

  it('a like is final; a pass waits 30 days, then the card can be answered again', async () => {
    const a = await member({ name: 'Farah', gender: 'female' });
    const b = await member({ name: 'Gita', gender: 'female' });
    const c = await member({ name: 'Hema', gender: 'female' });
    await ok(a, { targetUserId: b, action: 'like' });
    const again = await swipe(a, { targetUserId: b, action: 'pass' });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('swipe.already_swiped');
    await ok(a, { targetUserId: c, action: 'pass' });
    expect((await swipe(a, { targetUserId: c, action: 'like' })).statusCode).toBe(409);
    await sql`update public.swipes set created_at = now() - interval '31 days' where swiper_id = ${a} and target_id = ${c}`.execute(
      db,
    );
    await sql`delete from public.deck_cache where user_id = ${a}`.execute(db);
    expect((await ok(a, { targetUserId: c, action: 'like' })).matched).toBe(false);
    const rows = await sql<{
      action: string;
    }>`select action from public.swipes where swiper_id = ${a} and target_id = ${c}`.execute(db);
    expect(rows.rows).toEqual([{ action: 'like' }]); // the same row, updated
  });

  it('the daily like limit (remote config); passes never count', async () => {
    await sql`update ref.app_config set value = '2' where key = 'daily_like_limit'`.execute(db);
    try {
      const a = await member({ name: 'Jaya', gender: 'female' });
      const others = [];
      for (const name of ['Kiran', 'Lata', 'Mala', 'Nila'])
        others.push(await member({ name, gender: 'female' }));
      expect((await ok(a, { targetUserId: others[0], action: 'like' })).remainingLikesToday).toBe(
        1,
      );
      expect((await ok(a, { targetUserId: others[1], action: 'like' })).remainingLikesToday).toBe(
        0,
      );
      const over = await swipe(a, { targetUserId: others[2], action: 'like' });
      expect(over.statusCode).toBe(403);
      expect(over.json().code).toBe('swipe.daily_limit_reached');
      expect((await ok(a, { targetUserId: others[3], action: 'pass' })).remainingLikesToday).toBe(
        0,
      );

      // Two likes at the same moment for the last like of the day: exactly one gets it.
      const b = await member({ name: 'Ojasvi', gender: 'female' });
      const targets = [
        await member({ name: 'Prachi', gender: 'female' }),
        await member({ name: 'Ruhi', gender: 'female' }),
      ];
      const smita = await member({ name: 'Smita', gender: 'female' });
      await ok(b, { targetUserId: targets[0], action: 'pass' });
      await sql`update public.swipes set created_at = now() - interval '31 days' where swiper_id = ${b}`.execute(
        db,
      );
      await ok(b, { targetUserId: smita, action: 'like' });
      await sql`delete from public.deck_cache where user_id = ${b}`.execute(db);
      const codes = (
        await Promise.all(targets.map((t) => swipe(b, { targetUserId: t, action: 'like' })))
      ).map((r) => r.statusCode);
      expect(codes.sort()).toEqual([200, 403]);
    } finally {
      // Back to the seeded value (migration 0003).
      await sql`update ref.app_config set value = '50' where key = 'daily_like_limit'`.execute(db);
    }
  });

  it('a locked room needs verification to like; passing is fine (FR-DISC-12)', async () => {
    const owner = await member({ name: 'Ojas', intent: 'have_room', gender: 'female' });
    const flat = await room(owner, { gender: 'female_only' });
    const unverified = await member({ name: 'Puja' });
    const res = await swipe(unverified, { targetUserId: owner, listingId: flat, action: 'like' });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('verification.required');
    expect(
      (await ok(unverified, { targetUserId: owner, listingId: flat, action: 'pass' })).matched,
    ).toBe(false);
  });

  it('super likes (and notes) need Move Pass', async () => {
    const a = await member({ name: 'Rani', gender: 'female' });
    const b = await member({ name: 'Sita', gender: 'female' });
    for (const body of [
      { targetUserId: b, action: 'super_like' },
      { targetUserId: b, action: 'like', note: 'Hi!' },
    ]) {
      const res = await swipe(a, body);
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('entitlement.required');
    }
  });

  it('Move Pass: see who liked you, and undo the last swipe (not one that made a match)', async () => {
    const a = await member({ name: 'Rani', gender: 'female' });
    const b = await member({ name: 'Sita', gender: 'female' });
    const c = await member({ name: 'Tara', gender: 'female' });
    const d = await member({ name: 'Uma', gender: 'female' });
    const call = (user: string, method: 'GET' | 'POST', url: string) =>
      app.inject({ method, url, headers: { authorization: `Bearer ${user}.t.t` } });
    // Without Move Pass: neither.
    expect((await call(a, 'GET', '/v1/likes/received')).json().code).toBe('entitlement.required');
    expect((await call(a, 'POST', '/v1/swipes/rewind')).json().code).toBe('entitlement.required');
    await sql`insert into public.purchases (user_id, product, amount_paise, provider, provider_order_id,
        provider_payment_id, status, valid_from, valid_until, idempotency_key)
      values (${a}, 'move_pass_30d', 9900, 'mock', ${`order_${randomUUID()}`}, ${`pay_${randomUUID()}`},
        'paid', now(), now() + interval '30 days', ${randomUUID()})`.execute(db);
    try {
      await ok(b, { targetUserId: a, action: 'like' });
      const liked = (await call(a, 'GET', '/v1/likes/received')).json().data as {
        person: { id: string; displayName: string };
        superLike: boolean;
      }[];
      expect(liked.map((l) => [l.person.displayName, l.superLike])).toEqual([['Sita', false]]);

      // A pass on Tara, undone: the swipe is gone and she can be answered again.
      await ok(a, { targetUserId: c, action: 'pass' });
      const undone = await call(a, 'POST', '/v1/swipes/rewind');
      expect(undone.json()).toEqual({ targetUserId: c, listingId: null, action: 'pass' });
      const left =
        await sql`select 1 from public.swipes where swiper_id = ${a} and target_id = ${c}`.execute(
          db,
        );
      expect(left.rows).toHaveLength(0);
      // Liking Sita back made a match: that like stays.
      expect((await ok(a, { targetUserId: b, action: 'like' })).matched).toBe(true);
      expect((await call(a, 'POST', '/v1/swipes/rewind')).json().code).toBe(
        'swipe.nothing_to_rewind',
      );
      // Older than 10 minutes: nothing to undo either.
      await ok(a, { targetUserId: d, action: 'pass' });
      await sql`update public.swipes set created_at = now() - interval '11 minutes'
        where swiper_id = ${a} and target_id = ${d}`.execute(db);
      expect((await call(a, 'POST', '/v1/swipes/rewind')).statusCode).toBe(409);
    } finally {
      await sql`delete from public.purchases where user_id = ${a}`.execute(db);
    }
  });

  it('with Move Pass: a super like with a note (contact details hidden), past the daily limit', async () => {
    const a = await member({ name: 'Rani', gender: 'female' });
    const b = await member({ name: 'Sita', gender: 'female' });
    const c = await member({ name: 'Tara', gender: 'female' });
    // A paid Move Pass, as a verified webhook leaves it.
    await sql`insert into public.purchases (user_id, product, amount_paise, provider, provider_order_id,
        provider_payment_id, status, valid_from, valid_until, idempotency_key)
      values (${a}, 'move_pass_30d', 9900, 'mock', ${`order_${randomUUID()}`}, ${`pay_${randomUUID()}`},
        'paid', now(), now() + interval '30 days', ${randomUUID()})`.execute(db);
    await sql`update ref.app_config set value = '1' where key = 'daily_like_limit'`.execute(db);
    try {
      const res = await swipe(a, {
        targetUserId: b,
        action: 'super_like',
        note: 'Call me on 9876543210!',
      });
      expect(res.statusCode, res.body).toBe(200);
      const row = await sql<{
        action: string;
        note: string;
      }>`select action::text, note from public.swipes
        where swiper_id = ${a} and target_id = ${b}`.execute(db);
      expect(row.rows[0]!.action).toBe('super_like');
      expect(row.rows[0]!.note).not.toContain('9876543210');
      // Over the limit of one like a day: Move Pass has none.
      expect((await swipe(a, { targetUserId: c, action: 'like' })).statusCode).toBe(200);
    } finally {
      await sql`update ref.app_config set value = '50' where key = 'daily_like_limit'`.execute(db);
      await sql`delete from public.purchases where user_id = ${a}`.execute(db);
    }
  });

  it('a repeated request (same Idempotency-Key) answers the same, once', async () => {
    const a = await member({ name: 'Tara', gender: 'female' });
    const b = await member({ name: 'Uma', gender: 'female' });
    const key = randomUUID();
    const first = await swipe(a, { targetUserId: b, action: 'like' }, key);
    const second = await swipe(a, { targetUserId: b, action: 'like' }, key);
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect((await swipe(a, { targetUserId: b, action: 'like' })).statusCode).toBe(409); // a new key
    expect((await swipe(a, { targetUserId: b, action: 'like' }, 'not-a-uuid')).statusCode).toBe(
      422,
    );
  });

  it('two members liking each other at the same moment make exactly one match', async () => {
    const a = await member({ name: 'Vani', gender: 'female' });
    const b = await member({ name: 'Wamika', gender: 'female' });
    const [x, y] = await Promise.all([
      ok(a, { targetUserId: b, action: 'like' }),
      ok(b, { targetUserId: a, action: 'like' }),
    ]);
    expect([x.matched, y.matched].filter(Boolean)).toHaveLength(1);
    const n = await sql<{ n: string }>`select count(*) as n from public.matches
      where user_a = least(${a}::uuid, ${b}::uuid) and user_b = greatest(${a}::uuid, ${b}::uuid)`.execute(
      db,
    );
    expect(Number(n.rows[0]!.n)).toBe(1);
  });

  it('a like-back racing an account deletion never opens a match with the deleted account', async () => {
    const a = await member({ name: 'Yamini', gender: 'female' });
    const b = await member({ name: 'Zoya', gender: 'female' });
    await ok(b, { targetUserId: a, action: 'like' });
    // Zoya's deletion is under way (it holds her profile, as the deletion does) when Yamini likes back.
    const deleting = new pg.Client({ connectionString: url });
    await deleting.connect();
    try {
      await deleting.query('begin');
      await deleting.query('select id from public.profiles where id = $1 for update', [b]);
      await deleting.query('update public.profiles set deleted_at = now() where id = $1', [b]);
      const likeBack = swipe(a, { targetUserId: b, action: 'like' });
      await new Promise((r) => setTimeout(r, 300));
      await deleting.query('commit');
      const res = await likeBack;
      expect(res.statusCode, res.body).toBe(404);
    } finally {
      await deleting.end();
    }
    const n = await sql<{ n: number }>`select count(*)::int as n from public.matches
      where ${a}::uuid in (user_a, user_b) and ${b}::uuid in (user_a, user_b)`.execute(db);
    expect(n.rows[0]!.n).toBe(0);
  });

  it('counts likes waiting for an answer', async () => {
    const me = await member({ name: 'Yamini', gender: 'female' });
    const fans = [
      await member({ name: 'Zara', gender: 'female' }),
      await member({ name: 'Anu', gender: 'female' }),
    ];
    for (const f of fans) await ok(f, { targetUserId: me, action: 'like' });
    const count = async () =>
      (
        await app.inject({
          method: 'GET',
          url: '/v1/likes/received/count',
          headers: { authorization: `Bearer ${me}.t.t` },
        })
      ).json();
    expect(await count()).toEqual({ count: 2 });
    await ok(me, { targetUserId: fans[0], action: 'pass' });
    expect(await count()).toEqual({ count: 1 });
  });
});

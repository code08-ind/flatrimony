/**
 * Discovery reads (T4.4; docs/05 §8.7, docs/04 §10): the viewer's own context, the candidate
 * functions of migration 0017, and what the cards show of other members and their rooms. Only
 * public parts are selected: never a phone, an exact pin, an address or identity data.
 */
import { sql } from 'kysely';
import type {
  Badge,
  Category,
  DiscoveryMode,
  ImportanceMap,
  Intent,
  Lifestyle,
  LifestyleAttribute,
  ListingRules,
  VerifiedGender,
} from '@flatrimony/shared';
import type { ScenarioValue } from '@flatrimony/matching';
import type { Database } from '../../lib/db.js';
import { pgReviewsRepository } from '../stays/reviews-repository.js';

export interface MemberFacts {
  id: string;
  displayName: string;
  dateOfBirth: string | null;
  intent: Intent;
  category: Category;
  bio: string | null;
  languages: string[];
  isIdentityVerified: boolean;
  verifiedGender: VerifiedGender | null;
  hasWorkBadge: boolean;
  hasCollegeBadge: boolean;
  hasSelfieBadge: boolean;
  /** FR-PRIV-04: other members see no age. */
  hideAge?: boolean;
  /** FR-PASS-05: stays the member lived in (confirmed by everyone) and has left. */
  pastStays?: number;
  /** FR-PASS-05: habits past flatmates confirmed in revealed rounds, by distinct flatmate. */
  habitConfirmations?: { tagId: string; labelEn: string; labelHi: string; confirmedBy: number }[];
  /** FR-PASS-05: whether references (revealed, not removed) exist. */
  hasReferences?: boolean;
  createdAt: Date;
  lastActiveAt: Date;
  lifestyle: Lifestyle;
  importance: ImportanceMap;
  scenarios: ScenarioValue[];
  budget: { minInr: number; maxInr: number };
  /** Who they want to live with (FR-DISC-02: checked both ways, on verified genders only). */
  flatmateGenderPref: 'any' | 'female_only' | 'male_only';
  moveInFrom: string;
  photos: { id: string; storagePath: string }[];
}

export interface ViewerFacts extends MemberFacts {
  isPaused: boolean;
  suspended: boolean;
  hasCommuteZone: boolean;
  areaIds: number[];
  moveInTo: string;
}

export interface RoomFacts {
  id: string;
  ownerId: string;
  title: string;
  area: { id: number; slug: string; nameEn: string; nameHi: string };
  approxLocation: { lat: number; lng: number };
  bhk: number;
  roomType: 'private' | 'shared';
  furnishing: 'unfurnished' | 'semi_furnished' | 'furnished';
  availableFrom: string;
  minLeaseMonths: number;
  totalFlatmates: number;
  currentFlatmates: number;
  rentPerPersonInr: number;
  depositPerPersonInr: number;
  recurringPerPersonInr: number;
  rules: ListingRules;
  coverPhotoKey: string | null;
  hasWalkthroughVideo: boolean;
  lastConfirmedAt: Date | null;
}

export interface Candidate {
  targetId: string;
  listingId: string | null;
  locked: boolean;
  /** A paid listing boost is running (FR-PAY-01). */
  boosted?: boolean;
}

export interface CachedDeck {
  paramsHash: string;
  computedAt: Date;
  items: { targetId: string; listingId: string | null; score: number; locked: boolean }[];
}

export interface DiscoveryRepository {
  viewer(userId: string): Promise<ViewerFacts | null>;
  candidates(viewerId: string, mode: DiscoveryMode): Promise<Candidate[]>;
  members(ids: readonly string[]): Promise<Map<string, MemberFacts>>;
  rooms(ids: readonly string[]): Promise<Map<string, RoomFacts>>;
  /** A room's photos in the owner's order, and its walkthrough video (optional for tests). */
  roomMedia?(listingId: string): Promise<{ photoKeys: string[]; videoKey: string | null }>;
  /** Of these cards, the ones the viewer has swiped since the deck was built (hidden at once). */
  swipedSince(
    viewerId: string,
    cards: readonly { targetId: string; listingId: string | null }[],
  ): Promise<Set<string>>;
  /**
   * Of these members, the ones the viewer may not see right now: deleted, paused or suspended,
   * blocked either way, or women-only when the viewer is not a DigiLocker-verified woman (or the
   * member is not one yet). Checked on every read of a cached deck (cards and map pins alike).
   */
  unavailable(
    viewer: { id: string; gender: 'female' | 'male' | 'transgender' | null; pref: string },
    targetIds: readonly string[],
  ): Promise<Set<string>>;
  /** Whether either member blocked the other. */
  blockedEitherWay(a: string, b: string): Promise<boolean>;
  /** Paused or suspended: hidden from discovery and from profile links (except their matches). */
  isHidden(userId: string): Promise<boolean>;
  /** Whether the two share a match (a paused member stays visible to their matches). */
  shareMatch(a: string, b: string): Promise<boolean>;
  /** References a member received (revealed, not removed; FR-PASS-05). */
  references?(userId: string): Promise<{ id: string; body: string; writtenOn: string }[]>;
  cachedDeck(viewerId: string, mode: DiscoveryMode): Promise<CachedDeck | null>;
  saveDeck(viewerId: string, mode: DiscoveryMode, deck: CachedDeck): Promise<void>;
  /**
   * How many different members have been shown each of these members' cards (migration 0051).
   * Members missing from the map have none recorded.
   */
  impressions(ids: readonly string[]): Promise<Map<string, number>>;
  /**
   * The viewer was shown these members' cards: recorded once per viewer, and only for members who
   * joined in the last `newDays` days (the new-member boost's window).
   */
  recordImpressions(viewerId: string, ids: readonly string[], newDays: number): Promise<void>;
  /** A cheap fingerprint of what the deck depends on (preferences, habits, verification). */
  deckParams(viewerId: string): Promise<string | null>;
  /**
   * How many candidates the viewer would have with a changed preference (FR-DISC-11): the change is
   * made inside a transaction, counted with the same candidate functions, and rolled back.
   */
  countIf(
    viewerId: string,
    mode: DiscoveryMode,
    change: { budgetMaxInr?: number; moveInTo?: string; nearestAreas?: true },
  ): Promise<number>;
}

/** How many areas a member may choose (trigger preference_areas_max, migration 0004). */
export const MAX_PREFERENCE_AREAS = 3;

class Rollback extends Error {
  constructor(readonly count: number) {
    super('rollback');
  }
}

const cardKey = (c: { targetId: string; listingId: string | null }) =>
  `${c.targetId}|${c.listingId ?? ''}`;
export { cardKey };

type LifestyleRow = {
  bedtime: string;
  wake_time: string;
  cleaning: Lifestyle['cleaning'];
  smoking: Lifestyle['smoking'];
  pets: Lifestyle['pets'];
  food: Lifestyle['food'];
  cooks_at_home: boolean | null;
  drinking: Lifestyle['drinking'] | null;
  guests: Lifestyle['guests'] | null;
  parties: Lifestyle['parties'] | null;
  work_mode: Lifestyle['workMode'] | null;
};
const hhmm = (t: string) => t.slice(0, 5);
const toLifestyle = (r: LifestyleRow): Lifestyle => ({
  bedtime: hhmm(r.bedtime),
  wakeTime: hhmm(r.wake_time),
  cleaning: r.cleaning,
  smoking: r.smoking,
  pets: r.pets,
  food: r.food,
  ...(r.cooks_at_home === null ? {} : { cooksAtHome: r.cooks_at_home }),
  ...(r.drinking ? { drinking: r.drinking } : {}),
  ...(r.guests ? { guests: r.guests } : {}),
  ...(r.parties ? { parties: r.parties } : {}),
  ...(r.work_mode ? { workMode: r.work_mode } : {}),
});
const isoDate = (d: Date | string) =>
  typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);

export function pgDiscoveryRepository(db: Database): DiscoveryRepository {
  async function members(ids: readonly string[]): Promise<Map<string, MemberFacts>> {
    const out = new Map<string, MemberFacts>();
    if (ids.length === 0) return out;
    const list = [...new Set(ids)];
    const [profiles, importance, scenarios, photos, stays, habits, refs] = await Promise.all([
      db
        .selectFrom('profiles as p')
        .innerJoin('lifestyle as l', 'l.user_id', 'p.id')
        .innerJoin('preferences as pr', 'pr.user_id', 'p.id')
        .select([
          'p.id',
          'p.display_name',
          sql<string | null>`p.date_of_birth::text`.as('date_of_birth'),
          'p.intent',
          'p.category',
          'p.bio',
          'p.languages',
          'p.is_identity_verified',
          'p.verified_gender',
          'p.has_work_badge',
          'p.has_college_badge',
          'p.has_selfie_badge',
          'p.hide_age',
          'p.created_at',
          'p.last_active_at',
          sql<string>`l.bedtime::text`.as('bedtime'),
          sql<string>`l.wake_time::text`.as('wake_time'),
          'l.cleaning',
          'l.smoking',
          'l.pets',
          'l.food',
          'l.cooks_at_home',
          'l.drinking',
          'l.guests',
          'l.parties',
          'l.work_mode',
          'pr.budget_min_inr',
          'pr.budget_max_inr',
          'pr.flatmate_gender_pref',
          sql<string>`pr.move_in_from::text`.as('move_in_from'),
        ])
        .where('p.id', 'in', list)
        .where('p.deleted_at', 'is', null)
        .execute(),
      db
        .selectFrom('lifestyle_importance')
        .select(['user_id', 'attribute', 'importance'])
        .where('user_id', 'in', list)
        .execute(),
      sql<{ user_id: string; attribute: LifestyleAttribute; value: number }>`
        select sa.user_id, q.attribute, (opt ->> 'value')::float8 as value
          from public.scenario_answers sa
          join ref.scenario_questions q on q.id = sa.question_id
          cross join lateral jsonb_array_elements(q.options) opt
         where sa.user_id in (${sql.join(list)}) and opt ->> 'id' = sa.option_id`.execute(db),
      db
        .selectFrom('profile_photos')
        .select(['id', 'user_id', 'storage_path'])
        .where('user_id', 'in', list)
        // Only photos the automatic check or a moderator approved (FR-BIO-07): the app tells members
        // that new photos are checked before others see them.
        .where('moderation_status', '=', 'approved')
        .orderBy('position')
        .execute(),
      sql<{ user_id: string; n: number }>`
        select sm.user_id, count(*)::int as n
          from public.stay_members sm join public.stays s on s.id = sm.stay_id
         where sm.user_id in (${sql.join(list)}) and sm.left_on is not null
           and s.activated_at is not null
         group by sm.user_id`.execute(db),
      sql<{ user_id: string; tag_id: string; label_en: string; label_hi: string; n: number }>`
        select hc.to_user as user_id, hc.tag_id, t.label_en, t.label_hi,
               count(distinct hc.from_user)::int as n
          from public.habit_confirmations hc
          join public.review_rounds rr on rr.id = hc.round_id and rr.revealed_at is not null
          join ref.habit_tags t on t.id = hc.tag_id and t.is_active
         where hc.to_user in (${sql.join(list)}) and hc.verdict = 'confirmed' and not hc.is_hidden
         group by hc.to_user, hc.tag_id, t.label_en, t.label_hi, t.sort_order
         order by t.sort_order, hc.tag_id`.execute(db),
      sql<{ user_id: string }>`
        select distinct fr.to_user as user_id
          from public.flatmate_references fr
          join public.review_rounds rr on rr.id = fr.round_id and rr.revealed_at is not null
         where fr.to_user in (${sql.join(list)}) and fr.moderation_status <> 'rejected'`.execute(
        db,
      ),
    ]);
    for (const p of profiles) {
      out.set(p.id, {
        id: p.id,
        displayName: p.display_name,
        dateOfBirth: p.date_of_birth,
        intent: p.intent,
        category: p.category,
        bio: p.bio,
        languages: p.languages,
        isIdentityVerified: p.is_identity_verified,
        verifiedGender: p.verified_gender,
        hasWorkBadge: p.has_work_badge,
        hasCollegeBadge: p.has_college_badge,
        hasSelfieBadge: p.has_selfie_badge,
        hideAge: p.hide_age,
        createdAt: new Date(p.created_at),
        lastActiveAt: new Date(p.last_active_at),
        lifestyle: toLifestyle(p as unknown as LifestyleRow),
        importance: {},
        scenarios: [],
        budget: { minInr: p.budget_min_inr, maxInr: p.budget_max_inr },
        flatmateGenderPref: p.flatmate_gender_pref,
        moveInFrom: p.move_in_from,
        photos: [],
      });
    }
    for (const i of importance) {
      const m = out.get(i.user_id);
      if (m) m.importance[i.attribute] = i.importance;
    }
    for (const s of scenarios.rows)
      out.get(s.user_id)?.scenarios.push({ attribute: s.attribute, value: s.value });
    for (const ph of photos)
      out.get(ph.user_id)?.photos.push({ id: ph.id, storagePath: ph.storage_path });
    for (const st of stays.rows) {
      const m = out.get(st.user_id);
      if (m) m.pastStays = st.n;
    }
    for (const h of habits.rows) {
      const m = out.get(h.user_id);
      if (m)
        (m.habitConfirmations ??= []).push({
          tagId: h.tag_id,
          labelEn: h.label_en,
          labelHi: h.label_hi,
          confirmedBy: h.n,
        });
    }
    for (const r of refs.rows) {
      const m = out.get(r.user_id);
      if (m) m.hasReferences = true;
    }
    return out;
  }

  return {
    async viewer(userId) {
      const base = (await members([userId])).get(userId);
      if (!base) return null;
      const extra = await db
        .selectFrom('profiles as p')
        .innerJoin('preferences as pr', 'pr.user_id', 'p.id')
        .select([
          'p.is_paused',
          sql<boolean>`coalesce(p.suspended_until > now(), false)`.as('suspended'),
          sql<string>`pr.move_in_to::text`.as('move_in_to'),
          sql<boolean>`exists (select 1 from public.commute_zones cz where cz.user_id = p.id)`.as(
            'has_zone',
          ),
          sql<
            number[]
          >`coalesce((select array_agg(pa.area_id::int) from public.preference_areas pa where pa.user_id = p.id), '{}')`.as(
            'area_ids',
          ),
        ])
        .where('p.id', '=', userId)
        .executeTakeFirstOrThrow();
      return {
        ...base,
        isPaused: extra.is_paused,
        suspended: extra.suspended,
        hasCommuteZone: extra.has_zone,
        areaIds: extra.area_ids,
        moveInTo: extra.move_in_to,
      };
    },

    async candidates(viewerId, mode) {
      if (mode === 'rooms') {
        const { rows } = await sql<{
          listing_id: string;
          target_id: string;
          is_locked: boolean;
          boosted: boolean;
        }>`
          select d.listing_id, d.target_id, d.is_locked,
                 coalesce(l.boost_until > now(), false) as boosted
            from private.discovery_rooms(${viewerId}, 300) d
            left join public.listings l on l.id = d.listing_id`.execute(db);
        // A paid boost (FR-PAY-01) raises a room among similar scores; filters already ran.
        return rows.map((r) => ({
          targetId: r.target_id,
          listingId: r.listing_id,
          locked: r.is_locked,
          ...(r.boosted ? { boosted: true } : {}),
        }));
      }
      // Move Pass holders get priority in the deck (FR-PAY-01), among similar scores only.
      const { rows } = await sql<{ target_id: string; boosted: boolean }>`
        select d.target_id,
               exists (select 1 from public.purchases pu where pu.user_id = d.target_id
                         and pu.product = 'move_pass_30d' and pu.status = 'paid'
                         and pu.valid_until > now()) as boosted
          from private.discovery_people(${viewerId}, 300) d`.execute(db);
      return rows.map((r) => ({
        targetId: r.target_id,
        listingId: null,
        locked: false,
        ...(r.boosted ? { boosted: true } : {}),
      }));
    },

    members,

    async rooms(ids) {
      const out = new Map<string, RoomFacts>();
      if (ids.length === 0) return out;
      const rows = await db
        .selectFrom('listings as l')
        .innerJoin('listing_rules as r', 'r.listing_id', 'l.id')
        .innerJoin('listing_costs as c', 'c.listing_id', 'l.id')
        .innerJoin('ref.areas as a', 'a.id', 'l.area_id')
        .select([
          'l.id',
          'l.owner_id',
          'l.title',
          'a.id as area_id',
          'a.slug as area_slug',
          'a.name_en',
          'a.name_hi',
          sql<number>`extensions.st_y(l.location_public::extensions.geometry)`.as('lat'),
          sql<number>`extensions.st_x(l.location_public::extensions.geometry)`.as('lng'),
          'l.bhk',
          'l.room_type',
          'l.furnishing',
          sql<string>`l.available_from::text`.as('available_from'),
          'l.min_lease_months',
          'l.total_flatmates',
          'l.current_flatmates',
          'l.rent_per_person_inr',
          'l.deposit_per_person_inr',
          'c.recurring_costs_per_person_inr',
          'r.bachelors_allowed',
          'r.food_rule',
          'r.guests_rule',
          'r.pets_allowed',
          'r.smoking_allowed',
          'r.gender_rule',
          'l.last_confirmed_at',
          sql<string | null>`(select m.storage_key from public.listing_media m
              where m.listing_id = l.id and m.kind = 'photo' and m.moderation_status <> 'rejected'
              order by m.position limit 1)`.as('cover_key'),
          sql<boolean>`exists (select 1 from public.listing_media m
              where m.listing_id = l.id and m.kind = 'walkthrough_video' and m.moderation_status <> 'rejected')`.as(
            'has_video',
          ),
        ])
        .where('l.id', 'in', [...new Set(ids)])
        .where('l.status', '=', 'active')
        .where('l.deleted_at', 'is', null)
        // A room whose week is over is not shown, even before the expiry job marks it.
        .where(sql<boolean>`coalesce(l.expires_at > now(), true)`)
        .execute();
      for (const r of rows)
        out.set(r.id, {
          id: r.id,
          ownerId: r.owner_id,
          title: r.title,
          area: { id: r.area_id, slug: r.area_slug, nameEn: r.name_en, nameHi: r.name_hi },
          approxLocation: { lat: Number(r.lat), lng: Number(r.lng) },
          bhk: r.bhk,
          roomType: r.room_type,
          furnishing: r.furnishing,
          availableFrom: isoDate(r.available_from),
          minLeaseMonths: r.min_lease_months,
          totalFlatmates: r.total_flatmates,
          currentFlatmates: r.current_flatmates,
          rentPerPersonInr: r.rent_per_person_inr,
          depositPerPersonInr: r.deposit_per_person_inr,
          recurringPerPersonInr: r.recurring_costs_per_person_inr ?? 0,
          rules: {
            bachelorsAllowed: r.bachelors_allowed,
            foodRule: r.food_rule,
            guestsRule: r.guests_rule,
            petsAllowed: r.pets_allowed,
            smokingAllowed: r.smoking_allowed,
            genderRule: r.gender_rule,
          },
          coverPhotoKey: r.cover_key,
          hasWalkthroughVideo: r.has_video,
          lastConfirmedAt: r.last_confirmed_at ? new Date(r.last_confirmed_at) : null,
        });
      return out;
    },

    async roomMedia(listingId) {
      const { rows } = await sql<{ kind: 'photo' | 'walkthrough_video'; storage_key: string }>`
        select kind::text as kind, storage_key from public.listing_media
         where listing_id = ${listingId} and moderation_status <> 'rejected'
         order by position`.execute(db);
      return {
        photoKeys: rows.filter((m) => m.kind === 'photo').map((m) => m.storage_key),
        videoKey: rows.find((m) => m.kind === 'walkthrough_video')?.storage_key ?? null,
      };
    },

    async swipedSince(viewerId, cards) {
      if (cards.length === 0) return new Set();
      const targets = [...new Set(cards.map((c) => c.targetId))];
      const rows = await db
        .selectFrom('swipes')
        .select(['target_id', 'listing_id'])
        .where('swiper_id', '=', viewerId)
        .where('target_id', 'in', targets)
        .where((eb) =>
          eb.or([
            eb('action', '<>', 'pass'),
            eb('created_at', '>', sql<Date>`now() - interval '30 days'`),
          ]),
        )
        .execute();
      return new Set(rows.map((r) => cardKey({ targetId: r.target_id, listingId: r.listing_id })));
    },

    async unavailable(viewer, targetIds) {
      if (targetIds.length === 0) return new Set();
      const list = [...new Set(targetIds)];
      const viewerId = viewer.id;
      const vGender = viewer.gender;
      const { rows } = await sql<{ id: string }>`
        select p.id from public.profiles p
          left join public.preferences pr on pr.user_id = p.id
         where p.id in (${sql.join(list)})
           and (p.deleted_at is not null or p.is_paused
                or coalesce(p.suspended_until > now(), false)
                or (p.category = 'women_only'
                    and not (${vGender === 'female'} and p.is_identity_verified and p.verified_gender = 'female'))
                -- flatmate preferences both ways (DigiLocker-verified genders only)
                or (${viewer.pref} = 'female_only' and not (p.is_identity_verified and p.verified_gender = 'female'))
                or (${viewer.pref} = 'male_only' and not (p.is_identity_verified and p.verified_gender = 'male'))
                or (pr.flatmate_gender_pref = 'female_only' and ${vGender}::text is distinct from 'female')
                or (pr.flatmate_gender_pref = 'male_only' and ${vGender}::text is distinct from 'male')
                or exists (select 1 from public.blocks b
                            where (b.blocker_id = ${viewerId} and b.blocked_id = p.id)
                               or (b.blocker_id = p.id and b.blocked_id = ${viewerId}))
                -- Play review accounts and real members never see each other (0035)
                or not private.same_review_world(${viewerId}, p.id))
        union
        select t.id from unnest(${sql.val(list)}::uuid[]) as t(id)
         where not exists (select 1 from public.profiles p where p.id = t.id)`.execute(db);
      return new Set(rows.map((r) => r.id));
    },

    async blockedEitherWay(a, b) {
      const row = await db
        .selectFrom('blocks')
        .select('blocker_id')
        .where((eb) =>
          eb.or([
            eb.and([eb('blocker_id', '=', a), eb('blocked_id', '=', b)]),
            eb.and([eb('blocker_id', '=', b), eb('blocked_id', '=', a)]),
          ]),
        )
        .executeTakeFirst();
      return !!row;
    },

    async isHidden(userId) {
      const row = await db
        .selectFrom('profiles')
        .select(sql<boolean>`is_paused or coalesce(suspended_until > now(), false)`.as('hidden'))
        .where('id', '=', userId)
        .executeTakeFirst();
      return row?.hidden ?? true;
    },

    references: (userId) => pgReviewsRepository(db).references(userId),

    async shareMatch(a, b) {
      const [x, y] = a < b ? [a, b] : [b, a];
      const row = await db
        .selectFrom('matches')
        .select('id')
        .where('user_a', '=', x)
        .where('user_b', '=', y)
        // Only an open match keeps a paused or suspended member visible.
        .where('status', '<>', 'closed')
        .executeTakeFirst();
      return !!row;
    },

    async cachedDeck(viewerId, mode) {
      const row = await db
        .selectFrom('deck_cache')
        .select(['params_hash', 'computed_at', 'items'])
        .where('user_id', '=', viewerId)
        .where('mode', '=', mode)
        .executeTakeFirst();
      return row
        ? {
            paramsHash: row.params_hash,
            computedAt: new Date(row.computed_at),
            items: row.items as CachedDeck['items'],
          }
        : null;
    },

    async saveDeck(viewerId, mode, deck) {
      // One cached deck per member and mode (migration 0018).
      await db
        .insertInto('deck_cache')
        .values({
          user_id: viewerId,
          mode,
          items: JSON.stringify(deck.items),
          params_hash: deck.paramsHash,
          // The app's clock, so a cursor made from this build matches the cached copy.
          computed_at: deck.computedAt,
        })
        .onConflict((oc) =>
          oc.columns(['user_id', 'mode']).doUpdateSet({
            items: JSON.stringify(deck.items),
            params_hash: deck.paramsHash,
            computed_at: deck.computedAt,
          }),
        )
        .execute();
    },

    async impressions(ids) {
      const out = new Map<string, number>();
      if (ids.length === 0) return out;
      const { rows } = await sql<{ target_id: string; n: number }>`
        select target_id, count(*)::int as n from private.card_impressions
         where target_id = any(${[...ids]}::uuid[])
         group by target_id`.execute(db);
      for (const r of rows) out.set(r.target_id, r.n);
      return out;
    },

    async recordImpressions(viewerId, ids, newDays) {
      if (ids.length === 0) return;
      await sql`
        insert into private.card_impressions (target_id, viewer_id)
        select p.id, ${viewerId}::uuid from public.profiles p
         where p.id = any(${[...new Set(ids)]}::uuid[])
           and p.id <> ${viewerId}::uuid
           and p.created_at > now() - make_interval(days => ${newDays}::int)
        on conflict (target_id, viewer_id) do nothing`.execute(db);
    },

    async countIf(viewerId, mode, change) {
      try {
        await db.transaction().execute(async (tx) => {
          if (change.budgetMaxInr !== undefined || change.moveInTo !== undefined)
            await tx
              .updateTable('preferences')
              .set({
                ...(change.budgetMaxInr !== undefined
                  ? { budget_max_inr: change.budgetMaxInr }
                  : {}),
                ...(change.moveInTo !== undefined ? { move_in_to: change.moveInTo } : {}),
              })
              .where('user_id', '=', viewerId)
              .execute();
          if (change.nearestAreas)
            // The nearest active areas the member has not chosen, by centroid, up to the 3 allowed
            // (the trigger preference_areas_max): what "add more areas" could bring at most nearby.
            await sql`
              insert into public.preference_areas (user_id, area_id)
              select ${viewerId}::uuid, a.id
                from ref.areas a
               where a.is_active
                 and not exists (select 1 from public.preference_areas pa
                                  where pa.user_id = ${viewerId}::uuid and pa.area_id = a.id)
               order by (select min(extensions.st_distance(a.centroid, c.centroid))
                           from public.preference_areas pa
                           join ref.areas c on c.id = pa.area_id
                          where pa.user_id = ${viewerId}::uuid) nulls last, a.id
               limit greatest(0, ${MAX_PREFERENCE_AREAS}::int - (select count(*)::int
                                   from public.preference_areas pa
                                  where pa.user_id = ${viewerId}::uuid))`.execute(tx);
          const fn =
            mode === 'rooms' ? sql`private.discovery_rooms` : sql`private.discovery_people`;
          const { rows } = await sql<{
            n: string;
          }>`select count(*) as n from ${fn}(${viewerId}, 300)`.execute(tx);
          throw new Rollback(Number(rows[0]?.n ?? 0));
        });
      } catch (err) {
        if (err instanceof Rollback) return err.count;
        throw err;
      }
      return 0;
    },

    async deckParams(viewerId) {
      const { rows } = await sql<{ h: string }>`
        select md5(concat_ws('|',
          p.updated_at, p.is_identity_verified, p.verified_gender, p.category,
          pr.updated_at, l.updated_at,
          (select max(cz.computed_at) from public.commute_zones cz where cz.user_id = p.id),
          (select string_agg(pa.area_id::text, ',' order by pa.area_id) from public.preference_areas pa where pa.user_id = p.id),
          (select string_agg(i.attribute::text || ':' || i.importance::text, ',' order by i.attribute) from public.lifestyle_importance i where i.user_id = p.id),
          (select max(sa.answered_at) from public.scenario_answers sa where sa.user_id = p.id)
        )) as h
          from public.profiles p
          join public.preferences pr on pr.user_id = p.id
          join public.lifestyle l on l.user_id = p.id
         where p.id = ${viewerId}`.execute(db);
      return rows[0]?.h ?? null;
    },
  };
}

export function badgesOf(
  m: Pick<
    MemberFacts,
    'isIdentityVerified' | 'verifiedGender' | 'hasWorkBadge' | 'hasCollegeBadge' | 'hasSelfieBadge'
  >,
): Badge[] {
  const badges: Badge[] = [];
  if (m.isIdentityVerified) badges.push({ type: 'identity_verified' });
  if (m.isIdentityVerified && m.verifiedGender === 'female')
    badges.push({ type: 'female_verified' });
  if (m.hasWorkBadge) badges.push({ type: 'work_verified' });
  if (m.hasCollegeBadge) badges.push({ type: 'student_verified' });
  if (m.hasSelfieBadge) badges.push({ type: 'selfie_verified' });
  return badges;
}

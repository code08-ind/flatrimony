/**
 * The deck (FR-DISC-01..10; docs/05 §8.7): candidate SQL (migration 0017) → deal-breakers, the
 * women-only response filter, scores and ranking (packages/matching) → a cached, ordered list of
 * cards → pages of hydrated cards. Swipes made since the deck was built are hidden at once.
 */
import {
  canSee,
  compatibility,
  dealbreakerConflicts,
  NEW_DAYS,
  rankCandidates,
  rishtaFacts,
  type MatchProfile,
} from '@flatrimony/matching';
import type { Locale } from '@flatrimony/i18n';
import {
  ageOn,
  type DeckCard,
  type DiscoveryMode,
  type ListingSummary,
  type ProfileDetail,
  type PublicProfile,
} from '@flatrimony/shared';
import type { PhotoStorage } from '../../lib/photo-storage.js';
import type { VideoStorage } from '../../lib/video-storage.js';
import { rishtaReport } from './labels.js';
import {
  badgesOf,
  cardKey,
  type CachedDeck,
  type DiscoveryRepository,
  type MemberFacts,
  type RoomFacts,
  type ViewerFacts,
} from './repository.js';

/** docs/05 §8.7: the deck is cached for 10 minutes; a change of preferences rebuilds it. */
export const DECK_TTL_MS = 10 * 60_000;

export const asMatchProfile = (m: MemberFacts): MatchProfile => ({
  lifestyle: m.lifestyle,
  importance: m.importance,
  scenarios: m.scenarios,
});

/** Who the women-only rule sees (FR-SAFE-04): DigiLocker-verified genders only. */
const asViewer = (m: MemberFacts) => ({
  isIdentityVerified: m.isIdentityVerified,
  verifiedGender: m.isIdentityVerified ? m.verifiedGender : null,
});
/** A women-only member counts only once DigiLocker verified them as female (migration 0017). */
export function visibleMember(viewer: MemberFacts, other: MemberFacts): boolean {
  if (
    other.category === 'women_only' &&
    !(other.isIdentityVerified && other.verifiedGender === 'female')
  )
    return false;
  return canSee(asViewer(viewer), { category: other.category });
}

export interface Deps {
  repo: DiscoveryRepository;
  photos?: PhotoStorage;
  listingPhotos?: PhotoStorage;
  videos?: Pick<VideoStorage, 'signedUrls'>;
  now: () => number;
}

/** Ranked, filtered and cached: the deck's order (no card data yet). */
/** A ranked deck and when it was built (cursors belong to one build). */
export interface Deck {
  items: CachedDeck['items'];
  builtAt: number;
  /** Cursors belong to one build and one set of list filters. */
  key?: string;
}

export async function deckItems(
  deps: Deps,
  viewer: ViewerFacts,
  mode: DiscoveryMode,
  opts: { fresh?: boolean } = {},
): Promise<Deck> {
  const params = `${mode}:${(await deps.repo.deckParams(viewer.id)) ?? ''}`;
  const cached = await deps.repo.cachedDeck(viewer.id, mode);
  if (
    !opts.fresh &&
    cached &&
    cached.paramsHash === params &&
    deps.now() - cached.computedAt.getTime() < DECK_TTL_MS
  )
    return { items: cached.items, builtAt: cached.computedAt.getTime() };

  const candidates = await deps.repo.candidates(viewer.id, mode);
  const people = await deps.repo.members(candidates.map((c) => c.targetId));
  const me = asMatchProfile(viewer);
  const scored = [];
  for (const c of candidates) {
    const other = people.get(c.targetId);
    // Gone since the query, or hidden by the second women-only check.
    if (!other || !visibleMember(viewer, other)) continue;
    const them = asMatchProfile(other);
    if (dealbreakerConflicts(me, them).length > 0) continue;
    scored.push({
      ...c,
      score: compatibility(me, them).score,
      isVerified: other.isIdentityVerified,
      lastActiveAt: other.lastActiveAt,
      createdAt: other.createdAt,
      // How many members have seen their card (new members only are counted; migration 0051).
      impressions: 0,
      isBoosted: c.boosted === true,
    });
  }
  const seen = await deps.repo.impressions(scored.map((c) => c.targetId));
  for (const c of scored) c.impressions = seen.get(c.targetId) ?? 0;
  const items = rankCandidates(scored, new Date(deps.now())).map(
    ({ targetId, listingId, score, locked }) => ({ targetId, listingId, score, locked }),
  );
  const builtAt = deps.now();
  await deps.repo.saveDeck(viewer.id, mode, {
    paramsHash: params,
    items,
    computedAt: new Date(builtAt),
  });
  return { items, builtAt };
}

/** Opaque page cursor: the position in the deck and which deck it belongs to. */
export const encodeCursor = (offset: number, deck: string) =>
  Buffer.from(JSON.stringify({ o: offset, d: deck })).toString('base64url');
export function decodeCursor(cursor: string | undefined, deck: string): number {
  if (!cursor) return 0;
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      o?: unknown;
      d?: unknown;
    };
    // A cursor from an older deck starts the new one from the top.
    return c.d === deck && Number.isInteger(c.o) && (c.o as number) >= 0 ? (c.o as number) : 0;
  } catch {
    return 0;
  }
}
/** Which deck a cursor belongs to: its build time, so a rebuilt deck is a different one. */
export const deckId = (deck: Pick<Deck, 'builtAt' | 'key'>) => deck.key ?? String(deck.builtAt);

/** A gender counts only when DigiLocker verified it. */
export const verifiedGenderOf = (m: MemberFacts) =>
  m.isIdentityVerified ? m.verifiedGender : null;

/**
 * Flatmate preferences both ways (FR-DISC-02), as the candidate SQL applies them: someone who wants
 * female (or male) flatmates sees, and is seen by, only members DigiLocker verified as such.
 */
export function preferencesAllow(viewer: MemberFacts, other: MemberFacts): boolean {
  const fits = (pref: MemberFacts['flatmateGenderPref'], gender: MemberFacts['verifiedGender']) =>
    pref === 'any' ||
    (pref === 'female_only' && gender === 'female') ||
    (pref === 'male_only' && gender === 'male');
  return (
    fits(viewer.flatmateGenderPref, verifiedGenderOf(other)) &&
    fits(other.flatmateGenderPref, verifiedGenderOf(viewer))
  );
}

/**
 * The deck items the viewer may still be shown now: not swiped since the deck was built, and not a
 * member who since became unavailable (blocked, paused, suspended, deleted, women-only). Two
 * queries, whatever the number of items.
 */
export async function liveItems<T extends CachedDeck['items'][number]>(
  deps: Deps,
  viewer: ViewerFacts,
  items: readonly T[],
): Promise<T[]> {
  if (items.length === 0) return [];
  const [swiped, gone] = await Promise.all([
    deps.repo.swipedSince(viewer.id, items),
    deps.repo.unavailable(
      { id: viewer.id, gender: verifiedGenderOf(viewer), pref: viewer.flatmateGenderPref },
      items.map((i) => i.targetId),
    ),
  ]);
  return items.filter((i) => !swiped.has(cardKey(i)) && !gone.has(i.targetId));
}

async function signed(
  store: Pick<PhotoStorage, 'signedUrls'> | undefined,
  keys: string[],
): Promise<Map<string, string>> {
  if (!store || keys.length === 0) return new Map();
  try {
    return await store.signedUrls(keys);
  } catch {
    return new Map(); // Storage down: cards without photos rather than no deck.
  }
}

export function istTodayOf(nowMs: number): string {
  return new Date(nowMs + 5.5 * 60 * 60_000).toISOString().slice(0, 10);
}

export async function publicProfiles(
  deps: Deps,
  members: readonly MemberFacts[],
  locale: Locale = 'en',
): Promise<Map<string, PublicProfile>> {
  const urls = await signed(
    deps.photos,
    members.flatMap((m) => m.photos.map((p) => p.storagePath)),
  );
  const today = istTodayOf(deps.now());
  const out = new Map<string, PublicProfile>();
  for (const m of members) {
    const badges = badgesOf(m);
    out.set(m.id, {
      id: m.id,
      displayName: m.displayName,
      // FR-PRIV-04: a member who hides their age shows none.
      age: m.dateOfBirth && !m.hideAge ? ageOn(m.dateOfBirth, today) : null,
      category: m.category,
      intent: m.intent,
      ...(m.bio ? { bio: m.bio } : {}),
      languages: m.languages,
      badges,
      photos: m.photos.flatMap((p) => {
        const url = urls.get(p.storagePath);
        return url ? [{ id: p.id, url }] : [];
      }),
      lifestyle: m.lifestyle,
      budget: m.budget,
      moveInFrom: m.moveInFrom,
      passport: {
        identityVerified: m.isIdentityVerified,
        memberSince: istTodayOf(m.createdAt.getTime()),
        badges,
        // FR-PASS-05: counts of past flatmates who confirmed, never stars or disputes.
        habitConfirmations: (m.habitConfirmations ?? []).map((h) => ({
          tagId: h.tagId,
          label: locale === 'hi' ? h.labelHi : h.labelEn,
          confirmedBy: h.confirmedBy,
        })),
        pastStays: m.pastStays ?? 0,
        hasReferences: m.hasReferences ?? false,
      },
    });
  }
  return out;
}

async function listingSummaries(
  deps: Deps,
  rooms: readonly RoomFacts[],
  locale: Locale,
): Promise<Map<string, ListingSummary>> {
  const urls = await signed(
    deps.listingPhotos,
    rooms.flatMap((r) => (r.coverPhotoKey ? [r.coverPhotoKey] : [])),
  );
  const out = new Map<string, ListingSummary>();
  for (const r of rooms)
    out.set(r.id, {
      id: r.id,
      title: r.title,
      area: {
        id: r.area.id,
        slug: r.area.slug,
        name: locale === 'hi' ? r.area.nameHi : r.area.nameEn,
      },
      approxLocation: r.approxLocation,
      bhk: r.bhk,
      roomType: r.roomType,
      furnishing: r.furnishing,
      availableFrom: r.availableFrom,
      minLeaseMonths: r.minLeaseMonths,
      totalFlatmates: r.totalFlatmates,
      currentFlatmates: r.currentFlatmates,
      rentPerPersonInr: r.rentPerPersonInr,
      depositPerPersonInr: r.depositPerPersonInr,
      // Rent plus each person's share of the recurring costs (the database sums them).
      trueMonthlyPerPersonInr: r.rentPerPersonInr + r.recurringPerPersonInr,
      rules: r.rules,
      coverPhotoUrl: (r.coverPhotoKey && urls.get(r.coverPhotoKey)) || null,
      hasWalkthroughVideo: r.hasWalkthroughVideo,
      lastConfirmedAt: r.lastConfirmedAt ? r.lastConfirmedAt.toISOString() : null,
    });
  return out;
}

/** A live room of this owner with all its photos and its video; undefined when it is not live. */
export async function roomDetail(
  deps: Deps,
  listingId: string,
  ownerId: string,
  locale: Locale,
): Promise<ProfileDetail['room']> {
  const room = (await deps.repo.rooms([listingId])).get(listingId);
  if (!room || room.ownerId !== ownerId) return undefined;
  const listing = (await listingSummaries(deps, [room], locale)).get(listingId)!;
  const media = (await deps.repo.roomMedia?.(listingId)) ?? { photoKeys: [], videoKey: null };
  const [photos, videos] = await Promise.all([
    signed(deps.listingPhotos, media.photoKeys),
    signed(deps.videos, media.videoKey ? [media.videoKey] : []),
  ]);
  return {
    listing,
    photoUrls: media.photoKeys.flatMap((k) => photos.get(k) ?? []),
    videoUrl: (media.videoKey && videos.get(media.videoKey)) || null,
  };
}

/** Turns deck items into cards (keyed by card); items whose member or room is gone are dropped. */
export async function hydrate(
  deps: Deps,
  viewer: ViewerFacts,
  items: CachedDeck['items'],
  locale: Locale,
): Promise<Map<string, DeckCard>> {
  const people = await deps.repo.members(items.map((i) => i.targetId));
  const rooms = await deps.repo.rooms(items.flatMap((i) => (i.listingId ? [i.listingId] : [])));
  const visible = [...people.values()].filter((m) => visibleMember(viewer, m));
  const profiles = await publicProfiles(deps, visible, locale);
  const summaries = await listingSummaries(deps, [...rooms.values()], locale);
  const me = asMatchProfile(viewer);
  const cards = new Map<string, DeckCard>();
  for (const item of items) {
    const member = people.get(item.targetId);
    const person = profiles.get(item.targetId);
    if (!member || !person) continue;
    const listing = item.listingId ? summaries.get(item.listingId) : undefined;
    if (item.listingId && (!listing || rooms.get(item.listingId)?.ownerId !== item.targetId))
      continue;
    const report = rishtaReport(rishtaFacts(me, asMatchProfile(member)), locale);
    cards.set(cardKey(item), {
      kind: item.listingId ? 'room' : 'person',
      person,
      ...(listing ? { listing } : {}),
      rishta: report,
      sharedHabits: report.agreements.map((a) => a.label).slice(0, 3),
      ...(item.locked ? { locked: true } : {}),
    });
  }
  return cards;
}

/** A page of the deck: from the cursor on, only cards the viewer may still be shown. */
export async function deckPage(
  deps: Deps,
  viewer: ViewerFacts,
  deck: Deck,
  opts: { limit: number; cursor?: string; locale: Locale },
): Promise<{ cards: DeckCard[]; nextCursor: string | null }> {
  const id = deckId(deck);
  const start = decodeCursor(opts.cursor, id);
  const remaining = deck.items.slice(start).map((item, i) => ({ ...item, index: start + i }));
  const live = await liveItems(deps, viewer, remaining);
  const cards: DeckCard[] = [];
  let pos = 0;
  while (cards.length < opts.limit && pos < live.length) {
    const batch = live.slice(pos, pos + (opts.limit - cards.length));
    pos += batch.length;
    const hydrated = await hydrate(deps, viewer, batch, opts.locale);
    for (const item of batch) {
      const card = hydrated.get(cardKey(item));
      if (card) cards.push(card);
    }
  }
  // Shown: the new-member boost ends once enough members have seen a card. Never fails the page.
  await deps.repo
    .recordImpressions(
      viewer.id,
      cards.map((c) => c.person.id),
      NEW_DAYS,
    )
    .catch(() => undefined);
  const next = pos < live.length ? live[pos]!.index : null;
  return { cards, nextCursor: next === null ? null : encodeCursor(next, id) };
}

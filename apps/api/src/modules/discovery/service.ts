/**
 * The deck (FR-DISC-01..10; docs/05 §8.7): candidate SQL (migration 0017) → deal-breakers, the
 * women-only response filter, scores and ranking (packages/matching) → a cached, ordered list of
 * cards → pages of hydrated cards. Swipes made since the deck was built are hidden at once.
 */
import {
  canSee,
  compatibility,
  dealbreakerConflicts,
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
  type PublicProfile,
} from '@flatrimony/shared';
import type { PhotoStorage } from '../../lib/photo-storage.js';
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
  now: () => number;
}

/** Ranked, filtered and cached: the deck's order (no card data yet). */
export async function deckItems(
  deps: Deps,
  viewer: ViewerFacts,
  mode: DiscoveryMode,
): Promise<CachedDeck['items']> {
  const params = `${mode}:${(await deps.repo.deckParams(viewer.id)) ?? ''}`;
  const cached = await deps.repo.cachedDeck(viewer.id, mode);
  if (
    cached &&
    cached.paramsHash === params &&
    deps.now() - cached.computedAt.getTime() < DECK_TTL_MS
  )
    return cached.items;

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
      // Card impressions are not counted yet (T4.5): every new member gets the new-member boost.
      impressions: 0,
    });
  }
  const items = rankCandidates(scored, new Date(deps.now())).map(
    ({ targetId, listingId, score, locked }) => ({ targetId, listingId, score, locked }),
  );
  await deps.repo.saveDeck(viewer.id, mode, { paramsHash: params, items });
  return items;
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
/** Which deck a cursor belongs to: its order, so a rebuilt deck is a different one. */
export const deckId = (items: CachedDeck['items']) =>
  String(items.length) + ':' + items.slice(0, 3).map(cardKey).join(',');

async function signed(
  store: PhotoStorage | undefined,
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
      age: m.dateOfBirth ? ageOn(m.dateOfBirth, today) : null,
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
        // Habit confirmations, past stays and references arrive with v1.1 (Passport).
        habitConfirmations: [],
        pastStays: 0,
        hasReferences: false,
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

/** Turns deck items into cards; items whose member or room is gone are dropped. */
export async function hydrate(
  deps: Deps,
  viewer: ViewerFacts,
  items: CachedDeck['items'],
  locale: Locale,
): Promise<DeckCard[]> {
  const people = await deps.repo.members(items.map((i) => i.targetId));
  const rooms = await deps.repo.rooms(items.flatMap((i) => (i.listingId ? [i.listingId] : [])));
  const visible = [...people.values()].filter((m) => visibleMember(viewer, m));
  const profiles = await publicProfiles(deps, visible);
  const summaries = await listingSummaries(deps, [...rooms.values()], locale);
  const me = asMatchProfile(viewer);
  const cards: DeckCard[] = [];
  for (const item of items) {
    const member = people.get(item.targetId);
    const person = profiles.get(item.targetId);
    if (!member || !person) continue;
    const listing = item.listingId ? summaries.get(item.listingId) : undefined;
    if (item.listingId && (!listing || rooms.get(item.listingId)?.ownerId !== item.targetId))
      continue;
    const report = rishtaReport(rishtaFacts(me, asMatchProfile(member)), locale);
    cards.push({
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

/** A page of the deck: from the cursor on, without cards swiped since the deck was built. */
export async function deckPage(
  deps: Deps,
  viewer: ViewerFacts,
  items: CachedDeck['items'],
  opts: { limit: number; cursor?: string; locale: Locale },
): Promise<{ cards: DeckCard[]; nextCursor: string | null }> {
  const deck = deckId(items);
  let offset = decodeCursor(opts.cursor, deck);
  const cards: DeckCard[] = [];
  // Swiped or vanished cards are skipped; read on until the page is full or the deck ends.
  while (cards.length < opts.limit && offset < items.length) {
    const slice = items.slice(offset, offset + opts.limit * 2);
    offset += slice.length;
    const swiped = await deps.repo.swipedSince(viewer.id, slice);
    const fresh = slice.filter((i) => !swiped.has(cardKey(i)));
    for (const card of await hydrate(deps, viewer, fresh, opts.locale)) {
      if (cards.length < opts.limit) cards.push(card);
      else {
        // Full: the next page starts at this card.
        offset = items.findIndex(
          (i) => i.targetId === card.person.id && (i.listingId ?? undefined) === card.listing?.id,
        );
        break;
      }
    }
  }
  return { cards, nextCursor: offset < items.length ? encodeCursor(offset, deck) : null };
}

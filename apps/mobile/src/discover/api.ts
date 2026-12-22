/**
 * The Discover calls (docs/05 §8.7–8.8): deck pages, swipes, profile detail and empty hints. Each
 * answers with parsed data or why not; nothing here decides what the screen shows.
 */
import { randomUUID } from 'expo-crypto';
import {
  swipeBody,
  swipeProblem,
  type SwipeAction,
  type SwipeProblem,
  type SwipeTarget,
} from '@flatrimony/client';
import {
  CommuteZone,
  DeckPage,
  EmptyHints,
  LikesReceived,
  LikesReceivedCount,
  MapPins,
  ProfileDetail,
  RewindResponse,
  SwipeResponse,
  type DeckCard,
  type LikeReceived,
  type DiscoveryMode,
} from '@flatrimony/shared';
import { api, NetworkError } from '../api';

type Locale = 'en' | 'hi';

export async function fetchDeck(
  mode: DiscoveryMode,
  cursor: string | null,
  locale: Locale,
): Promise<
  { ok: true; page: DeckPage } | { ok: false; status: number | 'network'; body?: unknown }
> {
  try {
    const q = new URLSearchParams({ mode, limit: '20', ...(cursor ? { cursor } : {}) });
    const res = await api(`/discover/deck?${q.toString()}`, { locale });
    const parsed = DeckPage.safeParse(res.body);
    if (res.status !== 200 || !parsed.success)
      return { ok: false, status: res.status, body: res.body };
    return { ok: true, page: parsed.data };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, status: 'network' };
    throw err;
  }
}

export type SwipeResult =
  { ok: true; answer: SwipeResponse } | { ok: false; problem: SwipeProblem };

/**
 * Idempotency keys per card and answer, kept until the API has answered for sure: a swipe tried
 * again after a timeout reuses its key, so a like the server already saved comes back as that like
 * (with its match) and not as "already swiped".
 */
const swipeKeys = new Map<string, string>();

/** One swipe. */
export async function sendSwipe(
  card: SwipeTarget,
  action: SwipeAction,
  locale: Locale,
  note?: string,
): Promise<SwipeResult> {
  const id = `${cardKeyOf(card)}|${action}`;
  const key = swipeKeys.get(id) ?? randomUUID();
  swipeKeys.set(id, key);
  const result = await post(card, action, locale, key, note);
  if (result.ok || result.problem.kind !== 'retry') swipeKeys.delete(id);
  return result;
}

async function post(
  card: SwipeTarget,
  action: SwipeAction,
  locale: Locale,
  key: string,
  note?: string,
): Promise<SwipeResult> {
  try {
    const res = await api('/swipes', {
      method: 'POST',
      body: swipeBody(card, action, note),
      locale,
      idempotencyKey: key,
    });
    const parsed = SwipeResponse.safeParse(res.body);
    if (res.status === 200 && parsed.success) return { ok: true, answer: parsed.data };
    return { ok: false, problem: swipeProblem(res.status, res.body) };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, problem: swipeProblem('network') };
    throw err;
  }
}

export async function fetchProfile(
  userId: string,
  locale: Locale,
  /** The room they opened: the answer then carries it, with every photo and the video. */
  listingId?: string,
): Promise<{ ok: true; detail: ProfileDetail } | { ok: false; status: number | 'network' }> {
  try {
    const room = listingId ? `?listing=${encodeURIComponent(listingId)}` : '';
    const res = await api(`/profiles/${userId}${room}`, { locale });
    const parsed = ProfileDetail.safeParse(res.body);
    // A malformed id (400) is a profile that is not there, like 404.
    if (res.status === 400) return { ok: false, status: 404 };
    if (res.status !== 200 || !parsed.success) return { ok: false, status: res.status };
    return { ok: true, detail: parsed.data };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, status: 'network' };
    throw err;
  }
}

export async function fetchHints(mode: DiscoveryMode, locale: Locale): Promise<EmptyHints | null> {
  try {
    const res = await api(`/discover/empty-hints?mode=${mode}`, { locale });
    const parsed = EmptyHints.safeParse(res.body);
    return res.status === 200 && parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Cards the deck has shown, by person (and room), so the detail screen can show the room without
 * another request (docs/05 has no room detail for seekers yet).
 */
const seen = new Map<string, DeckCard>();
export const rememberCards = (cards: readonly DeckCard[]) => {
  for (const c of cards) seen.set(c.listing ? `${c.person.id}|${c.listing.id}` : c.person.id, c);
};
export const rememberedCard = (userId: string, listingId?: string) =>
  seen.get(listingId ? `${userId}|${listingId}` : userId);

/** Cards answered on the detail screen: the deck drops them when it is shown again. */
const answered = new Set<string>();
const cardKeyOf = (c: SwipeTarget) => `${c.person.id}|${c.listing?.id ?? ''}`;
export const markAnswered = (card: SwipeTarget) => answered.add(cardKeyOf(card));
export const swipedElsewhere = (card: DeckCard) => answered.has(cardKeyOf(card));

/** A match made on the detail screen: the deck shows its "It's a Rishta!" when it is back in front. */
let pending: { card: SwipeTarget; answer: SwipeResponse } | null = null;
export const setPendingMatch = (card: SwipeTarget, answer: SwipeResponse) => {
  pending = { card, answer };
};
export const takePendingMatch = () => {
  const p = pending;
  pending = null;
  return p;
};

/** The like limit was hit on the detail screen: the deck shows the limit sheet. */
let limitPending = false;
export const setPendingLimit = () => {
  limitPending = true;
};
export const takePendingLimit = () => {
  const p = limitPending;
  limitPending = false;
  return p;
};

/**
 * Where the member's commute zone is (T2.9): a new office's zone is drawn in the background, and
 * until it is the deck can be empty. `null` when it cannot be told (offline, an error).
 */
export async function commuteZoneStatus(): Promise<CommuteZone['status'] | null> {
  try {
    const res = await api('/me/commute-zone');
    const parsed = CommuteZone.safeParse(res.body);
    return res.status === 200 && parsed.success ? parsed.data.status : null;
  } catch {
    return null;
  }
}

/** Today's like limit as the API enforces it (`GET /config`), or the PRD's 50. */
export async function dailyLikeLimit(): Promise<number> {
  try {
    const res = await api<{ dailyLikeLimit?: unknown }>('/config');
    const n = Number(res.body?.dailyLikeLimit);
    return Number.isInteger(n) && n > 0 ? n : 50;
  } catch {
    return 50;
  }
}

/** Move Pass (FR-PAY-01): undo the last swipe; the card that comes back, or null. */
export async function rewindSwipe(): Promise<RewindResponse | null> {
  try {
    const res = await api('/swipes/rewind', { method: 'POST' });
    const parsed = RewindResponse.safeParse(res.body);
    return res.status === 200 && parsed.success ? parsed.data : null;
  } catch (err) {
    if (err instanceof NetworkError) return null;
    throw err;
  }
}

/** Move Pass (FR-PAY-01): who liked the member; null without Move Pass or on failure. */
export async function fetchLikesReceived(locale: Locale): Promise<LikeReceived[] | null> {
  try {
    const res = await api('/likes/received', { locale });
    const parsed = LikesReceived.safeParse(res.body);
    return res.status === 200 && parsed.success ? parsed.data.data : null;
  } catch (err) {
    if (err instanceof NetworkError) return null;
    throw err;
  }
}

/** How many people liked the member and are not answered yet. */
export async function fetchLikesCount(): Promise<number | null> {
  try {
    const res = await api('/likes/received/count');
    const parsed = LikesReceivedCount.safeParse(res.body);
    return res.status === 200 && parsed.success ? parsed.data.count : null;
  } catch {
    return null;
  }
}

/**
 * Approximate room pins inside a box (`GET /discover/map`, docs/05 §8.7): the same visibility and
 * ranking as the deck, at the rooms' ~500 m public grid points. Null when the API cannot answer.
 */
export async function fetchMapPins(bbox: string): Promise<MapPins | null> {
  try {
    const res = await api(`/discover/map?mode=rooms&bbox=${bbox}`);
    const parsed = MapPins.safeParse(res.body);
    return res.status === 200 && parsed.success ? parsed.data : null;
  } catch (err) {
    if (err instanceof NetworkError) return null;
    throw err;
  }
}

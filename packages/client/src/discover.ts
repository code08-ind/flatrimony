/**
 * Discover (T4.6; FR-DISC-01, 04, 05, 06, 08, 11, 12; docs/06 §8.4): the deck's client logic,
 * shared by the Android app and the web app. The API decides who is on a card; this decides what
 * the screen does with the answers.
 */
import type { MessageKey } from '@flatrimony/i18n';
import type { DeckCard, DiscoveryMode, EmptyHint, Intent, Preferences } from '@flatrimony/shared';

/** Fetch the next page when this many cards are left, so swiping never waits (FR-DISC-10). */
export const PREFETCH_AT = 5;
/** A card dragged this far (share of the screen width) is a like or a pass when released (docs/06 §8.4). */
export const SWIPE_THRESHOLD = 0.35;
/** ...or flung faster than this, in px per ms (800 px/s, docs/06 §8.4). */
export const SWIPE_VELOCITY = 0.8;

/** Members looking for a room start on rooms; owners browse people (docs/05 §8.7). */
export const defaultMode = (intent: Intent): DiscoveryMode =>
  intent === 'have_room' ? 'people' : 'rooms';
/** Owners have no rooms deck to switch to. */
export const modesFor = (intent: Intent): DiscoveryMode[] =>
  intent === 'have_room' ? ['people'] : ['rooms', 'people'];

export const shouldPrefetch = (remaining: number, hasMore: boolean, loading: boolean) =>
  hasMore && !loading && remaining <= PREFETCH_AT;

/**
 * A drag's outcome from its horizontal distance, the card's width and the release velocity (px per
 * ms, as PanResponder reports it): past the threshold, or a fling the same way it was dragged.
 */
export function dragDecision(dx: number, width: number, vx = 0): 'like' | 'pass' | null {
  if (width <= 0) return null;
  const share = dx / width;
  if (share >= SWIPE_THRESHOLD || (dx > 0 && vx >= SWIPE_VELOCITY)) return 'like';
  if (share <= -SWIPE_THRESHOLD || (dx < 0 && vx <= -SWIPE_VELOCITY)) return 'pass';
  return null;
}

/**
 * What a swipe is about: a deck card, or a member opened by link (no room; docs/05 has no room
 * detail for seekers yet).
 */
export type SwipeTarget = {
  person: Pick<DeckCard['person'], 'id' | 'displayName'>;
  listing?: DeckCard['listing'];
  locked?: boolean;
};

/** The request body for a card (room cards name their room: one swipe per room, FR-DISC-06). */
export type SwipeAction = 'like' | 'pass' | 'super_like';

/** A swipe's body; a super like (Move Pass) may carry a short note. */
export const swipeBody = (card: SwipeTarget, action: SwipeAction, note?: string) => ({
  targetUserId: card.person.id,
  ...(card.listing ? { listingId: card.listing.id } : {}),
  action,
  ...(action === 'super_like' && note?.trim() ? { note: note.trim() } : {}),
});

export type SwipeProblem =
  /** FR-DISC-08: the like limit sheet. */
  | { kind: 'limit' }
  /** FR-DISC-12: a locked room; open the verification gate. */
  | { kind: 'verify' }
  /** The Flat Biodata is not finished: open it. */
  | { kind: 'profile' }
  /** The card is gone or answered already: drop it quietly and move on. */
  | { kind: 'skip' }
  /** Try the same swipe again (network, server). */
  | { kind: 'retry'; message: MessageKey };

export function swipeProblem(status: number | 'network', body?: unknown): SwipeProblem {
  const code = (body as { code?: string } | null | undefined)?.code;
  if (status === 403 && code === 'swipe.daily_limit_reached') return { kind: 'limit' };
  if (status === 403 && code === 'verification.required') return { kind: 'verify' };
  if (status === 409 && code === 'profile.incomplete') return { kind: 'profile' };
  if (status === 404 || (status === 409 && code === 'swipe.already_swiped'))
    return { kind: 'skip' };
  if (status === 'network') return { kind: 'retry', message: 'discover.errors.network' };
  if (status === 429) return { kind: 'retry', message: 'discover.errors.tooFast' };
  return { kind: 'retry', message: 'discover.errors.generic' };
}

/** What an empty-deck hint does when tapped (FR-DISC-11: a one-tap fix). */
export type HintAction =
  | { kind: 'preferences'; preferences: Preferences }
  | { kind: 'verify' }
  | { kind: 'profile' }
  /** The preferred-areas editor. */
  | { kind: 'areas' }
  | { kind: 'none' };

export function hintAction(hint: EmptyHint, current: Preferences | undefined): HintAction {
  switch (hint.code) {
    case 'widen_budget':
      return current
        ? { kind: 'preferences', preferences: { ...current, budgetMaxInr: hint.toMaxInr } }
        : { kind: 'profile' };
    case 'widen_move_in':
      return current
        ? { kind: 'preferences', preferences: { ...current, moveInTo: hint.toDate } }
        : { kind: 'profile' };
    case 'verify_identity':
      return { kind: 'verify' };
    case 'add_areas':
      return { kind: 'areas' };
    case 'complete_profile':
      return { kind: 'profile' };
    case 'check_back_later':
      return { kind: 'none' };
  }
}

/** Appends a page, keeping the first copy of any card the deck already holds. */
export function mergeCards(current: readonly DeckCard[], page: readonly DeckCard[]): DeckCard[] {
  const key = (c: DeckCard) => `${c.person.id}|${c.listing?.id ?? ''}`;
  const seen = new Set(current.map(key));
  return [...current, ...page.filter((c) => !seen.has(key(c)))];
}

'use client';

/**
 * The deck's state on the website (FR-DISC-01, 06, 08, 10), as the Android app's useDeck: pages
 * from the API, prefetched when 5 cards are left; a swipe takes the card off at once and puts it
 * back when the API says no, so the next card never waits on the network.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  mergeCards,
  shouldPrefetch,
  type SwipeAction,
  type SwipeProblem,
} from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { DeckCard, DiscoveryMode, SwipeResponse } from '@flatrimony/shared';
import { fetchDeck, rememberCards, rewindSwipe, sendSwipe, swipedElsewhere } from './discover';

type Locale = 'en' | 'hi';

export interface DeckState {
  cards: DeckCard[];
  status: 'loading' | 'ready' | 'error';
  hasMore: boolean;
  error: MessageKey | null;
}

const keyOf = (c: DeckCard) => `${c.person.id}|${c.listing?.id ?? ''}`;

export function useDeck(
  mode: DiscoveryMode,
  locale: Locale,
  on: {
    matched: (card: DeckCard, answer: SwipeResponse) => void;
    problem: (card: DeckCard, problem: SwipeProblem) => void;
  },
) {
  const [state, setState] = useState<DeckState>({
    cards: [],
    status: 'loading',
    hasMore: true,
    error: null,
  });
  const cursor = useRef<string | null>(null);
  const loading = useRef(false);
  const run = useRef(0); // the newest load; older answers are dropped

  const loadPage = useCallback(
    async (reset: boolean) => {
      if (loading.current && !reset) return;
      const mine = ++run.current;
      loading.current = true;
      if (reset) {
        cursor.current = null;
        setState((s) => ({ ...s, cards: [], status: 'loading', hasMore: true, error: null }));
      }
      const res = await fetchDeck(mode, cursor.current, locale);
      if (mine !== run.current) return;
      loading.current = false;
      if (!res.ok) {
        setState((s) => ({
          ...s,
          status: s.cards.length ? 'ready' : 'error',
          error: res.status === 'network' ? 'discover.errors.network' : 'discover.errors.load',
        }));
        return;
      }
      cursor.current = res.page.page.nextCursor;
      rememberCards(res.page.data);
      setState((s) => ({
        ...s,
        cards: mergeCards(s.cards, res.page.data).filter((c) => !swipedElsewhere(c)),
        status: 'ready',
        hasMore: res.page.page.hasMore,
        error: null,
      }));
    },
    [mode, locale],
  );

  useEffect(() => {
    void loadPage(true);
  }, [loadPage]);

  useEffect(() => {
    if (
      state.status === 'ready' &&
      shouldPrefetch(state.cards.length, state.hasMore, loading.current)
    )
      void loadPage(false);
  }, [state.cards.length, state.hasMore, state.status, loadPage]);

  /** The card answered last: Move Pass can bring it back (FR-PAY-01). */
  const lastAnswered = useRef<DeckCard | null>(null);
  const swipe = useCallback(
    async (card: DeckCard, action: SwipeAction, note?: string) => {
      setState((s) => ({ ...s, cards: s.cards.filter((c) => keyOf(c) !== keyOf(card)) }));
      const res = await sendSwipe(card, action, locale, note);
      if (res.ok) {
        lastAnswered.current = res.answer.matched ? null : card;
        if (res.answer.matched) on.matched(card, res.answer);
        return;
      }
      if (res.problem.kind !== 'skip')
        setState((s) =>
          s.cards.some((c) => keyOf(c) === keyOf(card)) ? s : { ...s, cards: [card, ...s.cards] },
        );
      on.problem(card, res.problem);
    },
    [locale, on],
  );

  const loadMore = useCallback(() => {
    if (state.status === 'ready' && state.hasMore) void loadPage(false);
  }, [state.status, state.hasMore, loadPage]);

  const rewind = useCallback(async (): Promise<boolean> => {
    const back = await rewindSwipe();
    const card = lastAnswered.current;
    lastAnswered.current = null;
    if (!back) return false;
    if (
      card &&
      card.person.id === back.targetUserId &&
      (card.listing?.id ?? null) === back.listingId
    )
      setState((s) => ({ ...s, cards: [card, ...s.cards] }));
    else void loadPage(true);
    return true;
  }, [loadPage]);

  const reload = useCallback(() => loadPage(true), [loadPage]);
  return { ...state, reload, loadMore, swipe, rewind };
}

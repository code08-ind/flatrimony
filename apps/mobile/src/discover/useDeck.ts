/**
 * The deck's state (FR-DISC-01, 06, 08, 10): pages from the API, prefetched when 5 cards are left,
 * swipes sent one at a time with the card taken off at once (and put back when the API says no).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { mergeCards, shouldPrefetch, type SwipeProblem } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import type { DeckCard, DiscoveryMode, SwipeResponse } from '@flatrimony/shared';
import { fetchDeck, rememberCards, sendSwipe, swipedElsewhere } from './api';

type Locale = 'en' | 'hi';

export interface DeckState {
  cards: DeckCard[];
  status: 'loading' | 'ready' | 'error';
  hasMore: boolean;
  /** A swipe is on its way. */
  busy: boolean;
  error: MessageKey | null;
}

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
    busy: false,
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
        cards: mergeCards(s.cards, res.page.data),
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

  // Prefetch so swiping never waits.
  useEffect(() => {
    if (
      state.status === 'ready' &&
      shouldPrefetch(state.cards.length, state.hasMore, loading.current)
    )
      void loadPage(false);
  }, [state.cards.length, state.hasMore, state.status, loadPage]);

  const swipe = useCallback(
    async (card: DeckCard, action: 'like' | 'pass') => {
      const key = (c: DeckCard) => `${c.person.id}|${c.listing?.id ?? ''}`;
      // Off the deck at once; back on top if the API says no.
      setState((s) => ({ ...s, busy: true, cards: s.cards.filter((c) => key(c) !== key(card)) }));
      const res = await sendSwipe(card, action, locale);
      if (res.ok) {
        setState((s) => ({ ...s, busy: false }));
        if (res.answer.matched) on.matched(card, res.answer);
        return;
      }
      if (res.problem.kind !== 'skip') setState((s) => ({ ...s, cards: [card, ...s.cards] }));
      setState((s) => ({ ...s, busy: false }));
      on.problem(card, res.problem);
    },
    [locale, on],
  );

  /** Cards answered on the detail screen leave the deck too. */
  const dropAnswered = useCallback(() => {
    setState((s) => ({ ...s, cards: s.cards.filter((c) => !swipedElsewhere(c)) }));
  }, []);

  return { ...state, reload: () => loadPage(true), swipe, dropAnswered };
}

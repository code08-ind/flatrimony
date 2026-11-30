import { describe, expect, it } from 'vitest';
import type { DeckCard, Preferences } from '@flatrimony/shared';
import {
  defaultMode,
  dragDecision,
  hintAction,
  mergeCards,
  modesFor,
  shouldPrefetch,
  swipeBody,
  swipeProblem,
} from '../src/discover.js';

const card = (id: string, listingId?: string) =>
  ({
    kind: listingId ? 'room' : 'person',
    person: { id },
    ...(listingId ? { listing: { id: listingId } } : {}),
  }) as unknown as DeckCard;

const prefs: Preferences = {
  budgetMinInr: 10000,
  budgetMaxInr: 20000,
  moveInFrom: '2026-12-01',
  moveInTo: '2026-12-31',
  leaseMonths: 11,
  flatmateGenderPref: 'any',
  areaIds: [1],
};

describe('modes', () => {
  it('seekers start on rooms and may switch; owners browse people only', () => {
    expect(defaultMode('need_room')).toBe('rooms');
    expect(defaultMode('pair_up')).toBe('rooms');
    expect(defaultMode('have_room')).toBe('people');
    expect(modesFor('need_room')).toEqual(['rooms', 'people']);
    expect(modesFor('have_room')).toEqual(['people']);
  });
});

describe('the deck', () => {
  it('prefetches at 5 cards left, once, while there is more', () => {
    expect(shouldPrefetch(5, true, false)).toBe(true);
    expect(shouldPrefetch(6, true, false)).toBe(false);
    expect(shouldPrefetch(2, false, false)).toBe(false);
    expect(shouldPrefetch(2, true, true)).toBe(false);
  });

  it('a drag past 35% of the width is a like (right) or a pass (left)', () => {
    expect(dragDecision(140, 400)).toBe('like');
    expect(dragDecision(-140, 400)).toBe('pass');
    expect(dragDecision(120, 400)).toBeNull();
    expect(dragDecision(100, 0)).toBeNull();
  });

  it('a fling faster than 800 px/s the way it was dragged commits too', () => {
    expect(dragDecision(40, 400, 0.9)).toBe('like');
    expect(dragDecision(-40, 400, -0.9)).toBe('pass');
    expect(dragDecision(40, 400, 0.5)).toBeNull();
    // Dragged right, flung left: springs back.
    expect(dragDecision(40, 400, -0.9)).toBeNull();
  });

  it('room cards name their room', () => {
    expect(swipeBody(card('u1', 'l1'), 'like')).toEqual({
      targetUserId: 'u1',
      listingId: 'l1',
      action: 'like',
    });
    expect(swipeBody(card('u1'), 'pass')).toEqual({ targetUserId: 'u1', action: 'pass' });
  });

  it('pages join without repeats', () => {
    const merged = mergeCards(
      [card('a'), card('b', 'l1')],
      [card('b', 'l1'), card('b', 'l2'), card('c')],
    );
    expect(merged.map((c) => `${c.person.id}${c.listing?.id ?? ''}`)).toEqual([
      'a',
      'bl1',
      'bl2',
      'c',
    ]);
  });
});

describe('swipe problems', () => {
  it.each([
    [403, { code: 'swipe.daily_limit_reached' }, { kind: 'limit' }],
    [403, { code: 'verification.required' }, { kind: 'verify' }],
    [404, {}, { kind: 'skip' }],
    [409, { code: 'swipe.already_swiped' }, { kind: 'skip' }],
    [409, { code: 'profile.incomplete' }, { kind: 'profile' }],
    [409, { code: 'something.else' }, { kind: 'retry', message: 'discover.errors.generic' }],
    ['network', undefined, { kind: 'retry', message: 'discover.errors.network' }],
    [429, {}, { kind: 'retry', message: 'discover.errors.tooFast' }],
    [500, {}, { kind: 'retry', message: 'discover.errors.generic' }],
  ] as const)('%s %j', (status, body, problem) => {
    expect(swipeProblem(status, body)).toEqual(problem);
  });
});

describe('empty-deck hints', () => {
  it('turn into a one-tap change of preferences, or a screen', () => {
    expect(hintAction({ code: 'widen_budget', toMaxInr: 25000, estimatedMore: 4 }, prefs)).toEqual({
      kind: 'preferences',
      preferences: { ...prefs, budgetMaxInr: 25000 },
    });
    expect(
      hintAction({ code: 'widen_move_in', toDate: '2027-01-31', estimatedMore: 2 }, prefs),
    ).toEqual({
      kind: 'preferences',
      preferences: { ...prefs, moveInTo: '2027-01-31' },
    });
    expect(
      hintAction({ code: 'widen_budget', toMaxInr: 25000, estimatedMore: 4 }, undefined),
    ).toEqual({ kind: 'profile' });
    expect(
      hintAction({ code: 'widen_move_in', toDate: '2027-01-31', estimatedMore: 2 }, undefined),
    ).toEqual({ kind: 'profile' });
    expect(hintAction({ code: 'verify_identity' }, prefs)).toEqual({ kind: 'verify' });
    expect(hintAction({ code: 'complete_profile' }, prefs)).toEqual({ kind: 'profile' });
    expect(hintAction({ code: 'check_back_later' }, prefs)).toEqual({ kind: 'none' });
    expect(hintAction({ code: 'add_areas', estimatedMore: 3 }, prefs)).toEqual({ kind: 'areas' });
  });
});

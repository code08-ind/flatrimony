import { describe, expect, it } from 'vitest';
import { valueLabel } from '../src/modules/discovery/labels.js';
import {
  decodeCursor,
  deckId,
  encodeCursor,
  istTodayOf,
} from '../src/modules/discovery/service.js';

describe('deck cursors', () => {
  const items = [
    { targetId: 'a', listingId: null, score: 90, locked: false },
    { targetId: 'b', listingId: 'l1', score: 80, locked: false },
  ];
  it('round-trip within the same deck', () => {
    const deck = deckId(items);
    expect(decodeCursor(encodeCursor(1, deck), deck)).toBe(1);
  });
  it('restart from the top for another deck, garbage or a negative offset', () => {
    const deck = deckId(items);
    expect(decodeCursor(encodeCursor(1, 'old'), deck)).toBe(0);
    expect(decodeCursor('not-base64-json', deck)).toBe(0);
    expect(decodeCursor(encodeCursor(-3, deck), deck)).toBe(0);
    expect(decodeCursor(undefined, deck)).toBe(0);
  });
});

describe('labels', () => {
  it('names values with the app’s own copy, in both languages', () => {
    expect(valueLabel('pets', 'no', 'en')).toBe('No pets');
    expect(valueLabel('pets', 'love', 'en')).toBe('Love them');
    expect(valueLabel('work_mode', 'wfh', 'en')).toBe('Work from home');
    expect(valueLabel('cooks_at_home', 'yes', 'en')).toBe('Yes');
    expect(valueLabel('bedtime', '23:00', 'en')).toMatch(/11:00\s?pm/i);
    expect(valueLabel('food', 'veg', 'hi')).not.toBe('Veg');
  });
  it('dates in India', () => {
    expect(istTodayOf(Date.parse('2026-11-30T20:00:00Z'))).toBe('2026-12-01');
  });
});

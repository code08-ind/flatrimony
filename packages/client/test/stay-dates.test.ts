import { describe, expect, it } from 'vitest';
import { addDays } from '../src/onboarding/logic.js';
import { dayAsDate, dayWindow, istToday, mergeHomeMessages, stepDay } from '../src/stay.js';

describe('stay dates (FR-PASS-02)', () => {
  it('today is the India date, even late at night UTC', () => {
    // 20:00 UTC on 11 Dec is 01:30 IST on 12 Dec.
    expect(istToday(Date.UTC(2026, 11, 11, 20, 0))).toBe('2026-12-12');
    expect(istToday(Date.UTC(2026, 11, 11, 10, 0))).toBe('2026-12-11');
  });

  it('adds days across months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('a window of 60 days either side, never before moving in', () => {
    expect(dayWindow('2026-12-12')).toEqual({ min: '2026-10-13', max: '2027-02-10' });
    expect(dayWindow('2026-12-12', '2026-12-01')).toEqual({
      min: '2026-12-01',
      max: '2027-02-10',
    });
    // Joined long ago: the 60-day limit still applies.
    expect(dayWindow('2026-12-12', '2026-01-01').min).toBe('2026-10-13');
  });

  it('steps stay inside the window', () => {
    const w = { min: '2026-12-01', max: '2026-12-03' };
    expect(stepDay('2026-12-01', -1, w)).toBe('2026-12-01');
    expect(stepDay('2026-12-02', 1, w)).toBe('2026-12-03');
    expect(stepDay('2026-12-03', 1, w)).toBe('2026-12-03');
  });

  it('a day formats as that day in India', () => {
    expect(dayAsDate('2026-12-12').toISOString()).toBe('2026-12-12T06:30:00.000Z');
  });
});

describe('home chat order (FR-CHAT-10)', () => {
  it('keeps one copy per id, newest first', () => {
    const a = { id: 'a', createdAt: '2026-12-01T10:00:00Z', body: 'old' };
    const b = { id: 'b', createdAt: '2026-12-01T11:00:00Z', body: 'b' };
    const a2 = { ...a, body: 'new' };
    expect(mergeHomeMessages([a], [b, a2])).toEqual([b, a2]);
  });

  it('breaks a tie on the same second by id', () => {
    const x = { id: 'x', createdAt: '2026-12-01T10:00:00Z' };
    const y = { id: 'y', createdAt: '2026-12-01T10:00:00Z' };
    expect(mergeHomeMessages([x], [y]).map((m) => m.id)).toEqual(['y', 'x']);
  });
});

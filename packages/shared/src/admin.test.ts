import { describe, expect, it } from 'vitest';
import { reportDueAt } from './schemas/admin.js';

/** An India-time instant, e.g. ist('2026-12-07T22:30'). */
const ist = (local: string) => new Date(`${local}:00+05:30`);

describe('report deadlines (FR-ADM-05)', () => {
  it('a safety report made during the day is due 2 hours later', () => {
    expect(reportDueAt(ist('2026-12-07T14:00'), 1)).toEqual(ist('2026-12-07T16:00'));
  });

  it('time after 11 PM does not count: the rest runs from 9 AM', () => {
    expect(reportDueAt(ist('2026-12-07T22:30'), 1)).toEqual(ist('2026-12-08T10:30'));
    expect(reportDueAt(ist('2026-12-07T21:00'), 1)).toEqual(ist('2026-12-07T23:00'));
  });

  it('a safety report made at night is due at 11 AM', () => {
    expect(reportDueAt(ist('2026-12-08T02:00'), 1)).toEqual(ist('2026-12-08T11:00'));
    expect(reportDueAt(ist('2026-12-07T23:30'), 1)).toEqual(ist('2026-12-08T11:00'));
    expect(reportDueAt(ist('2026-12-08T08:59'), 1)).toEqual(ist('2026-12-08T11:00'));
  });

  it('other reports are due 24 hours later, day or night', () => {
    expect(reportDueAt(ist('2026-12-07T23:30'), 2)).toEqual(ist('2026-12-08T23:30'));
    expect(reportDueAt(ist('2026-12-07T03:00'), 3)).toEqual(ist('2026-12-08T03:00'));
  });
});

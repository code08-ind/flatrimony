import { describe, expect, it } from 'vitest';
import {
  alertOutcome,
  canShareFor,
  EMERGENCY_TEL,
  FLUSH_EVERY_MS,
  isLive,
  joinNames,
  safetyProblem,
  shouldFlush,
} from '../src/safety.js';

describe('safety', () => {
  it('names contacts as a sentence, in English and Hindi', () => {
    expect(joinNames([], 'en')).toBe('');
    expect(joinNames(['Priya'], 'en')).toBe('Priya');
    expect(joinNames(['Priya', 'Rahul'], 'en')).toBe('Priya and Rahul');
    expect(joinNames(['Priya', 'Rahul', 'Maa'], 'en')).toBe('Priya, Rahul and Maa');
    expect(joinNames(['Priya', 'Rahul'], 'hi')).toBe('Priya और Rahul');
  });

  it('splits who was reached, who could not be, and who is still being tried', () => {
    expect(
      alertOutcome({
        alerts: [
          { name: 'Priya', status: 'sent' },
          { name: 'Rahul', status: 'failed' },
          { name: 'Maa', status: 'pending' },
        ],
      }),
    ).toEqual({ reached: ['Priya'], unreached: ['Rahul'], trying: ['Maa'] });
  });

  it('a session is live until it ends or runs out', () => {
    const now = Date.parse('2026-12-02T10:00:00Z');
    expect(isLive({ endedAt: null, expiresAt: '2026-12-02T11:00:00Z' }, now)).toBe(true);
    expect(isLive({ endedAt: null, expiresAt: '2026-12-02T09:59:59Z' }, now)).toBe(false);
    expect(
      isLive({ endedAt: '2026-12-02T09:30:00Z', expiresAt: '2026-12-02T11:00:00Z' }, now),
    ).toBe(false);
  });

  it('uploads a full batch at once, otherwise a minute after the last upload', () => {
    expect(shouldFlush(0, 0, FLUSH_EVERY_MS * 10)).toBe(false);
    expect(shouldFlush(20, 1000, 1001)).toBe(true);
    expect(shouldFlush(3, 1000, 1000 + FLUSH_EVERY_MS - 1)).toBe(false);
    expect(shouldFlush(3, 1000, 1000 + FLUSH_EVERY_MS)).toBe(true);
  });

  it('says what went wrong, and 112 is the only number', () => {
    expect(safetyProblem(409, { code: 'safety.contacts_required' })).toBe(
      'safety.share.needContacts',
    );
    expect(safetyProblem(409, { code: 'safety.contacts_full' })).toBe('safety.contacts.full');
    expect(safetyProblem(409, { code: 'safety.contacts_duplicate' })).toBe(
      'safety.contacts.duplicate',
    );
    expect(safetyProblem(422, { code: 'safety.contacts_own' })).toBe('safety.contacts.own');
    expect(safetyProblem(422, { code: 'validation.failed' })).toBe('safety.contacts.invalidPhone');
    expect(safetyProblem('network')).toBe('safety.share.error');
    expect(EMERGENCY_TEL).toBe('tel:112');
  });

  it('offers sharing for an accepted meet-up, a day before until 3 hours after', () => {
    const start = '2026-12-05T12:30:00Z';
    const at = (iso: string) => Date.parse(iso);
    expect(canShareFor({ status: 'accepted', startsAt: start }, at('2026-12-04T12:30:00Z'))).toBe(
      true,
    );
    expect(canShareFor({ status: 'accepted', startsAt: start }, at('2026-12-04T12:29:00Z'))).toBe(
      false,
    );
    expect(canShareFor({ status: 'accepted', startsAt: start }, at('2026-12-05T15:30:00Z'))).toBe(
      true,
    );
    expect(canShareFor({ status: 'accepted', startsAt: start }, at('2026-12-05T15:31:00Z'))).toBe(
      false,
    );
    expect(canShareFor({ status: 'proposed', startsAt: start }, at('2026-12-05T12:00:00Z'))).toBe(
      false,
    );
  });
});

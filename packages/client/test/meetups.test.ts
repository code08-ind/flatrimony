import { describe, expect, it } from 'vitest';
import type { Meetup } from '@flatrimony/shared';
import {
  activeMeetup,
  canCheckIn,
  defaultStart,
  meetupActions,
  meetupProblem,
  onDay,
  plannerDays,
  startProblem,
  stepTime,
} from '../src/meetups.js';

const ME = '00000000-0000-4000-8000-00000000000a';
const THEM = '00000000-0000-4000-8000-00000000000b';
const at = (s: string) => new Date(s);

const meetup = (over: Partial<Meetup> = {}): Meetup => ({
  id: '00000000-0000-4000-8000-000000000001',
  matchId: '00000000-0000-4000-8000-000000000002',
  proposedBy: THEM,
  startsAt: '2026-12-05T12:30:00.000Z',
  placeName: 'Cafe',
  placeLocation: null,
  isFlatVisit: false,
  status: 'proposed',
  respondedBy: null,
  respondedAt: null,
  checkedInBy: [],
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('the planner', () => {
  // Times in IST (+05:30) whatever the machine's zone: 04:37Z is 10:07 in India.
  it('suggests two hours ahead on a quarter hour (IST), never at night', () => {
    expect(defaultStart(at('2026-12-02T04:37:00Z')).toISOString()).toBe('2026-12-02T06:45:00.000Z');
    // 8:30 pm in India: tomorrow at 10 am IST.
    expect(defaultStart(at('2026-12-02T15:00:00Z')).toISOString()).toBe('2026-12-03T04:30:00.000Z');
  });

  it('offers 14 days from today, each at midnight IST', () => {
    const days = plannerDays(at('2026-12-02T04:30:00Z'));
    expect(days).toHaveLength(14);
    expect(days[0]!.toISOString()).toBe('2026-12-01T18:30:00.000Z');
    expect(days[13]!.toISOString()).toBe('2026-12-14T18:30:00.000Z');
  });

  it('moves the time in 15-minute steps within the day (IST)', () => {
    const t = at('2026-12-02T06:30:00Z'); // 12:00 IST
    expect(stepTime(t, 1).toISOString()).toBe('2026-12-02T06:45:00.000Z');
    const lastStep = at('2026-12-02T18:20:00Z'); // 23:50 IST
    expect(stepTime(lastStep, 1)).toBe(lastStep);
    expect(onDay(at('2026-12-04T18:30:00Z'), t).toISOString()).toBe('2026-12-05T06:30:00.000Z');
  });

  it('an hour ahead at least, 30 days at most', () => {
    const now = at('2026-12-02T10:00:00');
    expect(startProblem(at('2026-12-02T10:30:00'), now)).toBe('meetup.errors.tooSoon');
    expect(startProblem(at('2027-01-05T10:00:00'), now)).toBe('meetup.errors.tooFar');
    expect(startProblem(at('2026-12-03T10:00:00'), now)).toBeNull();
  });
});

describe('meet-up cards', () => {
  const now = at('2026-12-02T10:00:00Z');

  it('the other member answers; the proposer waits or cancels', () => {
    expect(meetupActions(meetup(), ME, now)).toEqual(['answer']);
    expect(meetupActions(meetup({ proposedBy: ME }), ME, now)).toEqual(['waiting', 'cancel']);
    expect(meetupActions(meetup({ status: 'accepted' }), ME, now)).toEqual(['cancel']);
    expect(meetupActions(meetup({ startsAt: '2026-12-01T10:00:00Z' }), ME, now)).toEqual(['none']);
    expect(meetupActions(meetup({ status: 'declined' }), ME, now)).toEqual(['none']);
  });

  it('one active meet-up at a time', () => {
    expect(activeMeetup([meetup({ status: 'cancelled' }), meetup()], now)?.status).toBe('proposed');
    // A proposal whose time passed unanswered no longer blocks a new one.
    expect(activeMeetup([meetup({ startsAt: '2026-12-01T10:00:00Z' })], now)).toBeUndefined();
    expect(
      activeMeetup([meetup({ status: 'accepted', startsAt: '2026-12-01T10:00:00Z' })], now),
    ).toBeUndefined();
  });

  it('API errors name what to tell the member', () => {
    expect(meetupProblem(409, { code: 'meetup.active_exists' })).toBe('meetup.errors.activeExists');
    expect(meetupProblem(422, { code: 'meetup.invalid_time' })).toBe('meetup.errors.time');
    expect(
      meetupProblem(422, { code: 'validation.failed', errors: [{ code: 'outside_ncr' }] }),
    ).toBe('meetup.errors.outsideNcr');
    expect(meetupProblem(409, { code: 'conflict' })).toBe('meetup.errors.changed');
    expect(meetupProblem('network')).toBe('chat.errors.network');
  });
});

describe('check-in at the meeting (FR-SAFE-05)', () => {
  const accepted = meetup({ status: 'accepted' });
  it('opens 30 minutes before an accepted meet-up and closes 3 hours after it starts', () => {
    expect(canCheckIn(accepted, ME, at('2026-12-05T11:59:00Z'))).toBe(false);
    expect(canCheckIn(accepted, ME, at('2026-12-05T12:00:00Z'))).toBe(true);
    expect(canCheckIn(accepted, ME, at('2026-12-05T15:30:00Z'))).toBe(true);
    expect(canCheckIn(accepted, ME, at('2026-12-05T15:31:00Z'))).toBe(false);
  });
  it('not for a proposal, nor twice', () => {
    expect(canCheckIn(meetup(), ME, at('2026-12-05T12:30:00Z'))).toBe(false);
    expect(canCheckIn({ ...accepted, checkedInBy: [ME] }, ME, at('2026-12-05T12:30:00Z'))).toBe(
      false,
    );
    expect(canCheckIn({ ...accepted, checkedInBy: [THEM] }, ME, at('2026-12-05T12:30:00Z'))).toBe(
      true,
    );
  });
  it('a closed window says so', () => {
    expect(meetupProblem(409, { code: 'meetup.check_in_closed' })).toBe(
      'meetup.errors.checkInClosed',
    );
  });
});

import { describe, expect, it } from 'vitest';
import type { Meetup } from '@flatrimony/shared';
import {
  activeMeetup,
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
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

describe('the planner', () => {
  it('suggests two hours ahead on a quarter hour, never at night', () => {
    const d = defaultStart(at('2026-12-02T10:07:00'));
    expect([d.getHours(), d.getMinutes()]).toEqual([12, 15]);
    const late = defaultStart(at('2026-12-02T20:30:00'));
    expect([late.getDate(), late.getHours(), late.getMinutes()]).toEqual([3, 10, 0]);
  });

  it('offers 14 days from today', () => {
    const days = plannerDays(at('2026-12-02T10:00:00'));
    expect(days).toHaveLength(14);
    expect(days[0]!.getDate()).toBe(2);
    expect(days[13]!.getDate()).toBe(15);
  });

  it('moves the time in 15-minute steps within the day', () => {
    const t = at('2026-12-02T12:00:00');
    expect(stepTime(t, 1).getMinutes()).toBe(15);
    expect(stepTime(at('2026-12-02T23:50:00'), 1).getDate()).toBe(2);
    expect(onDay(at('2026-12-05T00:00:00'), t).getDate()).toBe(5);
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
    expect(
      activeMeetup([meetup({ status: 'accepted', startsAt: '2026-12-01T10:00:00Z' })], now),
    ).toBeUndefined();
  });

  it('API errors name what to tell the member', () => {
    expect(meetupProblem(409, { code: 'meetup.active_exists' })).toBe('meetup.errors.activeExists');
    expect(meetupProblem(422, { code: 'meetup.invalid_time' })).toBe('meetup.errors.tooSoon');
    expect(meetupProblem(409, { code: 'conflict' })).toBe('meetup.errors.changed');
    expect(meetupProblem('network')).toBe('chat.errors.network');
  });
});

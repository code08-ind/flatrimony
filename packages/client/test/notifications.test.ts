import { describe, expect, it } from 'vitest';
import { badgeText, routeFor, stepClock } from '../src/notifications.js';

describe('notifications', () => {
  it('opens the screen a deep link names', () => {
    const id = '00000000-0000-4000-8000-0000000000AB';
    expect(routeFor(`flatrimony://matches/${id}`)).toEqual({
      pathname: '/chat/[matchId]',
      params: { matchId: id.toLowerCase() },
    });
    expect(routeFor('flatrimony://safety')).toBe('/profile/safety');
    expect(routeFor('flatrimony://verify')).toBe('/profile/verify');
    expect(routeFor('flatrimony://my-flat')).toBe('/my-flat');
    expect(routeFor('flatrimony://rishtas')).toBe('/rishtas');
    expect(routeFor('flatrimony://privacy')).toBe('/profile/privacy');
    expect(routeFor('flatrimony://stay')).toBe('/profile/stay');
    expect(routeFor('flatrimony://review')).toBe('/profile/review');
    expect(routeFor('flatrimony://ghar')).toBe('/ghar');
    expect(routeFor('flatrimony://ghar/chat')).toBe('/ghar/chat');
    expect(routeFor('flatrimony://move-pass')).toBe('/profile/move-pass');
    expect(routeFor('flatrimony://matches/../../etc')).toBe('/profile/notifications');
    expect(routeFor(null)).toBe('/profile/notifications');
  });

  it('badge text', () => {
    expect(badgeText(0)).toBeUndefined();
    expect(badgeText(7)).toBe('7');
    expect(badgeText(120)).toBe('99+');
  });

  it('steps a time of day, round midnight', () => {
    expect(stepClock('23:00', 30)).toBe('23:30');
    expect(stepClock('23:30', 30)).toBe('00:00');
    expect(stepClock('00:00', -30)).toBe('23:30');
  });
});

import { describe, expect, it } from 'vitest';
import { lastMessageTime, messageTime, olderThan } from '../src/when.js';

describe('when a message was sent', () => {
  const now = new Date('2026-12-22T10:00:00Z'); // 3:30 PM in India
  it('shows the time alone today, and the date before that, by India time', () => {
    expect(messageTime('2026-12-22T09:00:00Z', 'en', now)).toBe('2:30 PM');
    // 11:50 PM the evening before in India, though the same day in UTC terms is close by.
    expect(messageTime('2026-12-21T18:20:00Z', 'en', now)).toMatch(/21.*11:50 PM/);
    expect(messageTime('2026-12-21T18:40:00Z', 'en', now)).toBe('12:10 AM');
    expect(lastMessageTime('2026-12-20T09:00:00Z', 'en', now)).not.toMatch(/PM/);
  });
});

describe('olderThan', () => {
  it('compares numbers, not text, and lets anything unreadable through', () => {
    expect(olderThan('0.9.0', '0.10.0')).toBe(true);
    expect(olderThan('1.0.0', '1.0.0')).toBe(false);
    expect(olderThan('2.0.0', '1.9.9')).toBe(false);
    expect(olderThan('dev', '1.0.0')).toBe(false);
  });
});

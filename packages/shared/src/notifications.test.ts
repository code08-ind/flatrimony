import { describe, expect, it } from 'vitest';
import {
  categoryOf,
  inQuietHours,
  MarkReadRequest,
  NotificationSettings,
} from './schemas/notifications.js';

describe('notifications', () => {
  it('groups types into the categories members can mute; safety is its own', () => {
    expect(categoryOf('match.created')).toBe('matches');
    expect(categoryOf('stay.confirm_requested')).toBe('matches');
    expect(categoryOf('message.received')).toBe('messages');
    expect(categoryOf('contact.shared')).toBe('messages');
    expect(categoryOf('address.requested')).toBe('messages');
    expect(categoryOf('room.shared')).toBe('messages');
    expect(categoryOf('meetup.reminder_hour')).toBe('meetups');
    expect(categoryOf('listing.expiring')).toBe('listings');
    expect(categoryOf('verification.completed')).toBe('account');
    expect(categoryOf('safety.session_started')).toBe('safety');
    expect(categoryOf('something')).toBe('account');
  });

  it('quiet hours, across midnight or within a day', () => {
    expect(inQuietHours('23:30', '23:00', '08:00')).toBe(true);
    expect(inQuietHours('07:59', '23:00', '08:00')).toBe(true);
    expect(inQuietHours('08:00', '23:00', '08:00')).toBe(false);
    expect(inQuietHours('12:00', '23:00', '08:00')).toBe(false);
    expect(inQuietHours('14:00', '13:00', '15:00')).toBe(true);
    expect(inQuietHours('15:00', '13:00', '15:00')).toBe(false);
  });

  it('validates settings and read requests', () => {
    const ok = {
      mutedCategories: ['messages'],
      quietHours: true,
      quietStart: '22:30',
      quietEnd: '07:00',
    };
    expect(NotificationSettings.safeParse(ok).success).toBe(true);
    expect(NotificationSettings.safeParse({ ...ok, mutedCategories: ['safety'] }).success).toBe(
      false,
    );
    expect(NotificationSettings.safeParse({ ...ok, quietEnd: '22:30' }).success).toBe(false);
    expect(NotificationSettings.safeParse({ ...ok, quietStart: '24:00' }).success).toBe(false);
    expect(NotificationSettings.safeParse({ ...ok, quietStart: '23:15' }).success).toBe(false);
    expect(MarkReadRequest.safeParse({ all: true }).success).toBe(true);
    expect(MarkReadRequest.safeParse({ ids: [] }).success).toBe(false);
    expect(MarkReadRequest.safeParse({ all: false }).success).toBe(false);
  });
});

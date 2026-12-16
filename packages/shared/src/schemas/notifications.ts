/**
 * Notifications (docs/05 §8.14, §10; FR-NOTIF-01..04): the in-app centre, the unread badge, the
 * member's settings and the categories push is grouped by.
 */
import { z } from 'zod';
import { IsoDateTime, Uuid } from '../primitives.js';

/** What a member can mute. Safety is never muted and ignores quiet hours (FR-NOTIF-03). */
export const NOTIFICATION_CATEGORIES = [
  'matches',
  'messages',
  'meetups',
  'listings',
  'account',
] as const;
export const NotificationCategory = z.enum(NOTIFICATION_CATEGORIES);
export type NotificationCategory = z.infer<typeof NotificationCategory>;

/** A notification type's category ('safety' for safety types; unknown types count as account). */
export function categoryOf(type: string): NotificationCategory | 'safety' {
  const prefix = type.split('.')[0];
  switch (prefix) {
    case 'safety':
      return 'safety';
    case 'match':
    case 'stay':
      return 'matches';
    case 'message':
    case 'contact':
    case 'address':
    case 'room':
      return 'messages';
    case 'meetup':
      return 'meetups';
    case 'listing':
      return 'listings';
    default:
      return 'account';
  }
}

/** A notification in the centre. The app words it from `titleKey` and `params`. */
export const Notification = z
  .object({
    id: Uuid,
    type: z.string(),
    titleKey: z.string(),
    params: z.record(z.string(), z.unknown()),
    deepLink: z.string().nullable(),
    readAt: IsoDateTime.nullable(),
    createdAt: IsoDateTime,
  })
  .strict();
export type Notification = z.infer<typeof Notification>;

export const NotificationPage = z
  .object({
    data: z.array(Notification),
    nextCursor: z.string().nullable(),
    unreadCount: z.number().int(),
  })
  .strict();
export type NotificationPage = z.infer<typeof NotificationPage>;

export const UnreadCount = z.object({ count: z.number().int() }).strict();
export type UnreadCount = z.infer<typeof UnreadCount>;

/** `POST /notifications/read`: some (at most 100) or all of them. */
export const MarkReadRequest = z.union([
  z.object({ ids: z.array(Uuid).min(1).max(100) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
export type MarkReadRequest = z.infer<typeof MarkReadRequest>;

/** "HH:MM", 24-hour, India time, on the half hour (the app's picker moves in 30-minute steps). */
const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):(00|30)$/, 'HH:00 or HH:30');

export const NotificationSettings = z
  .object({
    mutedCategories: z.array(NotificationCategory).max(NOTIFICATION_CATEGORIES.length),
    quietHours: z.boolean(),
    quietStart: TimeOfDay,
    quietEnd: TimeOfDay,
  })
  .strict()
  .refine((s) => s.quietStart !== s.quietEnd, {
    message: 'Quiet hours start and end differ',
    path: ['quietEnd'],
  });
export type NotificationSettings = z.infer<typeof NotificationSettings>;

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  mutedCategories: [],
  quietHours: true,
  quietStart: '23:00',
  quietEnd: '08:00',
};

/** Whether "HH:MM" `at` falls in quiet hours from `start` to `end` (which may cross midnight). */
export function inQuietHours(at: string, start: string, end: string): boolean {
  return start < end ? at >= start && at < end : at >= start || at < end;
}

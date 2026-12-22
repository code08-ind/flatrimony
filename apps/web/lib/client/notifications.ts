'use client';

/**
 * The notification calls for the website (docs/05 §8.14): the centre, the unread count, marking
 * read, the settings, and appealing a decision on the member's account. The same calls as the
 * Android app (apps/mobile/src/notifications/api.ts), through this site's /api/v1; the website has
 * no push of its own.
 */
import {
  AppealCreated,
  NotificationPage,
  NotificationSettings,
  UnreadCount,
  type MarkReadRequest,
} from '@flatrimony/shared';
import { api, NetworkError } from './api';

type Result<T> = { ok: true; data: T } | { ok: false; status: number | 'network' };
type Schema<T> = { safeParse: (v: unknown) => { success: true; data: T } | { success: false } };

async function call<T>(
  path: string,
  init: Parameters<typeof api>[1],
  schema: Schema<T>,
): Promise<Result<T>> {
  try {
    const res = await api(path, init);
    const parsed = schema.safeParse(res.body);
    if (res.status >= 200 && res.status < 300 && parsed.success)
      return { ok: true, data: parsed.data };
    return { ok: false, status: res.status };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, status: 'network' };
    throw err;
  }
}

export const fetchNotifications = (cursor?: string | null) =>
  call(
    `/notifications${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
    {},
    NotificationPage,
  );
export const fetchUnread = () => call('/notifications/unread', {}, UnreadCount);
export const markRead = (which: MarkReadRequest) =>
  call('/notifications/read', { method: 'POST', body: which }, UnreadCount);
export const fetchSettings = () => call('/me/notification-settings', {}, NotificationSettings);
export const saveSettings = (s: NotificationSettings) =>
  call('/me/notification-settings', { method: 'PUT', body: s }, NotificationSettings);
export const sendAppeal = (actionId: string, message: string) =>
  call('/me/appeals', { method: 'POST', body: { actionId, message } }, AppealCreated);

/**
 * Where a notification's link opens on the website: the page for it when the website has one,
 * otherwise the notification centre itself (null).
 */
export function webRouteFor(deepLink: string | null | undefined, locale: string): string | null {
  const m = /^flatrimony:\/\/matches\/([0-9a-f-]{36})$/i.exec(deepLink ?? '');
  if (m) return `/${locale}/chat/${m[1]!.toLowerCase()}`;
  const pages: Record<string, string> = {
    'flatrimony://verify': 'verify',
    'flatrimony://my-flat': 'my-flat',
    'flatrimony://rishtas': 'rishtas',
    'flatrimony://stay': 'profile/stay',
    'flatrimony://review': 'profile/review',
    'flatrimony://ghar': 'ghar',
    'flatrimony://ghar/chat': 'ghar/chat',
  };
  const page = deepLink ? pages[deepLink] : undefined;
  return page ? `/${locale}/${page}` : null;
}

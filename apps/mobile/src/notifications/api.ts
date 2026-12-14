/**
 * The notification calls (docs/05 §8.14): the centre, the unread count, marking read, the
 * settings, and this installation's push token.
 */
import { Platform } from 'react-native';
import {
  AppealCreated,
  NotificationPage,
  NotificationSettings,
  UnreadCount,
  type MarkReadRequest,
} from '@flatrimony/shared';
import { api, NetworkError } from '../api';
import { config } from '../config';
import { getDeviceId } from '../device';

type Result<T> = { ok: true; data: T } | { ok: false; status: number | 'network' };

async function call<T>(
  path: string,
  init: Parameters<typeof api>[1],
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } } | null,
): Promise<Result<T>> {
  try {
    const res = await api(path, init);
    if (res.status >= 200 && res.status < 300) {
      if (!schema) return { ok: true, data: undefined as T };
      const parsed = schema.safeParse(res.body);
      if (parsed.success) return { ok: true, data: parsed.data };
    }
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

/** This installation and its push token (the API keeps only the device id's HMAC). */
export async function putDevice(pushToken: string | null) {
  return call<void>(
    '/devices/current',
    {
      method: 'PUT',
      body: {
        deviceId: await getDeviceId(),
        platform: Platform.OS === 'android' ? 'android' : 'web',
        appVersion: config.appVersion,
        ...(pushToken ? { pushToken } : {}),
      },
    },
    null,
  );
}

/** Sign-out: this installation stops getting the member's pushes. Best effort. */
export async function forgetDevice(): Promise<void> {
  await call<void>(
    '/devices/current',
    { method: 'DELETE', body: { deviceId: await getDeviceId() } },
    null,
  ).catch(() => undefined);
}

/** Sign-out of all devices: none of the member's phones gets pushes any more. */
export const forgetAllDevices = () => call<void>('/devices', { method: 'DELETE' }, null);

/**
 * Appeal a moderation action on the member's own account, once (PRD §9.4; docs/05 §8.13). The
 * action's id comes from its notification. 409: already appealed; 404: not theirs or a restore.
 */
export const sendAppeal = (actionId: string, message: string) =>
  call('/me/appeals', { method: 'POST', body: { actionId, message } }, AppealCreated);

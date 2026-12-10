/**
 * Notifications in Postgres (T5.7; FR-NOTIF-01..03; docs/05 §8.14, docs/04 §15.21): the member's
 * devices (push tokens), the in-app centre newest first, the unread count, marking read, and the
 * push settings (muted categories, quiet hours). Push delivery itself is the worker's.
 */
import { sql } from 'kysely';
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type Notification,
  type NotificationCategory,
  type NotificationSettings,
  type Platform,
} from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

export interface DeviceWrite {
  deviceHash: Buffer;
  platform: Platform;
  appVersion: string;
  pushToken: string | null;
}

export interface NotificationsRepository {
  /** Registers this installation for the member, with its push token (or none). */
  putDevice(userId: string, d: DeviceWrite): Promise<void>;
  /** Sign-out: this installation stops getting the member's pushes. */
  forgetDevice(userId: string, deviceHash: Buffer): Promise<void>;
  /** Sign-out of every device: none of the member's installations gets pushes any more. */
  forgetAllDevices(userId: string): Promise<void>;
  page(
    userId: string,
    cursor: { at: string; id: string } | null,
    limit: number,
  ): Promise<{ data: Notification[]; next: { at: string; id: string } | null }>;
  unreadCount(userId: string): Promise<number>;
  markRead(userId: string, which: { ids: string[] } | { all: true }): Promise<number>;
  settings(userId: string): Promise<NotificationSettings>;
  saveSettings(userId: string, s: NotificationSettings): Promise<NotificationSettings>;
}

const hhmm = (t: string) => t.slice(0, 5);

export function pgNotificationsRepository(db: Database): NotificationsRepository {
  return {
    async putDevice(userId, d) {
      await db.transaction().execute(async (tx) => {
        // A push token (and this installation) belongs to one member at a time: another account
        // signed in here before must not get this member's pushes, nor this member theirs.
        await tx
          .updateTable('devices')
          .set({ push_token: null })
          .where((eb) =>
            eb.and([
              // Not this row itself (this member, this installation): it is upserted below.
              eb.not(eb.and([eb('user_id', '=', userId), eb('device_hash', '=', d.deviceHash)])),
              d.pushToken
                ? // The token on any other row (another member's, or this member's old install).
                  eb.or([
                    eb.and([eb('user_id', '<>', userId), eb('device_hash', '=', d.deviceHash)]),
                    eb('push_token', '=', d.pushToken),
                  ])
                : eb.and([eb('user_id', '<>', userId), eb('device_hash', '=', d.deviceHash)]),
            ]),
          )
          .where('push_token', 'is not', null)
          .execute();
        await tx
          .insertInto('devices')
          .values({
            user_id: userId,
            device_hash: d.deviceHash,
            platform: d.platform,
            app_version: d.appVersion,
            push_token: d.pushToken,
          })
          .onConflict((oc) =>
            oc.columns(['user_id', 'device_hash']).doUpdateSet({
              platform: d.platform,
              app_version: d.appVersion,
              push_token: d.pushToken,
              last_seen_at: sql`now()`,
            }),
          )
          .execute();
      });
    },

    async forgetDevice(userId, deviceHash) {
      await db
        .updateTable('devices')
        .set({ push_token: null })
        .where('user_id', '=', userId)
        .where('device_hash', '=', deviceHash)
        .execute();
    },

    async forgetAllDevices(userId) {
      await db
        .updateTable('devices')
        .set({ push_token: null })
        .where('user_id', '=', userId)
        .where('push_token', 'is not', null)
        .execute();
    },

    async page(userId, cursor, limit) {
      const { rows } = await sql<{
        id: string;
        type: string;
        title_key: string;
        params: Record<string, unknown>;
        deep_link: string | null;
        read_at: Date | null;
        created_at: Date;
        at: string;
      }>`
        select id, type, title_key, params, deep_link, read_at, created_at,
               to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
          from public.notifications
         where user_id = ${userId}
           ${cursor ? sql`and (created_at, id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``}
         order by created_at desc, id desc
         limit ${limit + 1}`.execute(db);
      const more = rows.length > limit;
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        data: page.map((r) => ({
          id: r.id,
          type: r.type,
          titleKey: r.title_key,
          params: r.params,
          deepLink: r.deep_link,
          readAt: r.read_at ? r.read_at.toISOString() : null,
          createdAt: r.created_at.toISOString(),
        })),
        next: more && last ? { at: last.at, id: last.id } : null,
      };
    },

    async unreadCount(userId) {
      const r = await db
        .selectFrom('notifications')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('user_id', '=', userId)
        .where('read_at', 'is', null)
        .executeTakeFirstOrThrow();
      return r.n;
    },

    async markRead(userId, which) {
      let q = db
        .updateTable('notifications')
        .set({ read_at: sql<Date>`now()` })
        .where('user_id', '=', userId)
        .where('read_at', 'is', null);
      if ('ids' in which) q = q.where('id', 'in', which.ids);
      const r = await q.executeTakeFirst();
      return Number(r.numUpdatedRows);
    },

    async settings(userId) {
      const r = await db
        .selectFrom('notification_settings')
        .select(['muted_categories', 'quiet_hours', 'quiet_start', 'quiet_end'])
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (!r) return DEFAULT_NOTIFICATION_SETTINGS;
      return {
        mutedCategories: r.muted_categories as NotificationCategory[],
        quietHours: r.quiet_hours,
        quietStart: hhmm(r.quiet_start),
        quietEnd: hhmm(r.quiet_end),
      };
    },

    async saveSettings(userId, s) {
      const muted = [...new Set(s.mutedCategories)];
      await db
        .insertInto('notification_settings')
        .values({
          user_id: userId,
          muted_categories: muted,
          quiet_hours: s.quietHours,
          quiet_start: s.quietStart,
          quiet_end: s.quietEnd,
        })
        .onConflict((oc) =>
          oc.column('user_id').doUpdateSet({
            muted_categories: muted,
            quiet_hours: s.quietHours,
            quiet_start: s.quietStart,
            quiet_end: s.quietEnd,
            updated_at: sql`now()`,
          }),
        )
        .execute();
      return { ...s, mutedCategories: muted };
    },
  };
}

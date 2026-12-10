/**
 * Notifications and devices (T5.7; FR-NOTIF-01..03; docs/05 §8.14):
 *   PUT    /v1/devices/current            this installation and its push token (or none)
 *   DELETE /v1/devices/current            sign-out: this installation stops getting pushes
 *   DELETE /v1/devices                    sign-out of all devices: none of them gets pushes
 *   GET    /v1/notifications?cursor=      the in-app centre, newest first, with the unread count
 *   GET    /v1/notifications/unread       the unread count alone (the tab badge)
 *   POST   /v1/notifications/read         `{ ids }` or `{ all: true }`
 *   GET    /v1/me/notification-settings   muted categories and quiet hours
 *   PUT    /v1/me/notification-settings
 *
 * Push tokens and device ids are never logged; the device id is HMAC'd before it is stored.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  DeviceRegistration,
  MarkReadRequest,
  NotificationPage,
  NotificationSettings,
  UnreadCount,
} from '@flatrimony/shared';
import type { IdentifierHasher } from '../../lib/hashing.js';
import { ApiError } from '../../plugins/errors.js';
import type { NotificationsRepository } from './repository.js';

export interface NotificationRoutesOptions {
  repo: NotificationsRepository;
  hasher: IdentifierHasher;
}

const PAGE = 30;
const PageQuery = z.object({ cursor: z.string().max(200).optional() }).strict();
const ForgetDevice = z.object({ deviceId: z.string().min(8).max(200) }).strict();
const DeviceBody = DeviceRegistration.omit({ integrityToken: true });

const encodeCursor = (c: { at: string; id: string }) =>
  Buffer.from(`${c.at}|${c.id}`, 'utf8').toString('base64url');

function decodeCursor(raw: string): { at: string; id: string } {
  const [at, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
  const ok =
    !!at &&
    !!id &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at) &&
    // A real instant (not 30 February): it round-trips to the same second.
    !Number.isNaN(Date.parse(at)) &&
    new Date(Date.parse(at)).toISOString().slice(0, 19) === at.slice(0, 19) &&
    z.uuid().safeParse(id).success;
  if (!ok)
    throw new ApiError('validation.failed', {
      title: 'Validation failed',
      errors: [{ path: 'query.cursor', code: 'invalid', message: 'Unknown cursor' }],
    });
  return { at, id };
}

export const notificationRoutes: FastifyPluginAsyncZod<NotificationRoutesOptions> = async (
  app,
  opts,
) => {
  const { repo, hasher } = opts;

  app.put(
    '/devices/current',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'devices', limit: 30, windowMs: 60 * 60_000 } },
      schema: { body: DeviceBody },
    },
    async (req, reply) => {
      await repo.putDevice(req.user!.id, {
        deviceHash: hasher('device', req.body.deviceId),
        platform: req.body.platform,
        appVersion: req.body.appVersion,
        pushToken: req.body.pushToken ?? null,
      });
      req.log.info({ push: !!req.body.pushToken }, 'device registered');
      return reply.code(204).send();
    },
  );

  app.delete(
    '/devices/current',
    { onRequest: app.requireUser, schema: { body: ForgetDevice } },
    async (req, reply) => {
      await repo.forgetDevice(req.user!.id, hasher('device', req.body.deviceId));
      return reply.code(204).send();
    },
  );

  app.delete(
    '/devices',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'devices', limit: 30, windowMs: 60 * 60_000 } },
    },
    async (req, reply) => {
      await repo.forgetAllDevices(req.user!.id);
      return reply.code(204).send();
    },
  );

  app.get(
    '/notifications',
    {
      onRequest: app.requireUser,
      schema: { querystring: PageQuery, response: { 200: NotificationPage } },
    },
    async (req) => {
      const cursor = req.query.cursor ? decodeCursor(req.query.cursor) : null;
      const [page, unreadCount] = await Promise.all([
        repo.page(req.user!.id, cursor, PAGE),
        repo.unreadCount(req.user!.id),
      ]);
      return {
        data: page.data,
        nextCursor: page.next ? encodeCursor(page.next) : null,
        unreadCount,
      };
    },
  );

  app.get(
    '/notifications/unread',
    { onRequest: app.requireUser, schema: { response: { 200: UnreadCount } } },
    async (req) => ({ count: await repo.unreadCount(req.user!.id) }),
  );

  app.post(
    '/notifications/read',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'notifications-read', limit: 120, windowMs: 60_000 } },
      schema: { body: MarkReadRequest, response: { 200: UnreadCount } },
    },
    async (req) => {
      await repo.markRead(req.user!.id, req.body);
      return { count: await repo.unreadCount(req.user!.id) };
    },
  );

  app.get(
    '/me/notification-settings',
    { onRequest: app.requireUser, schema: { response: { 200: NotificationSettings } } },
    async (req) => repo.settings(req.user!.id),
  );

  app.put(
    '/me/notification-settings',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'notification-settings', limit: 30, windowMs: 60_000 } },
      schema: { body: NotificationSettings, response: { 200: NotificationSettings } },
    },
    async (req) => repo.saveSettings(req.user!.id, req.body),
  );
};

/**
 * The 100ms provider for live video tours (T16.4): the REST client lives in
 * `@flatrimony/video-hms` (shared with the worker); this maps its failures to the API's.
 */
import { HmsError, hmsProvider, type HmsConfig } from '@flatrimony/video-hms';
import { ApiError } from '../../plugins/errors.js';
import type { VideoProvider } from './routes.js';

export function hmsVideoProvider(cfg: HmsConfig): VideoProvider {
  const hms = hmsProvider(cfg);
  const unavailable = (err: unknown) =>
    err instanceof HmsError
      ? new ApiError('upstream.unavailable', { title: 'Video tours are not available right now' })
      : err;
  return {
    name: hms.name,
    async createRoom(minutes, signal) {
      return hms.createRoom(minutes, signal).catch((err: unknown) => {
        throw unavailable(err);
      });
    },
    async joinUrl(roomRef, userId) {
      return hms.joinUrl(roomRef, userId).catch((err: unknown) => {
        throw unavailable(err);
      });
    },
    // Close failures keep their HmsError (status) for the caller's log and the worker's retry.
    closeRoom: (roomRef, signal) => hms.closeRoom(roomRef, signal),
  };
}

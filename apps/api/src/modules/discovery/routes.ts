/**
 * Discovery (T4.4; docs/05 §8.7; FR-DISC-01, 04, 05, 11, 12; FR-SAFE-04):
 *   GET /v1/discover/deck?mode=rooms|people&limit=&cursor=   ranked cards for swiping
 *   GET /v1/discover/list?…&areaId=&maxRentInr=               the same ranking; filters only narrow
 *   GET /v1/discover/map?mode=rooms&bbox=minLng,minLat,maxLng,maxLat   approximate pins (≤ 200)
 *   GET /v1/discover/empty-hints?mode=                          why the deck is empty, and a fix
 *   GET /v1/profiles/:userId?listing=                           a member as the caller may see them,
 *                                                               and that live room of theirs, whole
 * Everything another member shows goes through the candidate SQL's hard filters and the women-only
 * response filter; a profile the caller may not see is 404 (never "forbidden": no existence leak).
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { rishtaFacts } from '@flatrimony/matching';
import {
  DeckPage,
  DeckQuery,
  DiscoveryMode,
  EmptyHints,
  ListQuery,
  MapPins,
  MapQuery,
  ProfileDetail,
  type EmptyHint,
} from '@flatrimony/shared';
import type { PhotoStorage } from '../../lib/photo-storage.js';
import type { VideoStorage } from '../../lib/video-storage.js';
import { ApiError } from '../../plugins/errors.js';
import { localeOf } from '../../lib/locale.js';
import { rishtaReport } from './labels.js';
import { MAX_PREFERENCE_AREAS, type DiscoveryRepository, type ViewerFacts } from './repository.js';
import {
  asMatchProfile,
  deckItems,
  deckPage,
  liveItems,
  preferencesAllow,
  publicProfiles,
  roomDetail,
  visibleMember,
  type Deps,
} from './service.js';

export interface DiscoveryRoutesOptions {
  repo: DiscoveryRepository;
  photos?: PhotoStorage;
  listingPhotos?: PhotoStorage;
  /** Walkthrough videos, shown on a room's page (FR-LST-05). */
  videos?: Pick<VideoStorage, 'signedUrls'>;
  now?: () => number;
}

/** The same day a calendar month later, or the month's last day ("2026-01-31" → "2026-02-28"). */
export function monthLater(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

const notFound = () => new ApiError('not_found', { title: 'Profile not found' });

export const discoveryRoutes: FastifyPluginAsyncZod<DiscoveryRoutesOptions> = async (app, opts) => {
  const deps: Deps = {
    repo: opts.repo,
    ...(opts.photos ? { photos: opts.photos } : {}),
    ...(opts.listingPhotos ? { listingPhotos: opts.listingPhotos } : {}),
    ...(opts.videos ? { videos: opts.videos } : {}),
    now: opts.now ?? Date.now,
  };

  /** The caller, ready to discover: a finished profile, not suspended. */
  async function viewerOf(userId: string): Promise<ViewerFacts> {
    const viewer = await deps.repo.viewer(userId);
    if (!viewer)
      throw new ApiError('profile.incomplete', { title: 'Finish your Flat Biodata first' });
    if (viewer.suspended) throw new ApiError('account.suspended', { title: 'Account suspended' });
    return viewer;
  }

  /** docs/05 §8.7: rooms are for members looking for one; people for everyone. */
  function checkMode(viewer: ViewerFacts, mode: DiscoveryMode) {
    if (mode === 'rooms' && viewer.intent === 'have_room')
      throw new ApiError('validation.failed', {
        title: 'Validation failed',
        errors: [
          {
            path: 'querystring.mode',
            code: 'mode_not_available',
            message: 'Rooms are for members looking for one',
          },
        ],
      });
  }

  app.get(
    '/discover/deck',
    { onRequest: app.requireUser, schema: { querystring: DeckQuery, response: { 200: DeckPage } } },
    async (req, reply) => {
      const viewer = await viewerOf(req.user!.id);
      checkMode(viewer, req.query.mode);
      const deck = await deckItems(deps, viewer, req.query.mode);
      const page = await deckPage(deps, viewer, deck, {
        limit: req.query.limit,
        ...(req.query.cursor ? { cursor: req.query.cursor } : {}),
        locale: localeOf(req.headers['accept-language']),
      });
      reply.header('cache-control', 'private, no-store');
      return {
        data: page.cards,
        page: { nextCursor: page.nextCursor, hasMore: page.nextCursor !== null },
      };
    },
  );

  app.get(
    '/discover/list',
    { onRequest: app.requireUser, schema: { querystring: ListQuery, response: { 200: DeckPage } } },
    async (req, reply) => {
      const viewer = await viewerOf(req.user!.id);
      const { mode, areaId, maxRentInr } = req.query;
      checkMode(viewer, mode);
      if (mode === 'people' && (areaId !== undefined || maxRentInr !== undefined))
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            {
              path: 'querystring',
              code: 'rooms_only',
              message: 'Area and rent filters are for rooms',
            },
          ],
        });
      const deck = await deckItems(deps, viewer, mode);
      let items = deck.items;
      if (areaId !== undefined || maxRentInr !== undefined) {
        // Narrowing only: the same ranked deck, fewer rooms.
        const rooms = await deps.repo.rooms(
          items.flatMap((i) => (i.listingId ? [i.listingId] : [])),
        );
        items = items.filter((i) => {
          const room = i.listingId ? rooms.get(i.listingId) : undefined;
          return (
            !!room &&
            (areaId === undefined || room.area.id === areaId) &&
            (maxRentInr === undefined || room.rentPerPersonInr <= maxRentInr)
          );
        });
      }
      const page = await deckPage(
        deps,
        viewer,
        {
          items,
          builtAt: deck.builtAt,
          key: `${deck.builtAt}|${areaId ?? ''}|${maxRentInr ?? ''}`,
        },
        {
          limit: req.query.limit,
          ...(req.query.cursor ? { cursor: req.query.cursor } : {}),
          locale: localeOf(req.headers['accept-language']),
        },
      );
      reply.header('cache-control', 'private, no-store');
      return {
        data: page.cards,
        page: { nextCursor: page.nextCursor, hasMore: page.nextCursor !== null },
      };
    },
  );

  app.get(
    '/discover/map',
    {
      onRequest: app.requireUser,
      // Panning a map asks again and again, and each answer re-checks a whole deck.
      config: { rateLimit: { bucket: 'discover-map', limit: 30, windowMs: 60_000 } },
      schema: { querystring: MapQuery, response: { 200: MapPins } },
    },
    async (req, reply) => {
      const viewer = await viewerOf(req.user!.id);
      checkMode(viewer, 'rooms');
      const [minLng, minLat, maxLng, maxLat] = req.query.bbox;
      if (minLng >= maxLng || minLat >= maxLat)
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            {
              path: 'querystring.bbox',
              code: 'invalid_bbox',
              message: 'minLng,minLat,maxLng,maxLat',
            },
          ],
        });
      // The same live checks as the cards: swipes, blocks, pauses, suspensions, women-only.
      const items = await liveItems(deps, viewer, (await deckItems(deps, viewer, 'rooms')).items);
      const rooms = await deps.repo.rooms(items.flatMap((i) => (i.listingId ? [i.listingId] : [])));
      const pins = [];
      for (const i of items) {
        const room = i.listingId ? rooms.get(i.listingId) : undefined;
        if (!room) continue;
        const { lat, lng } = room.approxLocation;
        if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) continue;
        pins.push({
          listingId: room.id,
          ownerId: room.ownerId,
          approxLocation: room.approxLocation,
          rentPerPersonInr: room.rentPerPersonInr,
          score: i.score,
        });
        if (pins.length === 200) break;
      }
      reply.header('cache-control', 'private, no-store');
      return { pins };
    },
  );

  app.get(
    '/discover/empty-hints',
    {
      onRequest: app.requireUser,
      schema: {
        querystring: z.object({ mode: DiscoveryMode }).strict(),
        response: { 200: EmptyHints },
      },
    },
    async (req) => {
      const viewer = await deps.repo.viewer(req.user!.id);
      if (!viewer) return { hints: [{ code: 'complete_profile' as const }] };
      if (viewer.suspended) throw new ApiError('account.suspended', { title: 'Account suspended' });
      const { mode } = req.query;
      checkMode(viewer, mode);
      const now = (await deps.repo.candidates(viewer.id, mode)).length;
      const hints: EmptyHint[] = [];
      // Budget up by a quarter (within the app's ₹2,00,000 ceiling).
      const toMaxInr = Math.min(200_000, Math.ceil((viewer.budget.maxInr * 1.25) / 500) * 500);
      if (toMaxInr > viewer.budget.maxInr) {
        const more = (await deps.repo.countIf(viewer.id, mode, { budgetMaxInr: toMaxInr })) - now;
        if (more > 0) hints.push({ code: 'widen_budget', toMaxInr, estimatedMore: more });
      }
      // Move-in window a month later.
      const toDate = monthLater(viewer.moveInTo);
      const later = (await deps.repo.countIf(viewer.id, mode, { moveInTo: toDate })) - now;
      if (later > 0) hints.push({ code: 'widen_move_in', toDate, estimatedMore: later });
      // More areas, while the member has fewer than 3: counted with the nearest ones they lack.
      // With all 3 there is nothing to add: a room published between the two counts is not a hint.
      if (viewer.areaIds.length < MAX_PREFERENCE_AREAS) {
        const nearby = (await deps.repo.countIf(viewer.id, mode, { nearestAreas: true })) - now;
        if (nearby > 0) hints.push({ code: 'add_areas', estimatedMore: nearby });
      }
      if (!viewer.isIdentityVerified) hints.push({ code: 'verify_identity' });
      if (hints.length === 0) hints.push({ code: 'check_back_later' });
      return { hints };
    },
  );

  app.get(
    '/profiles/:userId',
    {
      onRequest: app.requireUser,
      schema: {
        params: z.object({ userId: z.uuid() }),
        querystring: z.object({ listing: z.uuid().optional() }).strict(),
        response: { 200: ProfileDetail },
      },
    },
    async (req, reply) => {
      const viewer = await viewerOf(req.user!.id);
      const targetId = req.params.userId;
      if (targetId === viewer.id) throw notFound(); // the caller's own profile is /me
      const target = (await deps.repo.members([targetId])).get(targetId);
      if (!target || !visibleMember(viewer, target)) throw notFound();
      if (await deps.repo.blockedEitherWay(viewer.id, targetId)) throw notFound();
      // Hidden while paused or suspended, or by a flatmate-gender preference either way (the same
      // rule as the deck: a link is no way around it), except from the people they matched with.
      const hidden = (await deps.repo.isHidden(targetId)) || !preferencesAllow(viewer, target);
      const matched = await deps.repo.shareMatch(viewer.id, targetId);
      if (hidden && !matched) throw notFound();
      const locale = localeOf(req.headers['accept-language']);
      const profile = (await publicProfiles(deps, [target], locale)).get(targetId)!;
      // References only for someone in an open match with them (FR-PASS-05).
      const references =
        matched && deps.repo.references ? await deps.repo.references(targetId) : undefined;
      const room = req.query.listing
        ? await roomDetail(deps, req.query.listing, targetId, locale)
        : undefined;
      reply.header('cache-control', 'private, no-store');
      return {
        profile,
        ...(room ? { room } : {}),
        ...(references ? { references } : {}),
        rishta: rishtaReport(
          rishtaFacts(asMatchProfile(viewer), asMatchProfile(target)),
          localeOf(req.headers['accept-language']),
        ),
      };
    },
  );
};

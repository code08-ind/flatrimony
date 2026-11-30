/**
 * Swipes (T4.5; FR-DISC-06, 08, 09, 12; docs/05 §8.8):
 *   POST /v1/swipes                 { targetUserId, listingId?, action, note? } (Idempotency-Key)
 *                                   → { matched, match?, remainingLikesToday }
 *   GET  /v1/likes/received/count   → { count }
 * A swipe must be on a card of the caller's own deck, checked again now (the same hard filters,
 * deal-breakers, women-only rule, blocks and preferences as the deck): anything else is 404, so a
 * hand-made request can neither reach someone outside the caller's filters nor learn who exists.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { rishtaFacts } from '@flatrimony/matching';
import type { Locale } from '@flatrimony/i18n';
import { LikesReceivedCount, RATE_LIMITS, SwipeRequest, SwipeResponse } from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import { rishtaReport } from './labels.js';
import type { DiscoveryRepository } from './repository.js';
import { asMatchProfile, deckItems, liveItems, type Deps } from './service.js';
import type { SwipeRepository } from './swipes-repository.js';
import type { PhotoStorage } from '../../lib/photo-storage.js';

export interface SwipeRoutesOptions {
  repo: DiscoveryRepository;
  swipes: SwipeRepository;
  photos?: PhotoStorage;
  now?: () => number;
}

const localeOf = (header: string | string[] | undefined): Locale =>
  (Array.isArray(header) ? header[0] : header)?.toLowerCase().startsWith('hi') ? 'hi' : 'en';

const notFound = () => new ApiError('not_found', { title: 'This card is not available' });

export const swipeRoutes: FastifyPluginAsyncZod<SwipeRoutesOptions> = async (app, opts) => {
  const deps: Deps = { repo: opts.repo, now: opts.now ?? Date.now };

  app.post(
    '/swipes',
    {
      onRequest: app.requireUser,
      config: {
        idempotent: true,
        rateLimit: {
          bucket: 'swipes',
          limit: RATE_LIMITS.swipes.limit,
          windowMs: RATE_LIMITS.swipes.windowMs,
        },
      },
      schema: { body: SwipeRequest, response: { 200: SwipeResponse } },
    },
    async (req) => {
      const { targetUserId, action } = req.body;
      const listingId = req.body.listingId ?? null;
      // A super like (with or without a note) is a Move Pass feature (FR-PAY-01, v1.1).
      if (action === 'super_like' || req.body.note !== undefined)
        throw new ApiError('entitlement.required', {
          title: 'Super likes come with Move Pass',
          detail: 'Like the card instead.',
        });

      const viewer = await deps.repo.viewer(req.user!.id);
      if (!viewer)
        throw new ApiError('profile.incomplete', { title: 'Finish your Flat Biodata first' });
      if (viewer.suspended) throw new ApiError('account.suspended', { title: 'Account suspended' });
      if (listingId !== null && viewer.intent === 'have_room')
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            {
              path: 'body.listingId',
              code: 'mode_not_available',
              message: 'Rooms are for members looking for one',
            },
          ],
        });

      if (targetUserId === viewer.id) throw notFound();
      // The card must be on the caller's deck and still showable now. A member who arrived after
      // the deck was cached gets one fresh build before the answer is "not available".
      const mode = listingId === null ? 'people' : 'rooms';
      const find = (items: Awaited<ReturnType<typeof deckItems>>['items']) =>
        items.find((i) => i.targetId === targetUserId && i.listingId === listingId);
      const item =
        find((await deckItems(deps, viewer, mode)).items) ??
        find((await deckItems(deps, viewer, mode, { fresh: true })).items);
      if (!item) throw notFound();
      const [live] = await liveItems(deps, viewer, [item]);
      if (!live) {
        // Swiped already (a like, or a pass in the last 30 days) is a conflict, not "gone".
        const swiped = await deps.repo.swipedSince(viewer.id, [item]);
        if (swiped.size > 0)
          throw new ApiError('swipe.already_swiped', { title: 'You already answered this card' });
        throw notFound();
      }
      // FR-DISC-12: a gendered room is locked until the viewer verifies; passing is fine.
      if (item.locked && action === 'like')
        throw new ApiError('verification.required', {
          title: 'Verify to like this room',
          detail: 'Rooms for women or men only need a DigiLocker-verified gender.',
        });

      const target = (await deps.repo.members([targetUserId])).get(targetUserId);
      if (!target) throw notFound();
      const facts = rishtaFacts(asMatchProfile(viewer), asMatchProfile(target));
      const outcome = await opts.swipes.swipe({
        swiperId: viewer.id,
        targetId: targetUserId,
        listingId,
        action,
        score: facts.score,
        breakdown: facts,
      });
      if (outcome.status === 'already_swiped')
        throw new ApiError('swipe.already_swiped', { title: 'You already answered this card' });
      if (outcome.status === 'limit_reached')
        throw new ApiError('swipe.daily_limit_reached', {
          title: 'That is all the likes for today',
          detail: 'New likes are available after midnight.',
        });

      const remainingLikesToday = Math.max(0, outcome.limit - outcome.likesToday);
      const match = outcome.matches.find((m) => m.listingId === listingId) ?? outcome.matches[0];
      req.log.info({ action, room: listingId !== null, matched: !!match }, 'swipe recorded');
      if (!match) return { matched: false, remainingLikesToday };
      return {
        matched: true,
        match: {
          id: match.id,
          status: match.status as 'matched',
          listingId: match.listingId,
          rishta: rishtaReport(facts, localeOf(req.headers['accept-language'])),
        },
        remainingLikesToday,
      };
    },
  );

  app.get(
    '/likes/received/count',
    { onRequest: app.requireUser, schema: { response: { 200: LikesReceivedCount } } },
    async (req, reply) => {
      reply.header('cache-control', 'private, no-store');
      return { count: await opts.swipes.likesReceivedCount(req.user!.id) };
    },
  );
};

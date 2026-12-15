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
import {
  LikesReceived,
  LikesReceivedCount,
  RewindResponse,
  RATE_LIMITS,
  SwipeRequest,
  SwipeResponse,
  checkMessage,
} from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import { localeOf } from '../../lib/locale.js';
import { rishtaReport } from './labels.js';
import { cardKey, type DiscoveryRepository } from './repository.js';
import {
  asMatchProfile,
  deckItems,
  liveItems,
  publicProfiles,
  visibleMember,
  type Deps,
} from './service.js';
import type { SwipeRepository } from './swipes-repository.js';
import type { PhotoStorage } from '../../lib/photo-storage.js';

export interface SwipeRoutesOptions {
  repo: DiscoveryRepository;
  swipes: SwipeRepository;
  photos?: PhotoStorage;
  now?: () => number;
  /** Move Pass (FR-PAY-01): super likes with a note and no daily limit. */
  movePass?: (userId: string) => Promise<boolean>;
}

/** A swipe on a card missing from the cached deck rebuilds it only if the deck is older than this. */
const FRESH_AFTER_MS = 60_000;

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
      // Move Pass (FR-PAY-01): super likes (with a note) and no daily like limit.
      const movePass = opts.movePass ? await opts.movePass(req.user!.id) : false;
      if ((action === 'super_like' || req.body.note !== undefined) && !movePass)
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
      // Already answered: say so (the deck no longer has the card). This card only: a like on one
      // of an owner's rooms does not answer their others.
      const card = { targetId: targetUserId, listingId };
      if ((await deps.repo.swipedSince(viewer.id, [card])).has(cardKey(card)))
        throw new ApiError('swipe.already_swiped', { title: 'You already answered this card' });
      const find = (items: Awaited<ReturnType<typeof deckItems>>['items']) =>
        items.find((i) => i.targetId === targetUserId && i.listingId === listingId);
      const first = await deckItems(deps, viewer, mode);
      // One rebuild at most a minute, and never right after a build (made-up ids cannot force
      // repeated rebuilds, and the member's paging is not reset each time).
      const item =
        find(first.items) ??
        (deps.now() - first.builtAt > FRESH_AFTER_MS
          ? find((await deckItems(deps, viewer, mode, { fresh: true })).items)
          : undefined);
      if (!item) throw notFound();
      const [live] = await liveItems(deps, viewer, [item]);
      if (!live) throw notFound();

      const target = (await deps.repo.members([targetUserId])).get(targetUserId);
      if (!target) throw notFound();
      const facts = rishtaFacts(asMatchProfile(viewer), asMatchProfile(target));
      const outcome = await opts.swipes.swipe({
        swiperId: viewer.id,
        targetId: targetUserId,
        listingId,
        action,
        // The note is text the other member reads: contact details are hidden, as in chat.
        note: req.body.note ? checkMessage(req.body.note, { early: true }).body : null,
        unlimited: movePass,
        score: facts.score,
        breakdown: facts,
        swiperGender: viewer.isIdentityVerified ? viewer.verifiedGender : null,
      });
      if (outcome.status === 'room_unavailable' || outcome.status === 'gone') throw notFound();
      // FR-DISC-12: a gendered room is locked until the viewer verifies; passing is fine.
      if (outcome.status === 'locked')
        throw new ApiError('verification.required', {
          title: 'Verify to like this room',
          detail: 'Rooms for women or men only need a DigiLocker-verified gender.',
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
      const locale = localeOf(req.headers['accept-language']);
      const rishta = rishtaReport(facts, locale);
      const shown = (m: (typeof outcome.matches)[number]) => ({
        id: m.id,
        status: m.status as 'matched',
        listingId: m.listingId,
        rishta,
      });
      return {
        matched: true,
        match: shown(match),
        // An owner's like can complete a match for each of their rooms the seeker liked.
        matches: outcome.matches.map(shown),
        remainingLikesToday,
      };
    },
  );

  const needsMovePass = async (userId: string) => {
    if (!(opts.movePass && (await opts.movePass(userId))))
      throw new ApiError('entitlement.required', {
        title: 'This comes with Move Pass',
        detail: 'See who liked you and undo a swipe with Move Pass.',
      });
  };

  // Move Pass (FR-PAY-01): who liked the member, as cards they can open.
  app.get(
    '/likes/received',
    { onRequest: app.requireUser, schema: { response: { 200: LikesReceived } } },
    async (req, reply) => {
      const userId = req.user!.id;
      await needsMovePass(userId);
      reply.header('cache-control', 'private, no-store');
      const viewer = await deps.repo.viewer(userId);
      if (!viewer)
        throw new ApiError('profile.incomplete', { title: 'Finish your Flat Biodata first' });
      const likes = await opts.swipes.likesReceived(userId);
      const people = await deps.repo.members(likes.map((l) => l.swiperId));
      // The deck's visibility rules hold here too (women-only, a block was already left out).
      const visible = [...people.values()].filter((m) => visibleMember(viewer, m));
      const cards = await publicProfiles(
        { ...deps, ...(opts.photos ? { photos: opts.photos } : {}) },
        visible,
        localeOf(req.headers['accept-language']),
      );
      return {
        data: likes.flatMap((l) => {
          const person = cards.get(l.swiperId);
          return person
            ? [
                {
                  person,
                  likedAt: l.likedAt.toISOString(),
                  superLike: l.superLike,
                  note: l.note,
                  listingId: l.listingId,
                },
              ]
            : [];
        }),
      };
    },
  );

  // Move Pass (FR-PAY-01): undo the last swipe within 10 minutes, unless it made a match.
  app.post(
    '/swipes/rewind',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'rewinds', limit: 30, windowMs: 60 * 60_000 } },
      schema: { response: { 200: RewindResponse } },
    },
    async (req) => {
      const userId = req.user!.id;
      await needsMovePass(userId);
      const out = await opts.swipes.rewind(userId);
      if (out.status === 'none')
        throw new ApiError('swipe.nothing_to_rewind', {
          title: 'Nothing to undo',
          detail: 'Only your last swipe in the last 10 minutes, and not one that made a match.',
        });
      req.log.info({ action: out.action, room: out.listingId !== null }, 'swipe rewound');
      return { targetUserId: out.targetId, listingId: out.listingId, action: out.action };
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

/**
 * Matches and messages (T5.2; FR-CHAT-01..05; docs/05 §8.9–8.10):
 *   GET  /v1/matches?status=active|closed&cursor=   the Rishtas list, newest chat first
 *   GET  /v1/matches/{matchId}                      one match (the chat header, the Rishta report)
 *   GET  /v1/matches/{matchId}/messages?cursor=     newest first; the other member's arrive "delivered"
 *   POST /v1/matches/{matchId}/messages/image-upload-url  where to upload one photo (FR-CHAT-02)
 *   POST /v1/matches/{matchId}/messages             send text or an uploaded photo (Idempotency-Key;
 *                                                   both members verified)
 *   POST /v1/matches/{matchId}/read                 { upToMessageId }: read receipts
 *   GET  /v1/matches/{matchId}/house-rules          the house-rules quiz (FR-CHAT-09): mine, and
 *                                                   theirs only once I have answered
 *   PUT  /v1/matches/{matchId}/house-rules          my answers (an open match, both verified)
 *
 * Anyone but the match's two members gets 404 (no existence leak), and so does a member of a
 * closed match for its messages (unmatching ends the chat for both, FR-CHAT-07) or of a match with
 * a block either way. Sending needs both members DigiLocker-verified (FR-CHAT-01), an open match,
 * and, for new accounts, room under the daily new-conversation cap (FR-CHAT-04). Content checks
 * (FR-CHAT-05) mask contact details early in a chat and flag scam words for the recipient. Logs
 * carry ids and outcomes only, never message text.
 *
 * Photos (FR-CHAT-02, P1) go to the private `chat-images` bucket: the original to a staging key
 * (removed at once), re-encoded without metadata (no EXIF or GPS) as `<matchId>/<uuid>.webp`, and
 * shown to the two members only through 1-hour signed URLs. They are purged with the chat.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { RishtaFacts } from '@flatrimony/matching';
import {
  HouseRules,
  HouseRulesAnswers,
  MatchDetail,
  MatchesQuery,
  MatchPage,
  Message,
  MessagePage,
  MessagesQuery,
  PhotoUploadUrlRequest,
  PhotoUploadUrlResponse,
  ChatPhotoStatus,
  QueuedPhotoStatus,
  RATE_LIMITS,
  ReadRequest,
  ReadResponse,
  SendMessageRequest,
  wantsAsync,
  type MatchSummary,
} from '@flatrimony/shared';
import { ApiError } from '../../plugins/errors.js';
import { localeOf } from '../../lib/locale.js';
import { ImageError, processPhoto, withImageSlot } from '../../lib/image.js';
import { judgePhoto, type ImageModerator } from '../../lib/image-moderation.js';
import type { MediaRunner } from '../../lib/media-runner.js';
import { queuedStatus, UploadConflict, type MediaUploadsRepository } from '../me/media-uploads.js';
import { UPLOAD_URL_TTL_SECONDS, type PhotoStorage } from '../../lib/photo-storage.js';
import { rishtaReport } from '../discovery/labels.js';
import type { ChatRepository, MatchRow, MessageRow } from './repository.js';

/** `<uuid>/uploads/<uuid>/<uuid>`: a fixed pattern, compared part by part (no regex built from input). */
const STAGED_KEY =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ChatRoutesOptions {
  repo: ChatRepository;
  /** Profile photos (signed URLs for the list); without it photos are left out. */
  photos?: PhotoStorage;
  /** Photos sent in chats (the chat-images bucket); without it photos cannot be sent. */
  chatImages?: PhotoStorage;
  /**
   * Photos processed off the request path (`Prefer: respond-async`): the queue and its runner.
   * Without them a photo is always processed in the request.
   */
  uploads?: MediaUploadsRepository;
  media?: Pick<MediaRunner, 'kick'>;
  /** The automatic photo check (FR-BIO-07); null: none (the vendor is Blocked). */
  moderator?: ImageModerator | null;
  now?: () => number;
}

const MatchParams = z.object({ matchId: z.uuid() }).strict();

const notFound = () => new ApiError('not_found', { title: 'This chat is not available' });

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url').toString('utf8');

/** Cursor parts, or a 422 for a cursor this API did not make. */
function parseCursor(cursor: string, parts: number): string[] {
  const values = unb64(cursor).split('|');
  if (values.length !== parts)
    throw new ApiError('validation.failed', {
      title: 'Validation failed',
      errors: [{ path: 'query.cursor', code: 'invalid', message: 'Unknown cursor' }],
    });
  return values;
}

/** A cursor's timestamp: ISO 8601 UTC with microseconds, exactly as this API writes them. */
const validDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(s) || Number.isNaN(Date.parse(s)))
    throw new ApiError('validation.failed', {
      title: 'Validation failed',
      errors: [{ path: 'query.cursor', code: 'invalid', message: 'Unknown cursor' }],
    });
  return s;
};

/**
 * The match's Rishta report facts from the caller's side. They were computed for the member whose
 * like made the match (`youId`): the other member gets the biggest gap's "you" and "them" swapped.
 * A report stored without `youId` (before T5.2) cannot tell, so it leaves the gap out.
 */
function asCaller(breakdown: unknown, callerId: string): RishtaFacts {
  const { youId, ...facts } = breakdown as RishtaFacts & { youId?: string };
  if (!facts.biggestGap || youId === callerId) return facts;
  if (youId === undefined) return { ...facts, biggestGap: undefined } as RishtaFacts;
  return {
    ...facts,
    biggestGap: { ...facts.biggestGap, you: facts.biggestGap.them, them: facts.biggestGap.you },
  };
}

// Characters that render as nothing although Unicode calls them letters or symbols (Hangul and
// Braille blanks); text made only of these, marks and format characters has nothing to read.
const BLANK_LOOKALIKES = new Set([0x115f, 0x1160, 0x3164, 0xffa0, 0x2800]);
const hasVisibleText = (s: string) =>
  [...s].some(
    (ch) => /[\p{L}\p{N}\p{S}\p{P}]/u.test(ch) && !BLANK_LOOKALIKES.has(ch.codePointAt(0)!),
  );
// Direction overrides reorder what the reader sees (a spoofing trick): never stored.
const BIDI_OVERRIDE = /[\u202a-\u202e\u2066-\u2069]/u;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const chatRoutes: FastifyPluginAsyncZod<ChatRoutesOptions> = async (app, opts) => {
  const { repo } = opts;
  const now = opts.now ?? Date.now;

  /** The match for one of its members, or 404. */
  async function memberMatch(matchId: string, callerId: string): Promise<MatchRow> {
    const match = await repo.match(matchId, callerId);
    if (!match || match.blocked) throw notFound();
    return match;
  }

  const chatBlocker = (m: MatchRow): MatchSummary['chatBlocker'] =>
    m.status === 'closed'
      ? 'match.closed'
      : !m.callerVerified
        ? 'verification.required'
        : !m.other.verified
          ? 'verification.other_party_pending'
          : null;

  async function photoUrls(rows: MatchRow[]): Promise<Map<string, string>> {
    const keys = rows.map((r) => r.other.photoPath).filter((k): k is string => k !== null);
    if (!opts.photos || keys.length === 0) return new Map();
    try {
      return await opts.photos.signedUrls(keys);
    } catch {
      // A Storage outage leaves the photos out rather than failing the list.
      return new Map();
    }
  }

  const summary = (m: MatchRow, urls: Map<string, string>): MatchSummary => ({
    id: m.id,
    kind: m.kind,
    status: m.status,
    other: {
      id: m.other.id,
      displayName: m.other.displayName,
      photoUrl: m.other.photoPath ? (urls.get(m.other.photoPath) ?? null) : null,
      verified: m.other.verified,
    },
    listing: m.listingId && m.listingTitle ? { id: m.listingId, title: m.listingTitle } : null,
    lastMessage:
      m.status === 'closed' || !m.lastMessage
        ? null
        : {
            senderId: m.lastMessage.senderId,
            kind: m.lastMessage.kind as Message['kind'],
            body: m.lastMessage.deleted ? null : m.lastMessage.body,
            deleted: m.lastMessage.deleted,
            warning: !m.lastMessage.deleted && m.lastMessage.warning,
            createdAt: m.lastMessage.createdAt.toISOString(),
          },
    unreadCount: m.status === 'closed' ? 0 : m.unreadCount,
    chatBlocker: chatBlocker(m),
    createdAt: m.createdAt.toISOString(),
    lastMessageAt: m.lastMessageAt?.toISOString() ?? null,
  });

  /** The stored image of an image message (its storage key and size), if any. */
  const imageOf = (r: MessageRow) =>
    r.kind === 'image' && r.deletedAt === null
      ? (r.metadata.image as { key: string; width: number; height: number } | undefined)
      : undefined;

  /** 1-hour signed URLs for the image messages among these (none if Storage is out of reach). */
  async function imageUrls(rows: MessageRow[]): Promise<Map<string, string>> {
    const keys = rows.map((r) => imageOf(r)?.key).filter((k): k is string => !!k);
    if (!opts.chatImages || keys.length === 0) return new Map();
    try {
      return await opts.chatImages.signedUrls(keys);
    } catch {
      return new Map();
    }
  }

  /** A message as the caller sees it: the warning to the recipient, "masked" to the sender. */
  function shown(r: MessageRow, callerId: string, urls = new Map<string, string>()): Message {
    const { masked, ...rest } = r.metadata;
    const image = imageOf(r);
    // An image's storage key never leaves the API: the members get a signed URL and the size.
    const metadata = image
      ? { url: urls.get(image.key) ?? null, width: image.width, height: image.height }
      : r.kind === 'image'
        ? {}
        : rest;
    const deleted = r.deletedAt !== null;
    return {
      id: r.id,
      matchId: r.matchId,
      senderId: r.senderId,
      kind: r.kind,
      body: deleted ? null : r.body,
      metadata: deleted ? {} : metadata,
      createdAt: r.createdAt.toISOString(),
      deliveredAt: r.deliveredAt?.toISOString() ?? null,
      readAt: r.readAt?.toISOString() ?? null,
      deleted,
      warning: !deleted && r.isFlagged && r.senderId !== null && r.senderId !== callerId,
      masked: !deleted && masked === true && r.senderId === callerId,
      clientId: r.senderId === callerId ? r.clientId : null,
    };
  }

  app.get(
    '/matches',
    {
      onRequest: app.requireUser,
      schema: { querystring: MatchesQuery, response: { 200: MatchPage } },
    },
    async (req) => {
      const { status, limit, cursor } = req.query;
      let after: { at: string | null; created: string; id: string } | undefined;
      if (cursor) {
        const [at, created, id] = parseCursor(cursor, 3) as [string, string, string];
        if (!UUID.test(id))
          throw new ApiError('validation.failed', {
            title: 'Validation failed',
            errors: [{ path: 'query.cursor', code: 'invalid', message: 'Unknown cursor' }],
          });
        after = { at: at === '' ? null : validDate(at), created: validDate(created), id };
      }
      const rows = await repo.matches(req.user!.id, {
        closed: status === 'closed',
        limit: limit + 1,
        ...(after ? { after } : {}),
      });
      const page = rows.slice(0, limit);
      const urls = await photoUrls(page);
      const last = page[page.length - 1];
      const hasMore = rows.length > limit;
      return {
        data: page.map((m) => summary(m, urls)),
        page: {
          hasMore,
          nextCursor:
            hasMore && last
              ? b64(`${last.cursorLast ?? ''}|${last.cursorCreated}|${last.id}`)
              : null,
        },
      };
    },
  );

  app.get(
    '/matches/:matchId',
    {
      onRequest: app.requireUser,
      schema: { params: MatchParams, response: { 200: MatchDetail } },
    },
    async (req) => {
      const match = await memberMatch(req.params.matchId, req.user!.id);
      const urls = await photoUrls([match]);
      return {
        ...summary(match, urls),
        rishta: rishtaReport(
          asCaller(match.breakdown, req.user!.id),
          localeOf(req.headers['accept-language']),
        ),
      };
    },
  );

  app.get(
    '/matches/:matchId/messages',
    {
      onRequest: app.requireUser,
      schema: { params: MatchParams, querystring: MessagesQuery, response: { 200: MessagePage } },
    },
    async (req) => {
      const callerId = req.user!.id;
      const match = await memberMatch(req.params.matchId, callerId);
      // FR-CHAT-07: an unmatched (closed) chat is gone for both members.
      if (match.status === 'closed') throw notFound();
      const { limit, cursor } = req.query;
      let before: { at: string; id: string } | undefined;
      if (cursor) {
        const [at, id] = parseCursor(cursor, 2) as [string, string];
        if (!UUID.test(id))
          throw new ApiError('validation.failed', {
            title: 'Validation failed',
            errors: [{ path: 'query.cursor', code: 'invalid', message: 'Unknown cursor' }],
          });
        before = { at: validDate(at), id };
      }
      // The caller's app now has the other member's messages: "delivered" (FR-CHAT-02).
      if (!cursor) await repo.markDelivered(match.id, callerId);
      const rows = await repo.messages(match.id, {
        limit: limit + 1,
        ...(before ? { before } : {}),
      });
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const hasMore = rows.length > limit;
      return {
        data: await imageUrls(page).then((urls) => page.map((r) => shown(r, callerId, urls))),
        page: {
          hasMore,
          nextCursor: hasMore && last ? b64(`${last.cursorAt}|${last.id}`) : null,
        },
      };
    },
  );

  /** The gates every send passes (FR-CHAT-01): an open match, not suspended, both verified. */
  function assertCanSend(match: MatchRow) {
    if (match.status === 'closed')
      throw new ApiError('match.closed', { title: 'This chat has ended' });
    if (match.callerSuspended)
      throw new ApiError('account.suspended', { title: 'Account suspended' });
    if (!match.callerVerified)
      throw new ApiError('verification.required', {
        title: 'Verify to start chatting',
        detail: 'Chat opens once both of you are verified with DigiLocker.',
      });
    if (!match.other.verified)
      throw new ApiError('verification.other_party_pending', {
        title: 'Waiting for them to verify',
        detail: 'Chat opens once both of you are verified with DigiLocker.',
      });
  }

  function chatImages(): PhotoStorage {
    if (!opts.chatImages)
      throw new ApiError('upstream.unavailable', { title: 'Photos cannot be sent right now' });
    return opts.chatImages;
  }

  /** The staging key `image-upload-url` gave: `<match>/uploads/<sender>/<uuid>`, nothing else. */
  const isStagedKey = (key: string, matchId: string, callerId: string) => {
    const m = STAGED_KEY.exec(key);
    return m !== null && m[1] === matchId && m[2] === callerId;
  };

  const invalidKey = (code: string, message: string) =>
    new ApiError('validation.failed', {
      title: 'Validation failed',
      errors: [{ path: 'body.storageKey', code, message }],
    });

  type Outcome = Awaited<ReturnType<ChatRepository['send']>>;
  /** A send's refusals as API errors; what is left was sent (or was already). */
  function settled(outcome: Outcome): Extract<Outcome, { status: 'ok' }> {
    if (outcome.status === 'closed')
      throw new ApiError('match.closed', { title: 'This chat has ended' });
    if (outcome.status === 'not_found') throw notFound();
    if (outcome.status === 'suspended')
      throw new ApiError('account.suspended', { title: 'Account suspended' });
    if (outcome.status === 'verification')
      throw new ApiError('verification.other_party_pending', {
        title: 'Waiting for them to verify',
        detail: 'Chat opens once both of you are verified with DigiLocker.',
      });
    if (outcome.status === 'client_id_reused')
      throw new ApiError('idempotency.key_reused', {
        title: 'This message id was already used',
        detail: 'Send the new message with a new clientId.',
      });
    if (outcome.status === 'conversation_limit')
      throw new ApiError('message.new_conversation_limit', {
        title: 'That is all the new chats for today',
        detail: `New accounts can start ${outcome.limit} new chats a day. Reply to your other chats, or start this one tomorrow.`,
      });
    return outcome as Extract<Outcome, { status: 'ok' }>;
  }

  /** FR-CHAT-02: the uploaded photo, re-encoded without metadata, sent as an image message. */
  async function sendImage(
    storageKey: string,
    clientId: string,
    match: MatchRow,
    callerId: string,
  ) {
    if (!isStagedKey(storageKey, match.id, callerId))
      throw invalidKey('invalid_key', 'Use the key from image-upload-url');
    // A retried send whose upload the first try used: the message already sent.
    const sent = await repo.messageByClientId(match.id, clientId);
    if (sent) {
      if (sent.senderId !== callerId || sent.kind !== 'image' || sent.deletedAt !== null)
        throw new ApiError('idempotency.key_reused', {
          title: 'This message id was already used',
          detail: 'Send the new message with a new clientId.',
        });
      return { message: sent, created: false };
    }
    const store = chatImages();
    const original = await store.download(storageKey);
    if (!original) throw invalidKey('upload_missing', 'Upload the photo first');
    // The original (with its EXIF/GPS) goes at once, whatever happens next; only a photo that could
    // not be checked right now stays, for the member's retry (the upload sweep removes it after).
    let retryable = false;
    let processed;
    try {
      processed = await withImageSlot(() => processPhoto(original));
      if ((await judgePhoto(opts.moderator ?? null, processed)).refused)
        throw invalidKey('explicit_content', 'This photo cannot be sent');
    } catch (err) {
      if (err instanceof ImageError) throw invalidKey(err.reason, 'Send a JPEG or WebP photo');
      retryable = err instanceof ApiError && err.code === 'upstream.unavailable';
      throw err;
    } finally {
      if (!retryable) await store.remove([storageKey]).catch(() => undefined);
    }
    const key = `${match.id}/${randomUUID()}.webp`;
    await store.upload(key, processed.webp, 'image/webp');
    let outcome;
    try {
      outcome = settled(
        await repo.send({
          matchId: match.id,
          senderId: callerId,
          recipientId: match.other.id,
          clientId,
          kind: 'image',
          image: { key, width: processed.width, height: processed.height },
        }),
      );
    } catch (err) {
      await store.remove([key]).catch(() => undefined);
      throw err;
    }
    if (!outcome.created) await store.remove([key]).catch(() => undefined);
    return outcome;
  }

  app.post(
    '/matches/:matchId/messages/image-upload-url',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'chat_image_upload_urls', ...RATE_LIMITS.uploadUrls } },
      schema: {
        params: MatchParams,
        body: PhotoUploadUrlRequest,
        response: { 200: PhotoUploadUrlResponse },
      },
    },
    async (req) => {
      const callerId = req.user!.id;
      const match = await memberMatch(req.params.matchId, callerId);
      assertCanSend(match);
      // The original goes to a staging key of the sender's; only the re-encoded copy is shown.
      const storageKey = `${match.id}/uploads/${callerId}/${randomUUID()}`;
      return {
        uploadUrl: await chatImages().createUploadUrl(storageKey),
        storageKey,
        expiresAt: new Date(now() + UPLOAD_URL_TTL_SECONDS * 1000).toISOString(),
      };
    },
  );

  app.post(
    '/matches/:matchId/messages',
    {
      onRequest: app.requireUser,
      config: {
        idempotent: true,
        rateLimit: {
          bucket: 'messages',
          limit: RATE_LIMITS.messages.limit,
          windowMs: RATE_LIMITS.messages.windowMs,
        },
      },
      schema: {
        params: MatchParams,
        body: SendMessageRequest,
        response: { 200: Message, 201: Message, 202: QueuedPhotoStatus },
      },
    },
    async (req, reply) => {
      const callerId = req.user!.id;
      const match = await memberMatch(req.params.matchId, callerId);
      // FR-CHAT-01: chat opens once both members are DigiLocker-verified.
      assertCanSend(match);
      if (req.body.kind === 'image' && opts.uploads && wantsAsync(req.headers.prefer)) {
        // Processed off the request path: 202, then GET …/photo-uploads/{id} (docs/05 §8.9).
        const { storageKey, clientId } = req.body;
        if (!isStagedKey(storageKey, match.id, callerId))
          throw invalidKey('invalid_key', 'Use the key from image-upload-url');
        const sent = await repo.messageByClientId(match.id, clientId);
        if (
          sent &&
          (sent.senderId !== callerId || sent.kind !== 'image' || sent.deletedAt !== null)
        )
          throw new ApiError('idempotency.key_reused', {
            title: 'This message id was already used',
            detail: 'Send the new message with a new clientId.',
          });
        chatImages();
        let id: string;
        try {
          id = await opts.uploads.queueScoped(callerId, {
            uploadKey: storageKey,
            finalKey: `${match.id}/${randomUUID()}.webp`,
            matchId: match.id,
            clientId,
          });
        } catch (err) {
          if (err instanceof UploadConflict)
            throw new ApiError('idempotency.key_reused', {
              title: 'This message id was already used',
              detail: 'Send the new message with a new clientId.',
            });
          throw err;
        }
        opts.media?.kick();
        const queued = (await opts.uploads.scopedStatus(callerId, id, { matchId: match.id }))!;
        req.log.info({ matchId: match.id, uploadId: id }, 'chat photo queued');
        reply.header('location', `/v1/matches/${match.id}/photo-uploads/${id}`);
        return reply.status(202).send(queuedStatus(queued));
      }
      if (req.body.kind === 'image') {
        const out = await sendImage(req.body.storageKey, req.body.clientId, match, callerId);
        reply.code(out.created ? 201 : 200);
        const urls = await imageUrls([out.message]);
        return shown(out.message, callerId, urls);
      }
      const body = req.body.body;
      if (BIDI_OVERRIDE.test(body))
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [
            { path: 'body.body', code: 'invalid', message: 'Remove text direction controls' },
          ],
        });
      if (!hasVisibleText(body))
        throw new ApiError('validation.failed', {
          title: 'Validation failed',
          errors: [{ path: 'body.body', code: 'too_small', message: 'Write something first' }],
        });

      let outcome;
      try {
        outcome = await repo.send({
          matchId: match.id,
          senderId: callerId,
          recipientId: match.other.id,
          clientId: req.body.clientId,
          body,
        });
      } catch (err) {
        // The database refuses text with nothing visible (only invisible characters).
        if ((err as { code?: string }).code === '23514')
          throw new ApiError('validation.failed', {
            title: 'Validation failed',
            errors: [{ path: 'body.body', code: 'too_small', message: 'Write something first' }],
          });
        throw err;
      }
      outcome = settled(outcome);
      req.log.info(
        {
          matchId: match.id,
          messageId: outcome.message.id,
          created: outcome.created,
          checks: outcome.reasons,
        },
        'message sent',
      );
      reply.code(outcome.created ? 201 : 200);
      return shown(outcome.message, callerId);
    },
  );

  app.get(
    '/matches/:matchId/photo-uploads/:uploadId',
    {
      onRequest: app.requireUser,
      schema: {
        params: z.object({ matchId: z.uuid(), uploadId: z.uuid() }).strict(),
        response: { 200: ChatPhotoStatus },
      },
    },
    async (req) => {
      const callerId = req.user!.id;
      await memberMatch(req.params.matchId, callerId);
      const found = await opts.uploads?.scopedStatus(callerId, req.params.uploadId, {
        matchId: req.params.matchId,
      });
      if (!found) throw new ApiError('not_found', { title: 'Upload not found' });
      // Done: the message it became, as the sender sees it (no second read for the app).
      const row =
        found.status === 'done' && found.resultId
          ? await repo.messageById(req.params.matchId, found.resultId)
          : null;
      const message = row ? shown(row, callerId, await imageUrls([row])) : null;
      return { ...queuedStatus(found), message };
    },
  );

  app.post(
    '/matches/:matchId/read',
    {
      onRequest: app.requireUser,
      schema: { params: MatchParams, body: ReadRequest, response: { 200: ReadResponse } },
    },
    async (req) => {
      const callerId = req.user!.id;
      const match = await memberMatch(req.params.matchId, callerId);
      if (match.status === 'closed') throw notFound();
      const read = await repo.markRead(match.id, callerId, req.body.upToMessageId);
      if (read === null) throw notFound();
      return { read };
    },
  );

  /** The quiz as the caller may see it: the other member's answers only after their own. */
  const houseRulesView = (stored: { mine: unknown; theirs: unknown }): HouseRules => {
    const mine = HouseRulesAnswers.safeParse(stored.mine);
    const theirs = HouseRulesAnswers.safeParse(stored.theirs);
    return {
      mine: mine.success ? mine.data : null,
      theirsAnswered: theirs.success,
      theirs: mine.success && theirs.success ? theirs.data : null,
    };
  };

  app.get(
    '/matches/:matchId/house-rules',
    {
      onRequest: app.requireUser,
      schema: { params: MatchParams, response: { 200: HouseRules } },
    },
    async (req) => {
      const callerId = req.user!.id;
      const match = await memberMatch(req.params.matchId, callerId);
      if (match.status === 'closed') throw notFound();
      return houseRulesView(await repo.houseRules(match.id, callerId, match.other.id));
    },
  );

  app.put(
    '/matches/:matchId/house-rules',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'house-rules', limit: 30, windowMs: 60 * 60_000 } },
      schema: { params: MatchParams, body: HouseRulesAnswers, response: { 200: HouseRules } },
    },
    async (req) => {
      const callerId = req.user!.id;
      const match = await memberMatch(req.params.matchId, callerId);
      if (match.status === 'closed') throw notFound();
      if (match.callerSuspended)
        throw new ApiError('account.suspended', { title: 'Account suspended' });
      // Answered in chat, so the chat's rule applies: both members DigiLocker-verified (FR-CHAT-01).
      if (!match.callerVerified)
        throw new ApiError('verification.required', { title: 'Verify to start chatting' });
      if (!match.other.verified)
        throw new ApiError('verification.other_party_pending', {
          title: 'Waiting for them to verify',
        });
      await repo.saveHouseRules(match.id, callerId, req.body);
      req.log.info({ matchId: match.id, event: 'house_rules.answered' }, 'house rules answered');
      return houseRulesView(await repo.houseRules(match.id, callerId, match.other.id));
    },
  );
};

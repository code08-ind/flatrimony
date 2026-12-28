/**
 * The admin API (T6.2; FR-ADM-01..05; docs/05 §8.21), under /v1/admin:
 *   GET  /admin/me                              the caller's staff role
 *   GET  /admin/reports?status&priority&cursor  the report queue (priority, then oldest first)
 *   GET  /admin/reports/{id}                    a report with its chat context and history
 *   POST /admin/reports/{id}/decision           dismiss, warn, remove content, suspend, ban (admin)
 *   GET  /admin/photos/review-queue             profile photos waiting for a decision, oldest first
 *   POST /admin/photos/{id}/approve|reject      reject with a reason; others see approved ones only
 *   GET  /admin/listings/review-queue           listings held for review (highest risk first)
 *   POST /admin/listings/{id}/approve|reject    with a reason
 *   GET  /admin/broker-signals                  members by broker risk, held accounts first
 *   POST /admin/actions/{id}/review             review an automatic pause: uphold or restore
 *   POST /admin/users/lookup                    (admin) find a member by their exact number, with a reason
 *   GET  /admin/users/{id}                      the member view (no contact details)
 *   POST /admin/users/{id}/pii-access           (admin) reveal an email or street address, with a reason
 *   POST /admin/users/{id}/ban                  (admin) ban by email, device and DigiLocker hashes
 *   POST /admin/users/{id}/remove-from-stay     (admin) move them out of the home they live in
 *   POST /admin/users/{id}/email                (admin) a new address for a member who lost theirs
 *   GET  /admin/appeals                         open appeals
 *   POST /admin/appeals/{id}/decision           decided by someone other than who acted
 *   GET  /admin/verifications/failed           failed verifications of the last 30 days
 *   GET  /admin/config, PUT /admin/config/{key} (admin) remote config, edited with a reason
 *   GET  /admin/scenario-questions, POST, PUT /{id} (admin) scenario questions, with a reason
 *   GET  /admin/metrics/daily?days             the dashboard
 *   GET  /admin/audit-log?actorId&targetId&cursor (admin)
 * And for members: POST /v1/me/appeals (appeal an action on one's own account).
 *
 * Who is staff is read from private.staff_roles on every request (docs/05 §3), not from the token,
 * so a removed role stops working at once. Anyone else gets 404: nothing confirms these exist.
 * Responses are never cached. Logs carry ids and outcomes only.
 */
import type { PhotoStorage } from '../../lib/photo-storage.js';
import type { VideoStorage } from '../../lib/video-storage.js';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ActionReview,
  AdminScenarioList,
  ScenarioQuestionCreate,
  ScenarioQuestionUpdate,
  AdminEmailChanged,
  AdminEmailChangeRequest,
  AdminAppealQueue,
  AdminBrokerQueue,
  AdminConfigList,
  AdminFailedVerificationQueue,
  AdminMetrics,
  AdminMetricsQuery,
  ConfigKeyParams,
  ConfigUpdate,
  AdminListingQueue,
  AdminPhotoQueue,
  PhotoRejection,
  RemoveFromStayRequest,
  AdminMe,
  ReviewAccountList,
  ReviewAccountMarked,
  ReviewAccountRequest,
  AdminMemberFound,
  AdminMemberLookup,
  AdminMemberView,
  AdminReportDetail,
  AdminReportQueue,
  AdminReportsQuery,
  AppealCreated,
  AppealDecision,
  AuditLogPage,
  AuditLogQuery,
  BanDone,
  BanRequest,
  CreateAppealRequest,
  ListingDecision,
  PiiRequest,
  PiiRevealed,
  ReportDecided,
  ReportDecision,
  AdminProductList,
  AdminProductUpdate,
  AdminRefundRequest,
  PurchaseList,
} from '@flatrimony/shared';
import type { PaymentProvider } from '../payments/provider.js';
import { ApiError } from '../../plugins/errors.js';
import {
  ADMIN_PAGE,
  type AdminRepository,
  type ActionRow,
  type ReportRow,
  type Staff,
} from './repository.js';

export interface AdminRoutesOptions {
  repo: AdminRepository;
  now?: () => number;
  /** Refunds go through the payment provider first (FR-PAY-04). */
  payments?: PaymentProvider;
  /** Photos sent in chats, for reports about them (FR-CHAT-02). */
  chatImages?: PhotoStorage;
  /** Profile photos waiting for review (FR-BIO-07). */
  profilePhotos?: PhotoStorage;
  /** A held listing's photos and walkthrough video, for its review. */
  listingPhotos?: PhotoStorage;
  videos?: VideoStorage;
}

declare module 'fastify' {
  interface FastifyRequest {
    staff?: Staff;
  }
}

const Id = z.object({ id: z.uuid() }).strict();
const iso = (d: Date | null) => (d ? d.toISOString() : null);

const report = (r: ReportRow) => ({
  ...r,
  createdAt: r.createdAt.toISOString(),
  dueAt: r.dueAt.toISOString(),
});
const action = (a: ActionRow) => ({
  ...a,
  action: a.action as z.infer<typeof AdminReportDetail>['actions'][number]['action'],
  expiresAt: iso(a.expiresAt),
  reviewedAt: iso(a.reviewedAt),
  createdAt: a.createdAt.toISOString(),
});

const notFound = () => new ApiError('not_found', { title: 'Not found' });

export const adminRoutes: FastifyPluginAsyncZod<AdminRoutesOptions> = async (app, opts) => {
  const { repo } = opts;
  const now = () => new Date((opts.now ?? Date.now)());

  /** Staff only (moderator or admin), checked against the database on every request. */
  const staffOnly =
    (min: 'moderator' | 'admin' = 'moderator') =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      await app.requireUser(req, reply);
      const role = await repo.staffRole(req.user!.id);
      if (!role || (min === 'admin' && role !== 'admin')) throw notFound();
      req.staff = { id: req.user!.id, role };
      void reply.header('cache-control', 'no-store');
    };
  const moderator = staffOnly('moderator');
  const admin = staffOnly('admin');

  app.get(
    '/admin/me',
    { onRequest: moderator, schema: { response: { 200: AdminMe } } },
    async (req) => ({ userId: req.staff!.id, role: req.staff!.role }),
  );

  app.get(
    '/admin/reports',
    {
      onRequest: moderator,
      schema: { querystring: AdminReportsQuery, response: { 200: AdminReportQueue } },
    },
    async (req) => {
      const q = req.query;
      const out = await repo.reports({
        open: q.status === 'open',
        ...(q.priority ? { priority: q.priority } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
        limit: ADMIN_PAGE,
        now: now(),
      });
      return {
        data: out.rows.map(report),
        page: { nextCursor: out.nextCursor, hasMore: out.nextCursor !== null },
      };
    },
  );

  app.get(
    '/admin/reports/:id',
    { onRequest: moderator, schema: { params: Id, response: { 200: AdminReportDetail } } },
    async (req) => {
      const d = await repo.report(req.params.id, now());
      if (!d) throw notFound();
      return {
        report: {
          ...report(d.report),
          details: d.report.details,
          matchId: d.report.matchId,
          resolutionNote: d.report.resolutionNote,
          resolvedAt: iso(d.report.resolvedAt),
          action: d.report.action as z.infer<typeof AdminReportDetail>['report']['action'],
        },
        messages: await (async () => {
          const keys = d.messages.map((m) => m.imageKey).filter((k): k is string => !!k);
          const urls =
            keys.length && opts.chatImages
              ? await opts.chatImages.signedUrls(keys).catch(() => new Map<string, string>())
              : new Map<string, string>();
          return d.messages.map(({ imageKey, ...m }) => ({
            ...m,
            createdAt: m.createdAt.toISOString(),
            imageUrl: imageKey ? (urls.get(imageKey) ?? null) : null,
          }));
        })(),
        homeChat: d.homeChat,
        listing: d.listing as z.infer<typeof AdminReportDetail>['listing'],
        passportItem: d.passportItem,
        otherReports: d.otherReports,
        actions: d.actions.map(action),
      };
    },
  );

  app.post(
    '/admin/reports/:id/decision',
    {
      onRequest: moderator,
      schema: { params: Id, body: ReportDecision, response: { 200: ReportDecided } },
    },
    async (req) => {
      // Bans by identity are for admins (docs/05 §3); hidden from moderators like other admin routes.
      if (req.body.action === 'ban' && req.staff!.role !== 'admin') throw notFound();
      const out = await repo.decideReport(req.staff!, req.params.id, req.body);
      if (out.status === 'not_found') throw notFound();
      if (out.status === 'own_report')
        throw new ApiError('verification.identity_in_use', {
          title: 'Someone else decides this',
          detail: 'A report about you, or made by you, is decided by another moderator.',
        });
      if (out.status === 'already_decided')
        throw new ApiError('verification.identity_in_use', {
          title: 'Already decided',
          detail: 'Someone decided this report first.',
        });
      if (out.status === 'not_applicable' || out.status === 'no_member')
        throw new ApiError('validation.failed', {
          title: 'Not possible for this report',
          detail: 'This action does not apply to what was reported.',
        });
      req.log.info(
        { reportId: req.params.id, decision: req.body.action, actionId: out.actionId },
        'report decided',
      );
      return { reportId: req.params.id, status: out.reportStatus, actionId: out.actionId };
    },
  );

  app.get(
    '/admin/photos/review-queue',
    { onRequest: moderator, schema: { response: { 200: AdminPhotoQueue } } },
    async () => {
      const { total, rows } = await repo.photoQueue();
      const urls =
        opts.profilePhotos && rows.length
          ? await opts.profilePhotos
              .signedUrls(rows.map((p) => p.key))
              .catch(() => new Map<string, string>())
          : new Map<string, string>();
      return {
        total,
        data: rows.map(({ key, ...p }) => ({
          ...p,
          createdAt: p.createdAt.toISOString(),
          url: urls.get(key) ?? null,
        })),
      };
    },
  );

  const photoDecision = async (req: FastifyRequest, id: string, reason: string | null) => {
    const out = await repo.decidePhoto(req.staff!, id, reason === null, reason);
    if (out === 'not_found') throw notFound();
    if (out === 'own_photo')
      throw new ApiError('verification.identity_in_use', {
        title: 'Someone else decides this',
        detail: 'Your own photo is decided by another moderator.',
      });
    req.log.info(
      { photoId: id, decision: reason === null ? 'approve' : 'reject' },
      'photo reviewed',
    );
  };
  app.post(
    '/admin/photos/:id/approve',
    { onRequest: moderator, schema: { params: Id } },
    async (req, reply) => {
      await photoDecision(req, req.params.id, null);
      return reply.code(204).send();
    },
  );
  app.post(
    '/admin/photos/:id/reject',
    { onRequest: moderator, schema: { params: Id, body: PhotoRejection } },
    async (req, reply) => {
      await photoDecision(req, req.params.id, req.body.reason);
      return reply.code(204).send();
    },
  );

  app.get(
    '/admin/listings/review-queue',
    { onRequest: moderator, schema: { response: { 200: AdminListingQueue } } },
    async () => {
      const rows = await repo.listingQueue();
      // What members would see, so the decision is about the room and not only its title.
      const none = () => new Map<string, string>();
      const photoKeys = rows.flatMap((l) => l.photos.map((p) => p.key));
      const videoKeys = rows.flatMap((l) => (l.videoKey ? [l.videoKey] : []));
      const [photoUrls, videoUrls] = await Promise.all([
        opts.listingPhotos && photoKeys.length
          ? opts.listingPhotos.signedUrls(photoKeys).catch(none)
          : none(),
        opts.videos && videoKeys.length ? opts.videos.signedUrls(videoKeys).catch(none) : none(),
      ]);
      return {
        data: rows.map(({ photos, videoKey, ...l }) => ({
          ...l,
          updatedAt: l.updatedAt.toISOString(),
          photos: photos.map((p) => ({ id: p.id, url: photoUrls.get(p.key) ?? null })),
          videoUrl: videoKey ? (videoUrls.get(videoKey) ?? null) : null,
        })),
      };
    },
  );

  for (const verb of ['approve', 'reject'] as const)
    app.post(
      `/admin/listings/:id/${verb}`,
      { onRequest: moderator, schema: { params: Id, body: ListingDecision } },
      async (req, reply) => {
        const out = await repo.decideListing(
          req.staff!,
          req.params.id,
          verb === 'approve',
          req.body.reason,
        );
        if (out === 'not_found') throw notFound();
        req.log.info({ listingId: req.params.id, decision: verb }, 'listing reviewed');
        return reply.code(204).send();
      },
    );

  app.get(
    '/admin/broker-signals',
    { onRequest: moderator, schema: { response: { 200: AdminBrokerQueue } } },
    async () => ({
      data: (await repo.brokerQueue()).map((b) => ({ ...b, lastSignalAt: iso(b.lastSignalAt) })),
    }),
  );

  app.post(
    '/admin/actions/:id/review',
    { onRequest: moderator, schema: { params: Id, body: ActionReview } },
    async (req, reply) => {
      const out = await repo.reviewAction(
        req.staff!,
        req.params.id,
        req.body.outcome,
        req.body.reason,
      );
      if (out === 'not_found') throw notFound();
      if (out === 'already_reviewed')
        throw new ApiError('verification.identity_in_use', { title: 'Already reviewed' });
      req.log.info(
        { actionId: req.params.id, outcome: req.body.outcome },
        'automatic action reviewed',
      );
      return reply.code(204).send();
    },
  );

  app.get(
    '/admin/users/:id',
    { onRequest: moderator, schema: { params: Id, response: { 200: AdminMemberView } } },
    async (req) => {
      const m = await repo.member(req.params.id, now());
      if (!m) throw notFound();
      return {
        member: {
          ...m.member,
          suspendedUntil: iso(m.member.suspendedUntil),
          createdAt: m.member.createdAt.toISOString(),
          lastActiveAt: iso(m.member.lastActiveAt),
        },
        emailMasked: m.emailMasked,
        verifications: m.verifications.map((v) => ({ ...v, completedAt: iso(v.completedAt) })),
        listings: m.listings as z.infer<typeof AdminMemberView>['listings'],
        stay: m.stay,
        reportsAbout: m.reportsAbout.map(report),
        reportsMade: m.reportsMade,
        broker: m.broker,
        actions: m.actions.map(action),
      };
    },
  );

  app.post(
    '/admin/users/lookup',
    {
      onRequest: admin,
      config: { rateLimit: { bucket: 'admin-lookup', limit: 30, windowMs: 60 * 60_000 } },
      schema: { body: AdminMemberLookup, response: { 200: AdminMemberFound } },
    },
    async (req) => {
      const userId = await repo.findByEmail(req.staff!, req.body.email, req.body.reason);
      if (!userId) throw notFound();
      req.log.info({ userId }, 'member looked up by support');
      return { userId };
    },
  );

  app.post(
    '/admin/users/:id/pii-access',
    {
      onRequest: admin,
      config: { rateLimit: { bucket: 'admin-pii', limit: 20, windowMs: 60 * 60_000 } },
      schema: { params: Id, body: PiiRequest, response: { 200: PiiRevealed } },
    },
    async (req) => {
      const value = await repo.revealPii(
        req.staff!,
        req.params.id,
        req.body.field,
        req.body.reason,
        req.body.listingId,
      );
      if (value === null) throw notFound();
      req.log.info({ userId: req.params.id, field: req.body.field }, 'personal data revealed');
      return { field: req.body.field, value };
    },
  );

  app.post(
    '/admin/users/:id/ban',
    { onRequest: admin, schema: { params: Id, body: BanRequest, response: { 200: BanDone } } },
    async (req) => {
      if (req.params.id === req.staff!.id)
        throw new ApiError('verification.identity_in_use', { title: 'Not your own account' });
      const out = await repo.ban(req.staff!, req.params.id, req.body.reason);
      if (!out) throw notFound();
      req.log.info({ userId: req.params.id, actionId: out.actionId }, 'member banned');
      return {
        actionId: out.actionId,
        hashes: { email: out.email, devices: out.devices, digilocker: out.digilocker },
      };
    },
  );

  // A housemate who is banned or never answers: the others can vote, or an admin moves them out.
  app.post(
    '/admin/users/:id/remove-from-stay',
    { onRequest: admin, schema: { params: Id, body: RemoveFromStayRequest } },
    async (req, reply) => {
      const out = await repo.removeFromStay(req.staff!, req.params.id, req.body.reason);
      if (out === 'not_found') throw notFound();
      req.log.info({ userId: req.params.id }, 'member removed from their stay');
      return reply.code(204).send();
    },
  );

  // FR-AUTH-03: the old mailbox is lost, so support checks it is the member and changes it here.
  app.post(
    '/admin/users/:id/email',
    {
      onRequest: admin,
      config: { rateLimit: { bucket: 'admin-email', limit: 20, windowMs: 60 * 60_000 } },
      schema: { params: Id, body: AdminEmailChangeRequest, response: { 200: AdminEmailChanged } },
    },
    async (req) => {
      const out = await repo.changeEmail(
        req.staff!,
        req.params.id,
        req.body.newEmail,
        req.body.reason,
      );
      if (out.status !== 'ok') {
        if (out.status === 'not_found') throw notFound();
        if (out.status === 'same')
          throw new ApiError('auth.email_same', { title: 'This is already their email' });
        if (out.status === 'in_use')
          throw new ApiError('auth.email_in_use', { title: 'Another account uses this email' });
        throw new ApiError('auth.banned', { title: 'This email is banned' });
      }
      req.log.info(
        { userId: req.params.id, sessionsEnded: out.sessionsEnded },
        'member email changed by support',
      );
      return { sessionsEnded: out.sessionsEnded };
    },
  );

  app.get(
    '/admin/appeals',
    { onRequest: moderator, schema: { response: { 200: AdminAppealQueue } } },
    async (req) => ({
      data: (await repo.appeals(req.staff!.role === 'admin')).map((a) => ({
        ...a,
        action: action(a.action),
        createdAt: a.createdAt.toISOString(),
      })),
    }),
  );

  app.post(
    '/admin/appeals/:id/decision',
    { onRequest: moderator, schema: { params: Id, body: AppealDecision } },
    async (req, reply) => {
      const out = await repo.decideAppeal(
        req.staff!,
        req.params.id,
        req.body.outcome,
        req.body.note,
      );
      if (out === 'not_found') throw notFound();
      if (out === 'already_decided')
        throw new ApiError('verification.identity_in_use', { title: 'Already decided' });
      if (out === 'own_action')
        throw new ApiError('verification.identity_in_use', {
          title: 'Someone else decides this',
          detail: 'An appeal is decided by a different moderator from the one who acted.',
        });
      req.log.info({ appealId: req.params.id, outcome: req.body.outcome }, 'appeal decided');
      return reply.code(204).send();
    },
  );

  app.get(
    '/admin/audit-log',
    { onRequest: admin, schema: { querystring: AuditLogQuery, response: { 200: AuditLogPage } } },
    async (req) => {
      const out = await repo.auditLog({ ...req.query, limit: 50 });
      return {
        data: out.rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
        page: { nextCursor: out.nextCursor, hasMore: out.nextCursor !== null },
      };
    },
  );

  app.get(
    '/admin/verifications/failed',
    { onRequest: moderator, schema: { response: { 200: AdminFailedVerificationQueue } } },
    async () => ({
      data: (await repo.failedVerifications()).map((v) => ({ ...v, at: v.at.toISOString() })),
    }),
  );

  // Remote configuration (FR-ADM-07; admin): every key, and editing one with a reason.
  app.get(
    '/admin/config',
    { onRequest: admin, schema: { response: { 200: AdminConfigList } } },
    async () => ({
      data: (await repo.configList()).map((c) => ({
        ...c,
        value: c.value as z.infer<typeof AdminConfigList>['data'][number]['value'],
        updatedAt: iso(c.updatedAt),
      })),
    }),
  );

  app.put(
    '/admin/config/:key',
    { onRequest: admin, schema: { params: ConfigKeyParams, body: ConfigUpdate } },
    async (req, reply) => {
      const out = await repo.updateConfig(
        req.staff!,
        req.params.key,
        req.body.value,
        req.body.reason,
      );
      if (out === 'not_found') throw notFound();
      if (out === 'type_mismatch')
        throw new ApiError('validation.failed', {
          title: 'Wrong kind of value',
          detail: 'A setting keeps its kind of value (a number stays a number).',
        });
      req.log.info({ key: req.params.key }, 'config updated');
      return reply.code(204).send();
    },
  );

  // Payments (FR-PAY-01, 04): prices are the founder's, set here with a reason; refunds by admins.
  app.get(
    '/admin/products',
    { onRequest: admin, schema: { response: { 200: AdminProductList } } },
    async () => ({ data: await repo.products() }),
  );
  app.put(
    '/admin/products/:code',
    {
      onRequest: admin,
      schema: {
        params: z.object({ code: z.enum(['move_pass_30d', 'listing_boost_7d']) }).strict(),
        body: AdminProductUpdate,
      },
    },
    async (req, reply) => {
      await repo.setProduct(req.staff!, req.params.code, req.body);
      req.log.info({ product: req.params.code, active: req.body.isActive }, 'product updated');
      reply.code(204);
    },
  );
  app.get(
    '/admin/users/:id/purchases',
    { onRequest: admin, schema: { params: Id, response: { 200: PurchaseList } } },
    async (req) => ({
      data: (await repo.memberPurchases(req.params.id)).map((p) => ({
        ...p,
        currency: 'INR' as const,
        validFrom: iso(p.validFrom),
        validUntil: iso(p.validUntil),
        refundedAt: iso(p.refundedAt),
        createdAt: p.createdAt.toISOString(),
      })),
    }),
  );
  app.post(
    '/admin/purchases/:id/refund',
    { onRequest: admin, schema: { params: Id, body: AdminRefundRequest } },
    async (req, reply) => {
      const paid = await repo.paidPurchase(req.params.id);
      if (!paid) throw notFound();
      if (opts.payments) {
        try {
          await opts.payments.refund(paid.paymentId, paid.amountPaise);
        } catch {
          throw new ApiError('payment.provider_error', { title: 'The refund did not go through' });
        }
      }
      const out = await repo.refundPurchase(req.staff!, req.params.id, req.body.reason);
      if (out.status !== 'ok') throw notFound();
      req.log.info({ purchaseId: req.params.id }, 'purchase refunded');
      reply.code(204);
    },
  );

  // Play review accounts (T7.1): verified without DigiLocker, walled off from real members.
  app.get(
    '/admin/review-accounts',
    { onRequest: admin, schema: { response: { 200: ReviewAccountList } } },
    async () => ({
      data: (await repo.reviewAccounts()).map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
      })),
    }),
  );
  app.post(
    '/admin/review-accounts',
    {
      onRequest: admin,
      schema: { body: ReviewAccountRequest, response: { 200: ReviewAccountMarked } },
    },
    async (req) => {
      const out = await repo.markReviewAccount(req.staff!, req.body.email, req.body.gender);
      if (out.status === 'not_found') throw notFound();
      if (out.status === 'really_verified')
        throw new ApiError('verification.identity_in_use', {
          title: 'A real member',
          detail:
            'This account is verified with DigiLocker: only test addresses become review accounts.',
        });
      // No address in the log: the user id and how many matches were made.
      req.log.info({ userId: out.userId, matches: out.matchesCreated }, 'review account marked');
      return { userId: out.userId, matchesCreated: out.matchesCreated };
    },
  );

  // Scenario questions (FR-ADM-07; FR-BIO-06): the set members answer, edited from admin.
  const ScenarioParams = z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{2,40}$/) }).strict();
  app.get(
    '/admin/scenario-questions',
    { onRequest: admin, schema: { response: { 200: AdminScenarioList } } },
    async () => ({ data: await repo.scenarioQuestions() }),
  );
  app.post(
    '/admin/scenario-questions',
    { onRequest: admin, schema: { body: ScenarioQuestionCreate } },
    async (req, reply) => {
      const out = await repo.createScenarioQuestion(req.staff!, req.body);
      if (out.status === 'exists')
        throw new ApiError('conflict', { title: 'A question with this id exists' });
      req.log.info({ questionId: req.body.id }, 'scenario question added');
      return reply.code(201).send();
    },
  );
  app.put(
    '/admin/scenario-questions/:id',
    { onRequest: admin, schema: { params: ScenarioParams, body: ScenarioQuestionUpdate } },
    async (req, reply) => {
      const out = await repo.updateScenarioQuestion(req.staff!, req.params.id, req.body);
      if (out.status === 'not_found') throw notFound();
      if (out.status === 'option_in_use')
        throw new ApiError('conflict', {
          title: 'Members chose an option you removed',
          detail: 'Keep the options members answered with, or turn the question off instead.',
        });
      req.log.info({ questionId: req.params.id }, 'scenario question changed');
      return reply.code(204).send();
    },
  );

  // The dashboard (FR-ADM-06).
  app.get(
    '/admin/metrics/daily',
    {
      onRequest: moderator,
      schema: { querystring: AdminMetricsQuery, response: { 200: AdminMetrics } },
    },
    async (req) => repo.metrics(req.query.days, now()),
  );

  // Members: appeal an action on their own account (docs/05 §8.13).
  app.post(
    '/me/appeals',
    {
      onRequest: app.requireUser,
      config: { rateLimit: { bucket: 'appeals', limit: 10, windowMs: 24 * 60 * 60_000 } },
      schema: { body: CreateAppealRequest, response: { 201: AppealCreated } },
    },
    async (req, reply) => {
      const out = await repo.createAppeal(req.user!.id, req.body.actionId, req.body.message);
      if (out.status === 'not_found') throw notFound();
      if (out.status === 'exists')
        throw new ApiError('appeal.already_made', {
          title: 'Already appealed',
          detail: 'You can appeal an action once.',
        });
      req.log.info({ appealId: out.appealId }, 'appeal made');
      return reply.code(201).send({ appealId: out.appealId });
    },
  );
};

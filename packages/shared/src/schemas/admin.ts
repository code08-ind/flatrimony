/**
 * The admin API (docs/05 §8.21; FR-ADM-01..05; T6.2): moderation queues, the member view, actions,
 * revealing a phone number or address with a reason, appeals and the audit log. Staff only; ids and
 * display names, never raw phone numbers or addresses unless revealed (FR-ADM-04).
 */
import { z } from 'zod';
import { ENUMS, LifestyleAttribute, ListingStatus, ReportReason, ReportTarget } from '../enums.js';
import { PAYMENT_EVENT_MIN_DAYS } from '../constants.js';
import { humanText, IsoDate, IsoDateTime, Uuid } from '../primitives.js';

export const StaffRole = z.enum(['moderator', 'admin']);
export type StaffRole = z.infer<typeof StaffRole>;

export const ReportStatus = z.enum(ENUMS.report_status);
export const ModAction = z.enum(ENUMS.mod_action);

/** Report SLAs (FR-ADM-05): priority 1 (harassment, threats) within 2 hours, others 24 hours. */
export const REPORT_SLA_HOURS = { 1: 2, 2: 24, 3: 24 } as const;
/** Safety reports' 2 hours run only while moderators are on: 9 AM–11 PM India time (FR-ADM-05). */
export const SAFETY_REVIEW_WINDOW_IST = { startHour: 9, endHour: 23 } as const;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const IST_OFFSET = 330 * MINUTE; // UTC+5:30, no daylight saving

/**
 * When a report should have been reviewed by (FR-ADM-05). Priority 1: 2 hours counted only within
 * 9 AM–11 PM IST (a report at 10:30 PM is due at 10:30 AM the next day; one at 2 AM, at 11 AM).
 * Others: 24 hours from when it was made.
 */
export function reportDueAt(createdAt: Date, priority: number): Date {
  const hours = REPORT_SLA_HOURS[priority as 1 | 2 | 3] ?? 24;
  if (priority !== 1) return new Date(createdAt.getTime() + hours * 60 * MINUTE);
  const open = SAFETY_REVIEW_WINDOW_IST.startHour * 60 * MINUTE;
  const close = SAFETY_REVIEW_WINDOW_IST.endHour * 60 * MINUTE;
  let local = createdAt.getTime() + IST_OFFSET;
  let left = hours * 60 * MINUTE;
  for (;;) {
    const day = Math.floor(local / DAY) * DAY;
    const t = local - day;
    if (t < open) local = day + open;
    else if (t >= close) local = day + DAY + open;
    else {
      const room = day + close - local;
      if (left <= room) return new Date(local + left - IST_OFFSET);
      left -= room;
      local = day + DAY + open;
    }
  }
}
/** A suspension lasts 1–30 days (PRD §9: 7 by default). */
export const SUSPEND_DAYS = { min: 1, max: 30, default: 7 } as const;

export const AdminMe = z.object({ userId: Uuid, role: StaffRole }).strict();

/** A member as staff see them: id, name and state, never contact details. */
export const AdminMemberRef = z
  .object({
    id: Uuid,
    displayName: z.string(),
    deleted: z.boolean(),
  })
  .strict();

// 500 characters: it is stored in the audit log's 2 KB metadata (Hindi text takes 3 bytes a character).
const Reason = z.string().trim().min(3).max(500);

export const AdminReportSummary = z
  .object({
    id: Uuid,
    targetType: ReportTarget,
    targetId: Uuid,
    reason: ReportReason,
    priority: z.number().int().min(1).max(3),
    status: ReportStatus,
    reporter: AdminMemberRef.nullable(),
    target: AdminMemberRef.nullable(),
    createdAt: IsoDateTime,
    /** When the report should have been reviewed by (FR-ADM-05). */
    dueAt: IsoDateTime,
    overdue: z.boolean(),
  })
  .strict();

export const AdminReportQueue = z
  .object({
    data: z.array(AdminReportSummary),
    page: z.object({ nextCursor: z.string().nullable(), hasMore: z.boolean() }),
  })
  .strict();

export const AdminReportsQuery = z
  .object({
    status: z.enum(['open', 'closed']).default('open'),
    priority: z.coerce.number().int().min(1).max(3).optional(),
    cursor: z.string().min(1).max(200).optional(),
  })
  .strict();

/** A message shown as context: who sent it, when, and its text (staff read chats only here). */
export const AdminContextMessage = z
  .object({
    id: Uuid,
    senderId: Uuid.nullable(),
    /** In a home chat, where more than two write; null elsewhere. */
    senderName: z.string().nullable(),
    body: z.string().nullable(),
    kind: z.string(),
    createdAt: IsoDateTime,
    deleted: z.boolean(),
    reported: z.boolean(),
    /** A photo message (FR-CHAT-02): a 1-hour signed link, also once removed; null otherwise. */
    imageUrl: z.string().nullable(),
  })
  .strict();

export const AdminActionSummary = z
  .object({
    id: Uuid,
    action: ModAction,
    reason: z.string(),
    actorRole: z.enum(['moderator', 'admin', 'system']),
    actorId: Uuid.nullable(),
    reportId: Uuid.nullable(),
    contentType: z.string().nullable(),
    contentId: Uuid.nullable(),
    expiresAt: IsoDateTime.nullable(),
    reviewedAt: IsoDateTime.nullable(),
    createdAt: IsoDateTime,
  })
  .strict();

export const AdminReportDetail = z
  .object({
    report: AdminReportSummary.extend({
      details: z.string().nullable(),
      matchId: Uuid.nullable(),
      resolutionNote: z.string().nullable(),
      resolvedAt: IsoDateTime.nullable(),
      action: ModAction.nullable(),
    }),
    /** For a message or a chat: messages around it in that chat (FR-ADM-02). */
    messages: z.array(AdminContextMessage),
    /** Those messages are from the home chat of a stay (FR-CHAT-10), not a 1:1 chat. */
    homeChat: z.boolean(),
    /** For a listing: its title and status. */
    listing: z.object({ id: Uuid, title: z.string(), status: ListingStatus }).strict().nullable(),
    /** For a flagged Passport item (FR-PASS-06): what it says, and whether it is still shown. */
    passportItem: z
      .object({
        kind: z.enum(['confirmation', 'reference']),
        text: z.string(),
        removed: z.boolean(),
      })
      .strict()
      .nullable(),
    /** Other reports about the same member, newest first. */
    otherReports: z.number().int(),
    actions: z.array(AdminActionSummary),
  })
  .strict();

/** What a moderator does with a report (FR-ADM-03). `ban` is admin only. */
export const ReportDecision = z
  .object({
    action: z.enum(['dismiss', 'warn', 'remove_content', 'suspend', 'ban']),
    reason: Reason,
    suspendDays: z.number().int().min(SUSPEND_DAYS.min).max(SUSPEND_DAYS.max).optional(),
  })
  .strict()
  .refine((d) => d.action === 'suspend' || d.suspendDays === undefined, {
    message: 'suspendDays is for suspensions only',
    path: ['suspendDays'],
  });
export type ReportDecision = z.infer<typeof ReportDecision>;

export const ReportDecided = z
  .object({ reportId: Uuid, status: ReportStatus, actionId: Uuid.nullable() })
  .strict();

/** A profile photo waiting for a moderator (FR-BIO-07): others see it only once approved. */
export const AdminPhotoReview = z
  .object({
    id: Uuid,
    owner: AdminMemberRef,
    /** Their first photo, the one on their card. */
    isMain: z.boolean(),
    /** What the automatic check saw; null when it did not run. */
    hasFace: z.boolean().nullable(),
    createdAt: IsoDateTime,
    /** A 1-hour signed link; null when the storage did not answer for it. */
    url: z.string().nullable(),
  })
  .strict();
/** Oldest first, a page at a time; `total` counts every photo waiting. */
export const AdminPhotoQueue = z
  .object({ total: z.number().int().nonnegative(), data: z.array(AdminPhotoReview) })
  .strict();
export const PhotoRejection = z.object({ reason: Reason }).strict();
export const RemoveFromStayRequest = z.object({ reason: Reason }).strict();

export const AdminListingReview = z
  .object({
    id: Uuid,
    title: z.string(),
    owner: AdminMemberRef,
    riskScore: z.number().int().nullable(),
    reviewNotes: z.string().nullable(),
    rentPerPersonInr: z.number().int(),
    updatedAt: IsoDateTime,
    description: z.string().nullable(),
    area: z.string(),
    bhk: z.number().int(),
    roomType: z.string(),
    depositPerPersonInr: z.number().int(),
    /** Every monthly cost besides the rent, a person. */
    monthlyCostsInr: z.number().int(),
    availableFrom: z.string(),
    /** One-hour links, in the owner's order; a file the storage did not answer for is null. */
    photos: z.array(z.object({ id: Uuid, url: z.string().nullable() }).strict()),
    videoUrl: z.string().nullable(),
  })
  .strict();

export const AdminListingQueue = z.object({ data: z.array(AdminListingReview) }).strict();

export const ListingDecision = z.object({ reason: Reason }).strict();

export const AdminBrokerRisk = z
  .object({
    member: AdminMemberRef,
    score: z.number().int(),
    signals: z.number().int(),
    lastSignalAt: IsoDateTime.nullable(),
    onHold: z.boolean(),
    /** The automatic pause waiting for a review, if any. */
    pendingActionId: Uuid.nullable(),
  })
  .strict();

export const AdminBrokerQueue = z.object({ data: z.array(AdminBrokerRisk) }).strict();

/** Reviewing an automatic action (T6.4): keep it, or restore the account. */
export const ActionReview = z
  .object({ outcome: z.enum(['uphold', 'restore']), reason: Reason })
  .strict();

export const AdminMemberView = z
  .object({
    member: AdminMemberRef.extend({
      intent: z.string(),
      category: z.string().nullable(),
      identityVerified: z.boolean(),
      verifiedGender: z.string().nullable(),
      isPaused: z.boolean(),
      onHold: z.boolean(),
      suspendedUntil: IsoDateTime.nullable(),
      banned: z.boolean(),
      createdAt: IsoDateTime,
      lastActiveAt: IsoDateTime.nullable(),
    }),
    /** Masked: the last 2 digits only; reveal with a reason (admin). */
    phoneMasked: z.string().nullable(),
    verifications: z.array(
      z
        .object({ type: z.string(), status: z.string(), completedAt: IsoDateTime.nullable() })
        .strict(),
    ),
    listings: z.array(z.object({ id: Uuid, title: z.string(), status: ListingStatus }).strict()),
    /** The home they live in now, if any (FR-PASS-02). */
    stay: z
      .object({
        id: Uuid,
        status: z.enum(['pending_confirmation', 'active']),
        joinedOn: IsoDate,
        leavingOn: IsoDate.nullable(),
        others: z.array(AdminMemberRef),
      })
      .strict()
      .nullable(),
    reportsAbout: z.array(AdminReportSummary),
    reportsMade: z.number().int(),
    broker: z.object({ score: z.number().int(), signals: z.number().int() }).strict().nullable(),
    actions: z.array(AdminActionSummary),
  })
  .strict();

export const PiiRequest = z
  .object({
    field: z.enum(['phone', 'address']),
    reason: Reason,
    /** For an address: which listing. */
    listingId: Uuid.optional(),
  })
  .strict()
  .refine((r) => r.field !== 'address' || r.listingId !== undefined, {
    message: 'An address reveal names the listing',
    path: ['listingId'],
  });

export const PiiRevealed = z
  .object({ field: z.enum(['phone', 'address']), value: z.string() })
  .strict();

/** A ban's reason is kept with each banned hash (at most 500 characters there). */
export const BanRequest = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export const BanDone = z
  .object({
    actionId: Uuid,
    hashes: z.object({ phone: z.boolean(), devices: z.number().int(), digilocker: z.boolean() }),
  })
  .strict();

export const AppealStatus = z.enum(['open', 'actioned', 'dismissed']);

export const AdminAppeal = z
  .object({
    id: Uuid,
    member: AdminMemberRef.nullable(),
    action: AdminActionSummary,
    message: z.string(),
    status: AppealStatus,
    createdAt: IsoDateTime,
  })
  .strict();

export const AdminAppealQueue = z.object({ data: z.array(AdminAppeal) }).strict();

/** `actioned`: the action is reversed (a restore); `dismissed`: it stands. */
export const AppealDecision = z
  .object({ outcome: z.enum(['actioned', 'dismissed']), note: Reason })
  .strict();

/** A member's appeal against an action on their own account (docs/05 §8.13). */
export const CreateAppealRequest = z
  .object({ actionId: Uuid, message: z.string().trim().min(1).max(1000) })
  .strict();
export const AppealCreated = z.object({ appealId: Uuid }).strict();

/**
 * A banned member's appeal from the sign-in screen (docs/07 S5; docs/05 §8.13): a code to the
 * banned number proves it is theirs and gives a ticket for this one appeal (never a session).
 */
export const BanAppealCodeRequest = z.object({ phone: z.string().min(10).max(16) }).strict();
export const BanAppealVerifyRequest = z
  .object({ phone: z.string().min(10).max(16), code: z.string().regex(/^\d{6}$/) })
  .strict();
export const BanAppealVerified = z
  .object({
    ticket: z.string().min(40).max(64),
    /** The appeal already made against this ban, if any (decided ones say how). */
    appeal: z
      .object({
        status: z.enum(['open', 'actioned', 'dismissed']),
        createdAt: IsoDateTime,
        resolvedAt: IsoDateTime.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type BanAppealVerified = z.infer<typeof BanAppealVerified>;
export const CreateBanAppealRequest = z
  .object({ ticket: z.string().min(40).max(64), message: z.string().trim().min(1).max(1000) })
  .strict();

export const AuditEntry = z
  .object({
    id: z.string(),
    actorId: Uuid.nullable(),
    actorRole: z.string(),
    action: z.string(),
    targetType: z.string().nullable(),
    targetId: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).nullable(),
    createdAt: IsoDateTime,
  })
  .strict();

export const AuditLogPage = z
  .object({
    data: z.array(AuditEntry),
    page: z.object({ nextCursor: z.string().nullable(), hasMore: z.boolean() }),
  })
  .strict();

export const AuditLogQuery = z
  .object({
    actorId: Uuid.optional(),
    targetId: z.string().max(100).optional(),
    cursor: z.string().min(1).max(50).optional(),
  })
  .strict();

/** Remote configuration (FR-ADM-07): a value keeps its JSON type (a null value takes any). */
export const ConfigValue = z.union([
  z.number(),
  z.boolean(),
  z.string().max(200),
  z.null(),
  z.record(z.string(), z.string().max(100)),
]);
export const AdminConfigEntry = z
  .object({
    key: z.string(),
    value: ConfigValue,
    isPublic: z.boolean(),
    description: z.string().nullable(),
    updatedAt: IsoDateTime.nullable(),
    updatedBy: Uuid.nullable(),
  })
  .strict();
export const AdminConfigList = z.object({ data: z.array(AdminConfigEntry) }).strict();
export const ConfigUpdate = z.object({ value: ConfigValue, reason: Reason }).strict();

const ConsentVersion = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/);
/**
 * What each known setting may hold (FR-ADM-07). A key not listed keeps its kind of value. The broker
 * threshold can be set back to null (automatic pauses off), and so can the days payment events are
 * kept (nothing is deleted).
 */
export const CONFIG_RULES: Record<string, z.ZodType> = {
  daily_like_limit: z.number().int().min(1).max(1000),
  new_account_daily_conversations: z.number().int().min(1).max(100),
  listing_confirm_days: z.number().int().min(1).max(30),
  'broker_risk.pause_threshold': z.number().int().min(1).max(100_000).nullable(),
  'payments.event_retention_days': z
    .number()
    .int()
    .min(PAYMENT_EVENT_MIN_DAYS)
    .max(3650)
    .nullable(),
  min_supported_app_version: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/),
  'legal.versions': z.record(z.string(), ConsentVersion),
  'feature.house_agreement': z.boolean(),
  'feature.video_tours': z.boolean(),
};
export const ConfigKeyParams = z
  .object({
    key: z
      .string()
      .regex(/^[a-z_]+(\.[a-z_]+)*$/)
      .max(64),
  })
  .strict();

/** The dashboard (FR-ADM-06): per India-time day, and the numbers right now. */
export const AdminDailyMetric = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    signups: z.number().int(),
    verifications: z.number().int(),
    matches: z.number().int(),
    reports: z.number().int(),
    listingsPublished: z.number().int(),
  })
  .strict();
export const AdminMetrics = z
  .object({
    days: z.array(AdminDailyMetric),
    now: z
      .object({
        activeListings: z.number().int(),
        openReports: z.number().int(),
        overdueReports: z.number().int(),
        /** Profile photos nobody but their owner sees until a moderator decides. */
        photosWaiting: z.number().int(),
        accountsOnHold: z.number().int(),
        openAppeals: z.number().int(),
      })
      .strict(),
  })
  .strict();
export const AdminMetricsQuery = z
  .object({ days: z.coerce.number().int().min(1).max(90).default(14) })
  .strict();

/** Failed verifications of the last 30 days (FR-ADM-02): who, which check, why it failed. */
export const AdminFailedVerification = z
  .object({
    id: Uuid,
    member: AdminMemberRef,
    type: z.string(),
    failureCode: z.string().nullable(),
    at: IsoDateTime,
  })
  .strict();
export const AdminFailedVerificationQueue = z
  .object({ data: z.array(AdminFailedVerification) })
  .strict();

/**
 * Play review accounts (T7.1; migration 0035): an admin marks the account signed in with a
 * Supabase test number as a review account. It is recorded as verified without DigiLocker (the
 * documented exception), matched with the other review accounts, and walled off from real members.
 */
export const ReviewAccountRequest = z
  .object({
    /** The test number set in Supabase Auth (+91…), not a member's number. */
    phone: z.string().regex(/^\+91[6-9]\d{9}$/),
    gender: z.enum(['female', 'male']),
  })
  .strict();
export type ReviewAccountRequest = z.infer<typeof ReviewAccountRequest>;

export const ReviewAccount = z
  .object({
    userId: Uuid,
    displayName: z.string(),
    gender: z.enum(['female', 'male']).nullable(),
    createdAt: IsoDateTime,
  })
  .strict();
export const ReviewAccountList = z.object({ data: z.array(ReviewAccount) }).strict();
export const ReviewAccountMarked = z
  .object({ userId: Uuid, matchesCreated: z.number().int().min(0) })
  .strict();

/** A scenario question's or option's id: lower case, digits and underscores ('sink_dishes_10pm'). */
const ScenarioId = z.string().regex(/^[a-z][a-z0-9_]{2,40}$/, 'Lower case, digits and _ (3–41)');

/** An option's id: the same characters, at least two ('no'). */
const ScenarioOptionId = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,40}$/, 'Lower case, digits and _ (2–41)');

export const ScenarioOption = z
  .object({
    id: ScenarioOptionId,
    labelEn: humanText(80),
    labelHi: humanText(80),
    /** Where the answer sits on the attribute's scale, 0..1 (matching uses it, FR-BIO-06). */
    value: z.number().min(0).max(1),
  })
  .strict();

const ScenarioFields = z.object({
  attribute: LifestyleAttribute,
  promptEn: humanText(200),
  promptHi: humanText(200),
  options: z
    .array(ScenarioOption)
    .min(2)
    .max(5)
    .refine((o) => new Set(o.map((x) => x.id)).size === o.length, 'Option ids must be unique'),
  sortOrder: z.number().int().min(0).max(100),
  isActive: z.boolean(),
});

/**
 * Scenario questions editable from admin (FR-ADM-07; admins): `POST /admin/scenario-questions`
 * adds one, `PUT /admin/scenario-questions/{id}` changes one, each with a reason (audited).
 */
export const ScenarioQuestionCreate = ScenarioFields.extend({
  id: ScenarioId,
  reason: Reason,
}).strict();
export type ScenarioQuestionCreate = z.infer<typeof ScenarioQuestionCreate>;
export const ScenarioQuestionUpdate = ScenarioFields.extend({ reason: Reason }).strict();
export type ScenarioQuestionUpdate = z.infer<typeof ScenarioQuestionUpdate>;

export const AdminScenarioQuestion = ScenarioFields.extend({
  id: ScenarioId,
  /** How many members answered it (options they chose cannot be removed). */
  answers: z.number().int().nonnegative(),
}).strict();
export type AdminScenarioQuestion = z.infer<typeof AdminScenarioQuestion>;
export const AdminScenarioList = z.object({ data: z.array(AdminScenarioQuestion) }).strict();

/**
 * `POST /v1/admin/users/{id}/phone` (admin): a member who lost their old number gets a new one after
 * support has checked it is them (FR-AUTH-03). Every session ends; the reason is audited, never a number.
 */
export const AdminPhoneChangeRequest = z
  .object({
    newPhone: z.string().regex(/^\+91[6-9]\d{9}$/, 'An Indian mobile number'),
    reason: Reason,
  })
  .strict();
export type AdminPhoneChangeRequest = z.infer<typeof AdminPhoneChangeRequest>;

/**
 * Finding a member who writes in to support, by their exact number (admin only). The search is
 * audited with its reason and the member found, never the number.
 */
export const AdminMemberLookup = z
  .object({
    phone: z.string().regex(/^\+91[6-9]\d{9}$/, 'An Indian mobile number'),
    reason: Reason,
  })
  .strict();
export type AdminMemberLookup = z.infer<typeof AdminMemberLookup>;
export const AdminMemberFound = z.object({ userId: Uuid }).strict();

export const AdminPhoneChanged = z
  .object({ sessionsEnded: z.number().int().nonnegative() })
  .strict();
export type AdminPhoneChanged = z.infer<typeof AdminPhoneChanged>;

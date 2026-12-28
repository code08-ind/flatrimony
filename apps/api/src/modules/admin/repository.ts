/**
 * The admin API's data (T6.2; FR-ADM-01..05; docs/05 §8.21; docs/04 §15.23).
 *
 * Every write runs in one transaction that first names the acting staff member
 * (`set local app.actor_id`) and re-reads their role FOR SHARE (`private.lock_staff_role`): a role
 * removed or changed since the request began stops the write, and cannot change until it commits.
 * The database's own triggers check the role again on every moderation action and audit it. Moderation actions are never rewritten; a report, once decided,
 * stays decided. Members are shown by id and display name; emails and street addresses only through
 * `revealPii`, which writes the reason to the audit log first (FR-ADM-04).
 */
import { sql, type Transaction } from 'kysely';
import { emailHint } from '@flatrimony/shared';
import type { ENUMS } from '@flatrimony/shared';
import {
  CONFIG_RULES,
  reportDueAt,
  type AdminScenarioQuestion,
  type ReportDecision,
  type ScenarioQuestionCreate,
  type ScenarioQuestionUpdate,
  type StaffRole,
} from '@flatrimony/shared';

type ReportReasonValue = (typeof ENUMS.report_reason)[number];
import type { FieldCipher } from '@flatrimony/field-crypto';
import type { DB } from '@flatrimony/db-types';
import type { Database } from '../../lib/db.js';
import type { IdentifierHasher } from '../../lib/hashing.js';
import { ApiError } from '../../plugins/errors.js';
import { recomputeCompletion } from '../me/repository.js';
import { leaveStayIn, removeFromStayIn } from '../stays/repository.js';

export interface Staff {
  id: string;
  role: StaffRole;
}

type Tx = Transaction<DB>;

export interface MemberRef {
  id: string;
  displayName: string;
  deleted: boolean;
}

export interface ReportRow {
  id: string;
  targetType: 'user' | 'listing' | 'message' | 'reference';
  targetId: string;
  reason: ReportReasonValue;
  priority: number;
  status: 'open' | 'in_review' | 'actioned' | 'dismissed';
  reporter: MemberRef | null;
  target: MemberRef | null;
  createdAt: Date;
  dueAt: Date;
  overdue: boolean;
}

export interface ActionRow {
  id: string;
  action: string;
  reason: string;
  actorRole: 'moderator' | 'admin' | 'system';
  actorId: string | null;
  reportId: string | null;
  contentType: string | null;
  contentId: string | null;
  expiresAt: Date | null;
  reviewedAt: Date | null;
  createdAt: Date;
}

export type DecideOutcome =
  | { status: 'ok'; reportStatus: 'actioned' | 'dismissed'; actionId: string | null }
  | { status: 'not_found' }
  | { status: 'already_decided' }
  | { status: 'not_applicable' }
  | { status: 'no_member' }
  | { status: 'own_report' };

export interface AdminRepository {
  staffRole(userId: string): Promise<StaffRole | null>;
  reports(q: {
    open: boolean;
    priority?: number;
    cursor?: string;
    limit: number;
    now: Date;
  }): Promise<{ rows: ReportRow[]; nextCursor: string | null }>;
  report(id: string, now: Date): Promise<ReportDetailRow | null>;
  decideReport(staff: Staff, reportId: string, d: ReportDecision): Promise<DecideOutcome>;
  /** Profile photos waiting for a decision, oldest first, and how many wait in all. */
  photoQueue(): Promise<{ total: number; rows: PhotoReviewRow[] }>;
  /** Approves the photo (others see it from then on) or rejects it with a reason. */
  decidePhoto(
    staff: Staff,
    photoId: string,
    approve: boolean,
    reason: string | null,
  ): Promise<'ok' | 'not_found' | 'own_photo'>;
  /** Moves a member out of the stay they live in (a pending one is called off). */
  removeFromStay(staff: Staff, userId: string, reason: string): Promise<'ok' | 'not_found'>;
  listingQueue(): Promise<ListingReviewRow[]>;
  decideListing(
    staff: Staff,
    listingId: string,
    approve: boolean,
    reason: string,
  ): Promise<'ok' | 'not_found'>;
  brokerQueue(): Promise<BrokerRow[]>;
  reviewAction(
    staff: Staff,
    actionId: string,
    outcome: 'uphold' | 'restore',
    reason: string,
  ): Promise<'ok' | 'not_found' | 'already_reviewed'>;
  member(userId: string, now: Date): Promise<MemberViewRow | null>;
  /** The member with this number, the search audited; null if nobody has it. */
  findByEmail(staff: Staff, email: string, reason: string): Promise<string | null>;
  revealPii(
    staff: Staff,
    userId: string,
    field: 'email' | 'address',
    reason: string,
    listingId?: string,
  ): Promise<string | null>;
  ban(
    staff: Staff,
    userId: string,
    reason: string,
    reportId?: string,
  ): Promise<{ actionId: string; email: boolean; devices: number; digilocker: boolean } | null>;
  /** Every scenario question, active or not, with how many members answered it (FR-ADM-07). */
  scenarioQuestions(): Promise<AdminScenarioQuestion[]>;
  createScenarioQuestion(
    staff: Staff,
    q: ScenarioQuestionCreate,
  ): Promise<{ status: 'ok' | 'exists' }>;
  /** Refused when it would remove an option members chose (turn the question off instead). */
  updateScenarioQuestion(
    staff: Staff,
    id: string,
    q: ScenarioQuestionUpdate,
  ): Promise<{ status: 'ok' | 'not_found' | 'option_in_use' }>;

  /**
   * A member who lost their old mailbox gets a new address after support checked it is them (FR-AUTH-03):
   * confirmed at once, every session ended, pushes to the old phones stopped, audited with the reason.
   */
  changeEmail(
    staff: Staff,
    userId: string,
    newEmail: string,
    reason: string,
  ): Promise<
    { status: 'ok'; sessionsEnded: number } | { status: 'not_found' | 'same' | 'in_use' | 'banned' }
  >;
  /** Open appeals; ban appeals only for admins (only they decide them). */
  appeals(includeBans: boolean): Promise<AppealRow[]>;
  decideAppeal(
    staff: Staff,
    appealId: string,
    outcome: 'actioned' | 'dismissed',
    note: string,
  ): Promise<'ok' | 'not_found' | 'already_decided' | 'own_action'>;
  createAppeal(
    userId: string,
    actionId: string,
    message: string,
  ): Promise<{ status: 'ok'; appealId: string } | { status: 'not_found' } | { status: 'exists' }>;
  failedVerifications(): Promise<FailedVerificationRow[]>;
  configList(): Promise<ConfigRow[]>;
  updateConfig(
    staff: Staff,
    key: string,
    value: unknown,
    reason: string,
  ): Promise<'ok' | 'not_found' | 'type_mismatch'>;
  metrics(days: number, now: Date): Promise<MetricsRow>;
  /** Play review accounts (T7.1; 0035). */
  reviewAccounts(): Promise<ReviewAccountRow[]>;
  /** Payments (FR-PAY-01, 04): products with their price (null until set), and refunds. */
  products(): Promise<
    {
      code: 'move_pass_30d' | 'listing_boost_7d';
      nameEn: string;
      nameHi: string;
      pricePaise: number | null;
      durationDays: number;
      isActive: boolean;
    }[]
  >;
  setProduct(
    staff: Staff,
    code: 'move_pass_30d' | 'listing_boost_7d',
    p: { pricePaise: number; isActive: boolean; reason: string },
  ): Promise<void>;
  memberPurchases(userId: string): Promise<
    {
      id: string;
      product: 'move_pass_30d' | 'listing_boost_7d';
      listingId: string | null;
      amountPaise: number;
      status: 'created' | 'paid' | 'failed' | 'refunded';
      validFrom: Date | null;
      validUntil: Date | null;
      refundedAt: Date | null;
      createdAt: Date;
    }[]
  >;
  /** Marks a paid purchase refunded (after the provider refunded it): the entitlement ends. */
  refundPurchase(
    staff: Staff,
    purchaseId: string,
    reason: string,
  ): Promise<{ status: 'ok' } | { status: 'not_found' } | { status: 'not_paid' }>;
  /** A paid purchase's provider payment id and amount (for the provider refund call). */
  paidPurchase(purchaseId: string): Promise<{ paymentId: string; amountPaise: number } | null>;
  /**
   * Marks the account with this test address as a review account: verified without DigiLocker,
   * matched with the other review accounts. not_found: no account with a profile for the address.
   */
  markReviewAccount(
    staff: Staff,
    email: string,
    gender: 'female' | 'male',
  ): Promise<
    | { status: 'ok'; userId: string; matchesCreated: number }
    | { status: 'not_found' }
    | { status: 'really_verified' }
  >;
  auditLog(q: {
    actorId?: string;
    targetId?: string;
    cursor?: string;
    limit: number;
  }): Promise<{ rows: AuditRow[]; nextCursor: string | null }>;
}

export interface ReviewAccountRow {
  userId: string;
  displayName: string;
  gender: 'female' | 'male' | null;
  createdAt: Date;
}

export interface ReportDetailRow {
  report: ReportRow & {
    details: string | null;
    matchId: string | null;
    resolutionNote: string | null;
    resolvedAt: Date | null;
    action: string | null;
  };
  /** The messages are from a home chat, not a 1:1 one. */
  homeChat: boolean;
  messages: {
    id: string;
    senderId: string | null;
    /** In a home chat, where more than two write. */
    senderName: string | null;
    body: string | null;
    kind: string;
    createdAt: Date;
    deleted: boolean;
    reported: boolean;
    /** A photo's storage key (chat-images), kept for moderators even once removed. */
    imageKey: string | null;
  }[];
  listing: { id: string; title: string; status: string } | null;
  passportItem: { kind: 'confirmation' | 'reference'; text: string; removed: boolean } | null;
  otherReports: number;
  actions: ActionRow[];
}

export interface PhotoReviewRow {
  id: string;
  /** Storage key in profile-photos. */
  key: string;
  owner: MemberRef;
  /** Their first photo, the one on their card. */
  isMain: boolean;
  /** What the automatic check saw; null when it did not run. */
  hasFace: boolean | null;
  createdAt: Date;
}

export interface MemberStayRow {
  id: string;
  status: 'pending_confirmation' | 'active';
  joinedOn: string;
  leavingOn: string | null;
  others: MemberRef[];
}

export interface ListingReviewRow {
  id: string;
  title: string;
  owner: MemberRef;
  riskScore: number | null;
  reviewNotes: string | null;
  rentPerPersonInr: number;
  updatedAt: Date;
  description: string | null;
  area: string;
  bhk: number;
  roomType: string;
  depositPerPersonInr: number;
  monthlyCostsInr: number;
  availableFrom: string;
  photos: { id: string; key: string }[];
  videoKey: string | null;
}

export interface BrokerRow {
  member: MemberRef;
  score: number;
  signals: number;
  lastSignalAt: Date | null;
  onHold: boolean;
  pendingActionId: string | null;
}

export interface MemberViewRow {
  member: MemberRef & {
    intent: string;
    category: string | null;
    identityVerified: boolean;
    verifiedGender: string | null;
    isPaused: boolean;
    onHold: boolean;
    suspendedUntil: Date | null;
    banned: boolean;
    createdAt: Date;
    lastActiveAt: Date | null;
  };
  emailMasked: string | null;
  verifications: { type: string; status: string; completedAt: Date | null }[];
  listings: { id: string; title: string; status: string }[];
  stay: MemberStayRow | null;
  reportsAbout: ReportRow[];
  reportsMade: number;
  broker: { score: number; signals: number } | null;
  actions: ActionRow[];
}

export interface AppealRow {
  id: string;
  member: MemberRef | null;
  action: ActionRow;
  message: string;
  status: 'open' | 'actioned' | 'dismissed';
  createdAt: Date;
}

export interface FailedVerificationRow {
  id: string;
  member: MemberRef;
  type: string;
  failureCode: string | null;
  at: Date;
}

export interface ConfigRow {
  key: string;
  value: unknown;
  isPublic: boolean;
  description: string | null;
  updatedAt: Date | null;
  updatedBy: string | null;
}

export interface MetricsRow {
  days: {
    day: string;
    signups: number;
    verifications: number;
    matches: number;
    reports: number;
    listingsPublished: number;
  }[];
  now: {
    activeListings: number;
    openReports: number;
    overdueReports: number;
    photosWaiting: number;
    accountsOnHold: number;
    openAppeals: number;
  };
}

/** A config value keeps its JSON shape: same type, an object the same keys (null takes any). */
function sameShape(old: unknown, next: unknown): boolean {
  if (old === null) return true;
  if (next === null || typeof old !== typeof next) return false;
  if (typeof old !== 'object') return true;
  if (Array.isArray(old) || Array.isArray(next)) return false;
  const a = Object.keys(old as object).sort();
  const b = Object.keys(next as object).sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

export interface AuditRow {
  id: string;
  actorId: string | null;
  actorRole: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

const PAGE = 30;

/** Names the acting staff member for the database's checks and audit (docs/05 §3). */
async function actAs(tx: Tx, staff: Staff) {
  await sql`select set_config('app.actor_id', ${staff.id}, true)`.execute(tx);
  const { rows } = await sql<{ role: string | null }>`
    select private.lock_staff_role(${staff.id}) as role`.execute(tx);
  // Removed or changed since this request was let in: as if the route did not exist.
  if (rows[0]?.role !== staff.role) throw new ApiError('not_found', { title: 'Not found' });
}

/** Options as ref.scenario_questions keeps them (snake case). */
const scenarioOptionsRow = (options: ScenarioQuestionUpdate['options']) =>
  options.map((o) => ({ id: o.id, label_en: o.labelEn, label_hi: o.labelHi, value: o.value }));

async function auditScenario(tx: Tx, staff: Staff, action: string, id: string, reason: string) {
  await tx
    .insertInto('private.audit_log')
    .values({
      actor_id: staff.id,
      actor_role: staff.role,
      action,
      target_type: 'scenario_question',
      target_id: id,
      metadata: JSON.stringify({ reason }),
    })
    .execute();
}

const badCursor = () =>
  new ApiError('validation.failed', {
    title: 'Invalid cursor',
    detail: 'Start from the first page.',
  });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isTime = (v: unknown) =>
  typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

const encodeCursor = (parts: (string | number)[]) =>
  Buffer.from(JSON.stringify(parts)).toString('base64url');
/** A report cursor: [priority, created_at, id] for open reports, [resolved_at, id] for closed. */
function decodeCursor(c: string | undefined, open: boolean): (string | number)[] | null {
  if (!c) return null;
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
  } catch {
    throw badCursor();
  }
  const ok = Array.isArray(v)
    ? open
      ? v.length === 3 &&
        [1, 2, 3].includes(v[0] as number) &&
        isTime(v[1]) &&
        UUID_RE.test(String(v[2]))
      : v.length === 2 && isTime(v[0]) && UUID_RE.test(String(v[1]))
    : false;
  if (!ok) throw badCursor();
  return v as (string | number)[];
}

const reportSelect = sql`
  r.id, r.target_type::text as target_type, r.target_id, r.reason::text as reason, r.priority,
  r.status::text as status, r.created_at, r.details, r.match_id, r.resolution_note, r.resolved_at,
  r.created_at::text as created_text, r.resolved_at::text as resolved_text, r.reporter_id as reporter_raw,
  r.action::text as action,
  rp.id as reporter_id, rp.display_name as reporter_name, rp.deleted_at is not null as reporter_deleted,
  tp.id as target_user_id, tp.display_name as target_name, tp.deleted_at is not null as target_deleted`;

interface RawReport {
  id: string;
  target_type: ReportRow['targetType'];
  target_id: string;
  reason: ReportReasonValue;
  priority: number;
  status: ReportRow['status'];
  created_at: Date;
  details: string | null;
  match_id: string | null;
  resolution_note: string | null;
  resolved_at: Date | null;
  created_text: string;
  resolved_text: string | null;
  reporter_raw: string | null;
  action: string | null;
  reporter_id: string | null;
  reporter_name: string | null;
  reporter_deleted: boolean;
  target_user_id: string | null;
  target_name: string | null;
  target_deleted: boolean;
}

function toReport(r: RawReport, now: Date): ReportRow {
  const dueAt = reportDueAt(r.created_at, r.priority);
  const open = r.status === 'open' || r.status === 'in_review';
  return {
    id: r.id,
    targetType: r.target_type,
    targetId: r.target_id,
    reason: r.reason,
    priority: r.priority,
    status: r.status,
    reporter: r.reporter_id
      ? { id: r.reporter_id, displayName: r.reporter_name ?? '', deleted: r.reporter_deleted }
      : null,
    target: r.target_user_id
      ? { id: r.target_user_id, displayName: r.target_name ?? '', deleted: r.target_deleted }
      : null,
    createdAt: r.created_at,
    dueAt,
    overdue: open && dueAt.getTime() < now.getTime(),
  };
}

interface RawAction {
  id: string;
  action: string;
  reason: string;
  actor_role: ActionRow['actorRole'];
  actor_id: string | null;
  report_id: string | null;
  content_type: string | null;
  content_id: string | null;
  expires_at: Date | null;
  reviewed_at: Date | null;
  created_at: Date;
}
const toAction = (a: RawAction): ActionRow => ({
  id: a.id,
  action: a.action,
  reason: a.reason,
  actorRole: a.actor_role,
  actorId: a.actor_id,
  reportId: a.report_id,
  contentType: a.content_type,
  contentId: a.content_id,
  expiresAt: a.expires_at,
  reviewedAt: a.reviewed_at,
  createdAt: a.created_at,
});
const actionColumns = sql`a.id, a.action::text as action, a.reason, a.actor_role, a.actor_id,
  a.report_id, a.content_type, a.content_id, a.expires_at, a.reviewed_at, a.created_at`;

/** Tells the member what happened to their account (ids and keys only; worded by the app). */
async function notify(
  tx: Tx,
  userId: string,
  key: 'warning' | 'suspended' | 'contentRemoved' | 'photoRejected',
  actionId: string,
) {
  await tx
    .insertInto('notifications')
    .values({
      user_id: userId,
      type: `account.${key === 'contentRemoved' ? 'content_removed' : key === 'photoRejected' ? 'photo_rejected' : key}`,
      title_key: `notifications.account.${key}`,
      // The action's id: the member's appeal names it (POST /v1/me/appeals).
      params: JSON.stringify({ actionId }),
      deep_link: 'flatrimony://notifications',
    })
    .execute();
}

async function insertAction(
  tx: Tx,
  staff: Staff,
  v: {
    targetUser: string | null;
    action: 'warn' | 'remove_content' | 'suspend' | 'ban' | 'restore';
    reason: string;
    reportId?: string | null;
    contentType?: string | null;
    contentId?: string | null;
    expiresAt?: Date | null;
    details?: Record<string, string>;
  },
): Promise<string> {
  const { rows } = await sql<{ id: string }>`
    insert into private.moderation_actions
      (target_user, action, reason, report_id, content_type, content_id, actor_id, actor_role, expires_at, details)
    values (${v.targetUser}, ${v.action}::public.mod_action, ${v.reason}, ${v.reportId ?? null},
            ${v.contentType ?? null}, ${v.contentId ?? null}, ${staff.id}, ${staff.role}, ${v.expiresAt ?? null},
            ${JSON.stringify(v.details ?? {})}::jsonb)
    returning id`.execute(tx);
  return rows[0]!.id;
}

/** The address as Supabase Auth stores it (lower case). */
const authEmail = (email: string) => email.trim().toLowerCase();

export function pgAdminRepository(
  db: Database,
  deps: { hasher: IdentifierHasher; cipher: FieldCipher },
): AdminRepository {
  /** The mailbox's lookup hash, or null when the address is not one we could hash. */
  const mailboxHash = (email: string): Buffer | null => {
    try {
      return deps.hasher('account_email', email);
    } catch {
      return null;
    }
  };

  /** Bans a member by every hash we hold for them, suspends them for good and signs them out. */
  async function banIn(tx: Tx, staff: Staff, userId: string, reason: string, reportId?: string) {
    const who = await sql<{ email: string | null; dl: Buffer | null }>`
      select u.email, i.digilocker_id_hash as dl
        from auth.users u join public.profiles p on p.id = u.id
        left join private.identity_records i on i.user_id = u.id
       where u.id = ${userId} for update of p`.execute(tx);
    const w = who.rows[0];
    if (!w) return null;
    const emailHash = w.email ? mailboxHash(w.email) : null;
    const devices = await sql<{ device_hash: Buffer }>`
      select distinct device_hash from public.devices where user_id = ${userId}`.execute(tx);
    const actionId = await insertAction(tx, staff, {
      targetUser: userId,
      action: 'ban',
      reason,
      reportId: reportId ?? null,
    });
    const rows = [
      ...(emailHash || w.dl ? [{ email: emailHash, device: null, dl: w.dl }] : []),
      ...devices.rows.map((d) => ({ email: null, device: d.device_hash, dl: null })),
    ];
    for (const r of rows)
      await sql`insert into private.banned_identities (email_hash, device_hash, digilocker_id_hash, reason, created_by, action_id)
                values (${r.email}, ${r.device}, ${r.dl}, ${reason.slice(0, 500)}, ${staff.id}, ${actionId})`.execute(
        tx,
      );
    await sql`update public.profiles set suspended_until = 'infinity' where id = ${userId}`.execute(
      tx,
    );
    await sql`delete from auth.sessions where user_id = ${userId}`.execute(tx);
    await sql`update public.devices set push_token = null where user_id = ${userId}`.execute(tx);
    return { actionId, email: !!emailHash, devices: devices.rows.length, digilocker: !!w.dl };
  }

  return {
    async staffRole(userId) {
      const { rows } = await sql<{ role: StaffRole }>`
        select role from private.staff_roles where user_id = ${userId}`.execute(db);
      return rows[0]?.role ?? null;
    },

    async reports({ open, priority, cursor, limit, now }) {
      const c = decodeCursor(cursor, open);
      const statuses = open ? sql`('open', 'in_review')` : sql`('actioned', 'dismissed')`;
      const after = !c
        ? sql`true`
        : open
          ? sql`(r.priority, r.created_at, r.id) > (${Number(c[0])}, ${String(c[1])}::timestamptz, ${String(c[2])}::uuid)`
          : sql`(r.resolved_at, r.id) < (${String(c[0])}::timestamptz, ${String(c[1])}::uuid)`;
      const order = open ? sql`r.priority, r.created_at, r.id` : sql`r.resolved_at desc, r.id desc`;
      const { rows } = await sql<RawReport>`
        select ${reportSelect}
          from public.reports r
          left join public.profiles rp on rp.id = r.reporter_id
          left join public.profiles tp on tp.id = r.target_user_id
         where r.status in ${statuses}
           and ${priority ? sql`r.priority = ${priority}` : sql`true`}
           and ${after}
         order by ${order}
         limit ${limit + 1}`.execute(db);
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const nextCursor =
        rows.length > limit && last
          ? encodeCursor(
              open ? [last.priority, last.created_text, last.id] : [last.resolved_text!, last.id],
            )
          : null;
      return { rows: page.map((r) => toReport(r, now)), nextCursor };
    },

    async report(id, now) {
      const { rows } = await sql<RawReport>`
        select ${reportSelect}
          from public.reports r
          left join public.profiles rp on rp.id = r.reporter_id
          left join public.profiles tp on tp.id = r.target_user_id
         where r.id = ${id}`.execute(db);
      const r = rows[0];
      if (!r) return null;
      // The chat around a reported message (10 before, 10 after), or the end of the reported chat.
      let messages: ReportDetailRow['messages'] = [];
      const matchId =
        r.target_type === 'message'
          ? ((
              await sql<{
                match_id: string;
              }>`select match_id from public.messages where id = ${r.target_id}
                union all select match_id from private.message_tombstones where message_id = ${r.target_id}
                limit 1`.execute(db)
            ).rows[0]?.match_id ?? r.match_id)
          : r.match_id;
      if (matchId) {
        const at =
          r.target_type === 'message'
            ? sql`(select created_at from public.messages where id = ${r.target_id}
                   union all select created_at from private.message_tombstones where message_id = ${r.target_id}
                   limit 1)`
            : sql`now()`;
        const { rows: msgs } = await sql<{
          id: string;
          sender_id: string | null;
          body: string | null;
          kind: string;
          created_at: Date;
          deleted: boolean;
          image_key: string | null;
        }>`
          (select m.id, m.sender_id, coalesce(m.body, t.body) as body, m.kind::text as kind, m.created_at,
                  m.deleted_at is not null as deleted,
                  coalesce(m.metadata -> 'image' ->> 'key', t.metadata -> 'image' ->> 'key') as image_key
             from public.messages m left join private.message_tombstones t on t.message_id = m.id
            where m.match_id = ${matchId} and m.created_at <= coalesce(${at}, now())
            order by m.created_at desc limit 11)
          union all
          (select m.id, m.sender_id, coalesce(m.body, t.body), m.kind::text, m.created_at,
                  m.deleted_at is not null,
                  coalesce(m.metadata -> 'image' ->> 'key', t.metadata -> 'image' ->> 'key')
             from public.messages m left join private.message_tombstones t on t.message_id = m.id
            where m.match_id = ${matchId} and m.created_at > coalesce(${at}, now())
            order by m.created_at limit 10)`.execute(db);
        messages = msgs
          .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())
          .map((m) => ({
            id: m.id,
            senderId: m.sender_id,
            senderName: null,
            body: m.body,
            kind: m.kind,
            createdAt: m.created_at,
            deleted: m.deleted,
            reported: r.target_type === 'message' && m.id === r.target_id,
            imageKey: m.image_key,
          }));
      }
      // A message in a home chat: the messages around it there, to read them in context.
      const home =
        r.target_type === 'message' && !matchId
          ? (
              await sql<{ stay_id: string; created_at: Date }>`
                select stay_id, created_at from public.stay_messages where id = ${r.target_id}`.execute(
                db,
              )
            ).rows[0]
          : undefined;
      if (home) {
        const { rows: msgs } = await sql<{
          id: string;
          sender_id: string | null;
          sender_name: string | null;
          body: string;
          created_at: Date;
          deleted: boolean;
        }>`
          select m.id, m.sender_id, p.display_name as sender_name, m.body, m.created_at,
                 m.deleted_at is not null as deleted
            from (
              (select * from public.stay_messages
                where stay_id = ${home.stay_id} and created_at <= (select created_at from public.stay_messages where id = ${r.target_id})
                order by created_at desc limit 11)
              union all
              (select * from public.stay_messages
                where stay_id = ${home.stay_id} and created_at > (select created_at from public.stay_messages where id = ${r.target_id})
                order by created_at limit 10)) m
            left join public.profiles p on p.id = m.sender_id
           order by m.created_at, m.id`.execute(db);
        messages = msgs.map((m) => ({
          id: m.id,
          senderId: m.sender_id,
          senderName: m.sender_name,
          body: m.body,
          kind: 'text',
          createdAt: m.created_at,
          deleted: m.deleted,
          reported: m.id === r.target_id,
          imageKey: null,
        }));
      }
      const listing =
        r.target_type === 'listing'
          ? ((
              await sql<{ id: string; title: string; status: string }>`
                select id, title, status::text as status from public.listings where id = ${r.target_id}`.execute(
                db,
              )
            ).rows[0] ?? null)
          : null;
      // A flagged Passport item (FR-PASS-06): a reference's text, or the confirmed habit.
      const passportItem =
        r.target_type === 'reference'
          ? ((
              await sql<{ kind: 'confirmation' | 'reference'; text: string; removed: boolean }>`
                select 'reference' as kind, body as text, moderation_status = 'rejected' as removed
                  from public.flatmate_references where id = ${r.target_id}
                union all
                select 'confirmation', 'Confirmed habit: ' || t.label_en, hc.is_hidden
                  from public.habit_confirmations hc join ref.habit_tags t on t.id = hc.tag_id
                 where hc.id = ${r.target_id}`.execute(db)
            ).rows[0] ?? null)
          : null;
      const other = r.target_user_id
        ? (
            await sql<{ n: number }>`select count(*)::int as n from public.reports
              where target_user_id = ${r.target_user_id} and id <> ${r.id}`.execute(db)
          ).rows[0]!.n
        : 0;
      const actions = r.target_user_id
        ? (
            await sql<RawAction>`select ${actionColumns} from private.moderation_actions a
              where a.target_user = ${r.target_user_id} order by a.created_at desc limit 20`.execute(
              db,
            )
          ).rows.map(toAction)
        : [];
      return {
        report: {
          ...toReport(r, now),
          details: r.details,
          matchId: r.match_id,
          resolutionNote: r.resolution_note,
          resolvedAt: r.resolved_at,
          action: r.action,
        },
        homeChat: !!home,
        messages,
        listing,
        passportItem,
        otherReports: other,
        actions,
      };
    },

    async decideReport(staff, reportId, d) {
      return db.transaction().execute(async (tx): Promise<DecideOutcome> => {
        await actAs(tx, staff);
        const r = (
          await sql<{
            status: string;
            target_type: string;
            target_id: string;
            target_user_id: string | null;
            reporter_id: string | null;
          }>`select status::text as status, target_type::text as target_type, target_id, target_user_id, reporter_id
               from public.reports where id = ${reportId} for update`.execute(tx)
        ).rows[0];
        if (!r) return { status: 'not_found' };
        if (r.target_user_id === staff.id || r.reporter_id === staff.id)
          return { status: 'own_report' };
        if (r.status === 'actioned' || r.status === 'dismissed')
          return { status: 'already_decided' };
        let actionId: string | null = null;
        const member = r.target_user_id;
        if (d.action !== 'dismiss' && !member && d.action !== 'remove_content')
          return { status: 'no_member' };
        switch (d.action) {
          case 'dismiss':
            break;
          case 'warn':
            actionId = await insertAction(tx, staff, {
              targetUser: member,
              action: 'warn',
              reason: d.reason,
              reportId,
            });
            await notify(tx, member!, 'warning', actionId);
            break;
          case 'remove_content': {
            if (r.target_type === 'message') {
              await sql`update public.messages set deleted_at = now()
                                   where id = ${r.target_id} and deleted_at is null`.execute(tx);
              // Or one in a home chat (FR-CHAT-10): message ids are unique across both.
              await sql`update public.stay_messages set deleted_at = now()
                         where id = ${r.target_id} and deleted_at is null`.execute(tx);
            } else if (r.target_type === 'listing') {
              await sql`update public.listings set status = 'removed'
                         where id = ${r.target_id} and deleted_at is null`.execute(tx);
            } else if (r.target_type === 'reference') {
              // A Passport item (FR-PASS-06): a reference is rejected, a confirmation hidden.
              await sql`update public.flatmate_references set moderation_status = 'rejected'
                         where id = ${r.target_id}`.execute(tx);
              await sql`update public.habit_confirmations set is_hidden = true
                         where id = ${r.target_id}`.execute(tx);
            } else return { status: 'not_applicable' };
            actionId = await insertAction(tx, staff, {
              targetUser: member,
              action: 'remove_content',
              reason: d.reason,
              reportId,
              contentType: r.target_type,
              contentId: r.target_id,
            });
            if (member) await notify(tx, member, 'contentRemoved', actionId);
            break;
          }
          case 'suspend': {
            const days = d.suspendDays ?? 7;
            const until = (
              await sql<{ until: Date }>`
                update public.profiles
                   set suspended_until = greatest(coalesce(suspended_until, now()), now() + make_interval(days => ${days}::int))
                 where id = ${member} returning suspended_until as until`.execute(tx)
            ).rows[0];
            if (!until) return { status: 'no_member' };
            actionId = await insertAction(tx, staff, {
              targetUser: member,
              action: 'suspend',
              reason: d.reason,
              reportId,
              expiresAt: until.until,
            });
            await notify(tx, member!, 'suspended', actionId);
            break;
          }
          case 'ban': {
            const done = await banIn(tx, staff, member!, d.reason, reportId);
            if (!done) return { status: 'no_member' };
            actionId = done.actionId;
            break;
          }
        }
        const status = d.action === 'dismiss' ? 'dismissed' : 'actioned';
        await sql`update public.reports
                     set status = ${status}::public.report_status,
                         action = ${d.action === 'dismiss' ? 'none' : d.action}::public.mod_action,
                         resolver_id = ${staff.id}, resolution_note = ${d.reason}, resolved_at = now()
                   where id = ${reportId}`.execute(tx);
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: `moderation.report.${status}`,
            target_type: 'report',
            target_id: reportId,
          })
          .execute();
        return { status: 'ok', reportStatus: status, actionId };
      });
    },

    async photoQueue() {
      const { rows } = await sql<{
        id: string;
        storage_path: string;
        position: number;
        has_face: boolean | null;
        created_at: Date;
        user_id: string;
        display_name: string;
        total: number;
      }>`
        select ph.id, ph.storage_path, ph.position, ph.has_face, ph.created_at, ph.user_id,
               p.display_name, (count(*) over ())::int as total
          from public.profile_photos ph
          join public.profiles p on p.id = ph.user_id and p.deleted_at is null
         where ph.moderation_status = 'pending'
         order by ph.created_at, ph.id
         limit 60`.execute(db);
      return {
        total: rows[0]?.total ?? 0,
        rows: rows.map((r) => ({
          id: r.id,
          key: r.storage_path,
          owner: { id: r.user_id, displayName: r.display_name, deleted: false },
          isMain: r.position === 0,
          hasFace: r.has_face,
          createdAt: r.created_at,
        })),
      };
    },

    async decidePhoto(staff, photoId, approve, reason) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        // The owner first, as every photo write does, so a reorder cannot bring the old status back.
        const { rows } = await sql<{ user_id: string }>`
          select p.id as user_id from public.profiles p
           where p.id = (select user_id from public.profile_photos where id = ${photoId})
             for update`.execute(tx);
        const owner = rows[0]?.user_id;
        if (!owner) return 'not_found' as const;
        if (owner === staff.id) return 'own_photo' as const;
        const done = await sql`
          update public.profile_photos
             set moderation_status = ${approve ? 'approved' : 'rejected'}::public.moderation_status
           where id = ${photoId} and moderation_status = 'pending'`.execute(tx);
        if (Number(done.numAffectedRows ?? 0) === 0) return 'not_found' as const;
        if (!approve) {
          const actionId = await insertAction(tx, staff, {
            targetUser: owner,
            action: 'remove_content',
            reason: reason!,
            contentType: 'photo',
            contentId: photoId,
          });
          await notify(tx, owner, 'photoRejected', actionId);
          await recomputeCompletion(tx, owner);
        }
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: approve ? 'moderation.photo.approve' : 'moderation.photo.reject',
            target_type: 'photo',
            target_id: photoId,
            metadata: JSON.stringify(reason ? { reason } : {}),
          })
          .execute();
        return 'ok' as const;
      });
    },

    async removeFromStay(staff, userId, reason) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const { rows } = await sql<{ stay_id: string; status: string }>`
          select sm.stay_id, s.status::text as status
            from public.stay_members sm join public.stays s on s.id = sm.stay_id
           where sm.user_id = ${userId} and sm.left_on is null
             for update of s`.execute(tx);
        const home = rows[0];
        if (!home) return 'not_found' as const;
        if (home.status === 'active') await removeFromStayIn(tx, home.stay_id, userId);
        else await leaveStayIn(tx, home.stay_id, userId, null);
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: 'admin.stay.remove_member',
            target_type: 'user',
            target_id: userId,
            metadata: JSON.stringify({ reason, stayId: home.stay_id }),
          })
          .execute();
        return 'ok' as const;
      });
    },

    async listingQueue() {
      const { rows } = await sql<{
        id: string;
        title: string;
        owner_id: string;
        owner_name: string;
        owner_deleted: boolean;
        risk_score: number | null;
        review_notes: string | null;
        rent_per_person_inr: number;
        updated_at: Date;
        description: string | null;
        area: string;
        bhk: number;
        room_type: string;
        deposit_per_person_inr: number;
        monthly_costs_inr: number;
        available_from: string;
        media: { id: string; kind: 'photo' | 'walkthrough_video'; key: string }[];
      }>`
        select l.description, a.name_en as area, l.bhk, l.room_type::text as room_type,
               l.deposit_per_person_inr, coalesce(c.recurring_costs_per_person_inr, 0) as monthly_costs_inr,
               l.available_from::text as available_from,
               coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'key', m.storage_key)
                                          order by m.kind, m.position)
                           from public.listing_media m where m.listing_id = l.id), '[]'::jsonb) as media,
               l.id, l.title, l.owner_id, p.display_name as owner_name, p.deleted_at is not null as owner_deleted,
               l.risk_score, l.review_notes, l.rent_per_person_inr, l.updated_at
          from public.listings l join public.profiles p on p.id = l.owner_id
          join ref.areas a on a.id = l.area_id
          left join public.listing_costs c on c.listing_id = l.id
         where l.status = 'pending_review' and l.deleted_at is null
         order by l.risk_score desc nulls last, l.updated_at
         limit 100`.execute(db);
      return rows.map((l) => ({
        id: l.id,
        title: l.title,
        owner: { id: l.owner_id, displayName: l.owner_name, deleted: l.owner_deleted },
        riskScore: l.risk_score,
        reviewNotes: l.review_notes,
        rentPerPersonInr: l.rent_per_person_inr,
        updatedAt: l.updated_at,
        description: l.description,
        area: l.area,
        bhk: l.bhk,
        roomType: l.room_type,
        depositPerPersonInr: l.deposit_per_person_inr,
        monthlyCostsInr: l.monthly_costs_inr,
        availableFrom: l.available_from,
        photos: l.media.filter((m) => m.kind === 'photo').map(({ id, key }) => ({ id, key })),
        videoKey: l.media.find((m) => m.kind === 'walkthrough_video')?.key ?? null,
      }));
    },

    async decideListing(staff, listingId, approve, reason) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const l = (
          await sql<{ owner_id: string }>`select owner_id from public.listings
            where id = ${listingId} and status = 'pending_review' and deleted_at is null for update`.execute(
            tx,
          )
        ).rows[0];
        if (!l) return 'not_found' as const;
        await sql`update public.listings set status = ${approve ? 'active' : 'removed'}::public.listing_status,
                    published_at = case when ${approve} then coalesce(published_at, now()) else published_at end
                  where id = ${listingId}`.execute(tx);
        if (!approve)
          await insertAction(tx, staff, {
            targetUser: l.owner_id,
            action: 'remove_content',
            reason,
            contentType: 'listing',
            contentId: listingId,
          });
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: approve ? 'moderation.listing.approve' : 'moderation.listing.reject',
            target_type: 'listing',
            target_id: listingId,
            metadata: JSON.stringify({ reason }),
          })
          .execute();
        await tx
          .insertInto('notifications')
          .values({
            user_id: l.owner_id,
            type: approve ? 'listing.approved' : 'listing.rejected',
            title_key: approve
              ? 'notifications.listing.approved'
              : 'notifications.listing.rejected',
            params: JSON.stringify({ listingId }),
            deep_link: 'flatrimony://my-flat',
          })
          .execute();
        return 'ok' as const;
      });
    },

    async brokerQueue() {
      const { rows } = await sql<{
        user_id: string;
        display_name: string;
        deleted: boolean;
        score: number;
        signals: number;
        last_signal_at: Date | null;
        on_hold: boolean;
        pending: string | null;
      }>`
        select b.user_id, p.display_name, p.deleted_at is not null as deleted, b.score, b.signals,
               b.last_signal_at, p.review_hold_at is not null as on_hold,
               (select a.id from private.moderation_actions a
                 where a.target_user = b.user_id and a.actor_role = 'system' and a.reviewed_at is null
                 order by a.created_at desc limit 1) as pending
          from private.broker_risk b join public.profiles p on p.id = b.user_id
         where b.score > 0 and p.deleted_at is null
         order by (p.review_hold_at is not null) desc, b.score desc
         limit 100`.execute(db);
      return rows.map((b) => ({
        member: { id: b.user_id, displayName: b.display_name, deleted: b.deleted },
        score: b.score,
        signals: b.signals,
        lastSignalAt: b.last_signal_at,
        onHold: b.on_hold,
        pendingActionId: b.pending,
      }));
    },

    async reviewAction(staff, actionId, outcome, reason) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const a = (
          await sql<{ target_user: string | null; reviewed_at: Date | null }>`
            select target_user, reviewed_at from private.moderation_actions
             where id = ${actionId} and actor_role = 'system' for update`.execute(tx)
        ).rows[0];
        if (!a) return 'not_found' as const;
        if (a.reviewed_at) return 'already_reviewed' as const;
        await sql`update private.moderation_actions set reviewed_by = ${staff.id}, reviewed_at = now()
                   where id = ${actionId}`.execute(tx);
        // Restoring the account lifts the hold (0030's trigger on a restore that names no content).
        if (outcome === 'restore' && a.target_user)
          await insertAction(tx, staff, { targetUser: a.target_user, action: 'restore', reason });
        return 'ok' as const;
      });
    },

    async member(userId, now) {
      const { rows } = await sql<{
        id: string;
        display_name: string;
        deleted: boolean;
        intent: string;
        category: string | null;
        is_identity_verified: boolean;
        verified_gender: string | null;
        is_paused: boolean;
        on_hold: boolean;
        suspended_until: Date | null;
        created_at: Date;
        last_active_at: Date | null;
        email: string | null;
      }>`
        select p.id, p.display_name, p.deleted_at is not null as deleted, p.intent::text as intent,
               p.category::text as category, p.is_identity_verified, p.verified_gender::text as verified_gender,
               p.is_paused, p.review_hold_at is not null as on_hold,
               case when p.suspended_until = 'infinity' then null else p.suspended_until end as suspended_until,
               p.created_at, p.last_active_at, u.email
          from public.profiles p join auth.users u on u.id = p.id
         where p.id = ${userId}`.execute(db);
      const p = rows[0];
      if (!p) return null;
      const banned = (
        await sql<{ b: boolean }>`select exists (select 1 from private.moderation_actions a
          where a.target_user = ${userId} and a.action = 'ban'
            and not exists (select 1 from public.appeals ap where ap.action_id = a.id and ap.status = 'actioned')) as b`.execute(
          db,
        )
      ).rows[0]!.b;
      const verifications = (
        await sql<{ type: string; status: string; completed_at: Date | null }>`
          select type::text as type, status::text as status, completed_at from public.verifications
           where user_id = ${userId} order by started_at desc limit 10`.execute(db)
      ).rows.map((v) => ({ type: v.type, status: v.status, completedAt: v.completed_at }));
      const listings = (
        await sql<{ id: string; title: string; status: string }>`
          select id, title, status::text as status from public.listings where owner_id = ${userId}
           order by created_at desc limit 10`.execute(db)
      ).rows;
      const home = (
        await sql<{
          id: string;
          status: MemberStayRow['status'];
          joined_on: string;
          leaving_on: string | null;
          others: MemberRef[];
        }>`
          select s.id, s.status::text as status, sm.joined_on::text as joined_on,
                 sm.leaving_on::text as leaving_on,
                 coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'displayName', o.display_name,
                                                               'deleted', o.deleted_at is not null)
                                            order by om.joined_on, o.id)
                             from public.stay_members om join public.profiles o on o.id = om.user_id
                            where om.stay_id = s.id and om.left_on is null and om.user_id <> ${userId}),
                          '[]'::jsonb) as others
            from public.stay_members sm join public.stays s on s.id = sm.stay_id
           where sm.user_id = ${userId} and sm.left_on is null`.execute(db)
      ).rows[0];
      const stay: MemberStayRow | null = home
        ? {
            id: home.id,
            status: home.status,
            joinedOn: home.joined_on,
            leavingOn: home.leaving_on,
            others: home.others,
          }
        : null;
      const reportsAbout = (
        await sql<RawReport>`
          select ${reportSelect}
            from public.reports r
            left join public.profiles rp on rp.id = r.reporter_id
            left join public.profiles tp on tp.id = r.target_user_id
           where r.target_user_id = ${userId} order by r.created_at desc limit 20`.execute(db)
      ).rows.map((r) => toReport(r, now));
      const reportsMade = (
        await sql<{
          n: number;
        }>`select count(*)::int as n from public.reports where reporter_id = ${userId}`.execute(db)
      ).rows[0]!.n;
      const broker =
        (
          await sql<{
            score: number;
            signals: number;
          }>`select score, signals from private.broker_risk
            where user_id = ${userId}`.execute(db)
        ).rows[0] ?? null;
      const actions = (
        await sql<RawAction>`select ${actionColumns} from private.moderation_actions a
          where a.target_user = ${userId} order by a.created_at desc limit 50`.execute(db)
      ).rows.map(toAction);
      return {
        member: {
          id: p.id,
          displayName: p.display_name,
          deleted: p.deleted,
          intent: p.intent,
          category: p.category,
          identityVerified: p.is_identity_verified,
          verifiedGender: p.verified_gender,
          isPaused: p.is_paused,
          onHold: p.on_hold,
          suspendedUntil: p.suspended_until,
          banned,
          createdAt: p.created_at,
          lastActiveAt: p.last_active_at,
        },
        emailMasked: p.email ? emailHint(p.email) : null,
        verifications,
        listings,
        stay,
        reportsAbout,
        reportsMade,
        broker,
        actions,
      };
    },

    async findByEmail(staff, email, reason) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const found = (
          await sql<{ id: string }>`
            select u.id from auth.users u join public.profiles p on p.id = u.id
             where u.email = ${authEmail(email)}`.execute(tx)
        ).rows[0];
        if (!found) return null;
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: 'admin.member.lookup',
            target_type: 'user',
            target_id: found.id,
            // The reason, never the address (docs/03 §13.1).
            metadata: JSON.stringify({ reason }),
          })
          .execute();
        return found.id;
      });
    },

    async revealPii(staff, userId, field, reason, listingId) {
      return db.transaction().execute(async (tx) => {
        // The most sensitive route: the role is re-read here too.
        await actAs(tx, staff);
        let value: string | null;
        if (field === 'email') {
          value =
            (
              await sql<{
                email: string | null;
              }>`select email from auth.users where id = ${userId}`.execute(tx)
            ).rows[0]?.email ?? null;
        } else {
          const l = (
            await sql<{ address_enc: Buffer | null }>`select address_enc from public.listings
              where id = ${listingId!} and owner_id = ${userId}`.execute(tx)
          ).rows[0];
          value = l?.address_enc ? deps.cipher.decrypt(l.address_enc, listingId!) : null;
        }
        if (value === null) return null;
        // The reason is recorded before the value leaves (FR-ADM-04); never the value itself.
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: `admin.pii.${field}`,
            target_type: field === 'email' ? 'user' : 'listing',
            target_id: field === 'email' ? userId : listingId!,
            metadata: JSON.stringify({ reason, userId }),
          })
          .execute();
        return value;
      });
    },

    async scenarioQuestions() {
      const { rows } = await sql<{
        id: string;
        attribute: AdminScenarioQuestion['attribute'];
        prompt_en: string;
        prompt_hi: string;
        options: { id: string; label_en: string; label_hi: string; value: number }[];
        sort_order: number;
        is_active: boolean;
        answers: number;
      }>`
        select q.id, q.attribute, q.prompt_en, q.prompt_hi, q.options, q.sort_order, q.is_active,
               (select count(*)::int from public.scenario_answers a where a.question_id = q.id) as answers
          from ref.scenario_questions q
         order by q.sort_order, q.id`.execute(db);
      return rows.map((q) => ({
        id: q.id,
        attribute: q.attribute,
        promptEn: q.prompt_en,
        promptHi: q.prompt_hi,
        options: q.options.map((o) => ({
          id: o.id,
          labelEn: o.label_en,
          labelHi: o.label_hi,
          value: Number(o.value),
        })),
        sortOrder: q.sort_order,
        isActive: q.is_active,
        answers: q.answers,
      }));
    },

    async createScenarioQuestion(staff, q) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const made = await sql`
          insert into ref.scenario_questions (id, attribute, prompt_en, prompt_hi, options, sort_order, is_active)
          values (${q.id}, ${q.attribute}::public.lifestyle_attribute, ${q.promptEn}, ${q.promptHi},
                  ${JSON.stringify(scenarioOptionsRow(q.options))}::jsonb, ${q.sortOrder}, ${q.isActive})
          on conflict (id) do nothing`.execute(tx);
        if (!Number(made.numAffectedRows ?? 0)) return { status: 'exists' as const };
        await auditScenario(tx, staff, 'admin.scenario.create', q.id, q.reason);
        return { status: 'ok' as const };
      });
    },

    async updateScenarioQuestion(staff, id, q) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const found =
          await sql`select 1 from ref.scenario_questions where id = ${id} for update`.execute(tx);
        if (!found.rows.length) return { status: 'not_found' as const };
        // An option a member chose stays: their answer must keep pointing at it.
        const kept = q.options.map((o) => o.id);
        const orphaned = await sql`
          select 1 from public.scenario_answers
           where question_id = ${id} and not (option_id = any(${kept}::text[])) limit 1`.execute(
          tx,
        );
        if (orphaned.rows.length) return { status: 'option_in_use' as const };
        await sql`
          update ref.scenario_questions
             set attribute = ${q.attribute}::public.lifestyle_attribute, prompt_en = ${q.promptEn},
                 prompt_hi = ${q.promptHi},
                 options = ${JSON.stringify(scenarioOptionsRow(q.options))}::jsonb,
                 sort_order = ${q.sortOrder}, is_active = ${q.isActive}
           where id = ${id}`.execute(tx);
        await auditScenario(tx, staff, 'admin.scenario.update', id, q.reason);
        return { status: 'ok' as const };
      });
    },

    async changeEmail(staff, userId, newEmail, reason) {
      const address = authEmail(newEmail);
      const hash = deps.hasher('account_email', address);
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const member = (
          await sql<{ email: string | null }>`
            select u.email from auth.users u join public.profiles p on p.id = u.id
             where u.id = ${userId} and p.deleted_at is null
             for update of u`.execute(tx)
        ).rows[0];
        if (!member) return { status: 'not_found' as const };
        if (member.email === address) return { status: 'same' as const };
        const taken = await sql`
          select 1 from auth.users where email = ${address} and id <> ${userId}
          union all
          select 1 from private.user_contact where email_hash = ${hash} and user_id <> ${userId}`.execute(
          tx,
        );
        if (taken.rows.length) return { status: 'in_use' as const };
        const banned = await sql`select 1 from private.banned_identities
                                  where email_hash = ${hash}`.execute(tx);
        if (banned.rows.length) return { status: 'banned' as const };
        await sql`
          update auth.users
             set email = ${address}, email_confirmed_at = now(), email_change = '',
                 email_change_token_new = '', email_change_token_current = '',
                 email_change_confirm_status = 0, email_change_sent_at = null, updated_at = now()
           where id = ${userId}`.execute(tx);
        // The old mailbox's Google account must not open this account any more; the email identity
        // is the new address. Codes already sent to the old one are void.
        await sql`delete from auth.identities where user_id = ${userId} and provider <> 'email'`.execute(
          tx,
        );
        await sql`
          insert into auth.identities
                 (user_id, provider, provider_id, identity_data, created_at, updated_at)
          values (${userId}::uuid, 'email', ${userId}::text,
                  jsonb_build_object('sub', ${userId}::text, 'email', ${address}::text,
                                     'email_verified', true, 'phone_verified', false), now(), now())
          on conflict (provider_id, provider) do update
            set identity_data = excluded.identity_data, updated_at = now()`.execute(tx);
        await sql`delete from auth.one_time_tokens where user_id = ${userId}`.execute(tx);
        await sql`update private.user_contact set email_hash = ${hash}
                   where user_id = ${userId}`.execute(tx);
        // Whoever holds the old mailbox is signed out (refresh tokens go with their sessions).
        const ended = await sql`delete from auth.sessions where user_id = ${userId}`.execute(tx);
        await sql`update public.devices set push_token = null
                   where user_id = ${userId} and push_token is not null`.execute(tx);
        const sessionsEnded = Number(ended.numAffectedRows ?? 0);
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: 'admin.email.change',
            target_type: 'user',
            target_id: userId,
            // The reason, never an address (docs/03 §13.1).
            metadata: JSON.stringify({ reason, sessionsEnded }),
          })
          .execute();
        return { status: 'ok' as const, sessionsEnded };
      });
    },

    async ban(staff, userId, reason, reportId) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        return banIn(tx, staff, userId, reason, reportId);
      });
    },

    async appeals(includeBans) {
      const { rows } = await sql<
        RawAction & {
          appeal_id: string;
          message: string;
          status: AppealRow['status'];
          appeal_at: Date;
          member_id: string | null;
          member_name: string | null;
          member_deleted: boolean;
        }
      >`
        select ap.id as appeal_id, ap.message, ap.status::text as status, ap.created_at as appeal_at,
               p.id as member_id, p.display_name as member_name, p.deleted_at is not null as member_deleted,
               ${actionColumns}
          from public.appeals ap
          join private.moderation_actions a on a.id = ap.action_id
          left join public.profiles p on p.id = ap.user_id
         where ap.status = 'open' and (${includeBans} or a.action <> 'ban')
         order by ap.created_at
         limit 100`.execute(db);
      return rows.map((r) => ({
        id: r.appeal_id,
        member: r.member_id
          ? { id: r.member_id, displayName: r.member_name ?? '', deleted: r.member_deleted }
          : null,
        action: toAction(r),
        message: r.message,
        status: r.status,
        createdAt: r.appeal_at,
      }));
    },

    async decideAppeal(staff, appealId, outcome, note) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const ap = (
          await sql<{
            status: string;
            user_id: string;
            action_id: string;
            actor_id: string | null;
            actor_role: string;
            action: string;
            content_type: string | null;
            content_id: string | null;
            reviewed_at: Date | null;
          }>`
            select ap.status::text as status, ap.user_id, ap.action_id, a.actor_id, a.actor_role,
                   a.action::text as action, a.content_type, a.content_id, a.reviewed_at
              from public.appeals ap join private.moderation_actions a on a.id = ap.action_id
             where ap.id = ${appealId} for update of ap, a`.execute(tx)
        ).rows[0];
        if (!ap) return 'not_found' as const;
        // Bans by identity are admin decisions both ways (docs/05 §3).
        if (ap.action === 'ban' && staff.role !== 'admin') return 'not_found' as const;
        if (ap.status !== 'open') return 'already_decided' as const;
        // PRD §9.4: a different moderator decides, never the member themselves (the database
        // refuses both too).
        if (ap.actor_id === staff.id || ap.user_id === staff.id) return 'own_action' as const;
        await sql`update public.appeals set status = ${outcome}::public.report_status,
                    resolver_id = ${staff.id}, resolution_note = ${note}, resolved_at = now()
                  where id = ${appealId}`.execute(tx);
        // An appeal against an automatic pause is its review, whatever the outcome.
        if (ap.actor_role === 'system' && !ap.reviewed_at)
          await sql`update private.moderation_actions set reviewed_by = ${staff.id}, reviewed_at = now()
                     where id = ${ap.action_id}`.execute(tx);
        if (outcome === 'actioned') {
          // Reverse what the action did, then record the restore (naming the appealed action, so a
          // review hold is lifted only when the appeal was against the pause itself; 0032).
          if (ap.action === 'ban')
            await sql`delete from private.banned_identities where action_id = ${ap.action_id}`.execute(
              tx,
            );
          if (ap.action === 'suspend' || ap.action === 'ban')
            // What still stands decides: a ban not overturned, else the latest suspension not overturned.
            await sql`update public.profiles set suspended_until = (
                select case
                  when exists (select 1 from private.moderation_actions b
                                where b.target_user = ${ap.user_id} and b.action = 'ban'
                                  and not exists (select 1 from public.appeals x
                                                   where x.action_id = b.id and x.status = 'actioned'))
                    then 'infinity'::timestamptz
                  else (select max(s.expires_at) from private.moderation_actions s
                         where s.target_user = ${ap.user_id} and s.action = 'suspend' and s.expires_at > now()
                           and s.expires_at <> 'infinity'
                           and not exists (select 1 from public.appeals x
                                            where x.action_id = s.id and x.status = 'actioned'))
                end)
              where id = ${ap.user_id}`.execute(tx);
          // A removed listing comes back paused if it was ever live, else back in review.
          if (ap.action === 'remove_content' && ap.content_type === 'listing' && ap.content_id)
            await sql`update public.listings
                         set status = case when published_at is null then 'pending_review' else 'paused' end::public.listing_status
                       where id = ${ap.content_id} and status = 'removed' and deleted_at is null`.execute(
              tx,
            );
          // A photo rejected by mistake is shown after all.
          if (ap.action === 'remove_content' && ap.content_type === 'photo' && ap.content_id) {
            await sql`update public.profile_photos set moderation_status = 'approved'
                       where id = ${ap.content_id} and moderation_status = 'rejected'`.execute(tx);
            await recomputeCompletion(tx, ap.user_id);
          }
          // A removed message stays deleted (the chat cannot be rewritten); the restore records the
          // decision for the member's history.
          await insertAction(tx, staff, {
            targetUser: ap.user_id,
            action: 'restore',
            reason: note,
            details: { appealOf: ap.action_id },
            ...(ap.action === 'remove_content' && ap.content_id
              ? { contentType: ap.content_type, contentId: ap.content_id }
              : {}),
          });
        }
        return 'ok' as const;
      });
    },

    async createAppeal(userId, actionId, message) {
      return db.transaction().execute(async (tx) => {
        const a = (
          await sql<{ id: string }>`select id from private.moderation_actions
            where id = ${actionId} and target_user = ${userId} and action <> 'restore'`.execute(tx)
        ).rows[0];
        if (!a) return { status: 'not_found' as const };
        const made = await sql<{ id: string }>`
          insert into public.appeals (user_id, action_id, message) values (${userId}, ${actionId}, ${message})
          on conflict do nothing returning id`.execute(tx);
        if (!made.rows[0]) return { status: 'exists' as const };
        return { status: 'ok' as const, appealId: made.rows[0].id };
      });
    },

    async failedVerifications() {
      const { rows } = await sql<{
        id: string;
        user_id: string;
        display_name: string;
        deleted: boolean;
        type: string;
        failure_code: string | null;
        at: Date;
      }>`
        select v.id, v.user_id, p.display_name, p.deleted_at is not null as deleted, v.type::text as type,
               v.failure_code, coalesce(v.completed_at, v.started_at) as at
          from public.verifications v join public.profiles p on p.id = v.user_id
         where v.status = 'failed' and coalesce(v.completed_at, v.started_at) > now() - interval '30 days'
         order by at desc limit 100`.execute(db);
      return rows.map((v) => ({
        id: v.id,
        member: { id: v.user_id, displayName: v.display_name, deleted: v.deleted },
        type: v.type,
        failureCode: v.failure_code,
        at: v.at,
      }));
    },

    async configList() {
      const { rows } = await sql<{
        key: string;
        value: unknown;
        is_public: boolean;
        description: string | null;
        updated_at: Date | null;
        updated_by: string | null;
      }>`select key, value, is_public, description, updated_at, updated_by from ref.app_config order by key`.execute(
        db,
      );
      return rows.map((r) => ({
        key: r.key,
        value: r.value,
        isPublic: r.is_public,
        description: r.description,
        updatedAt: r.updated_at,
        updatedBy: r.updated_by,
      }));
    },

    async updateConfig(staff, key, value, reason) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const row = (
          await sql<{
            value: unknown;
          }>`select value from ref.app_config where key = ${key} for update`.execute(tx)
        ).rows[0];
        if (!row) return 'not_found' as const;
        // Known settings have their own rules (ranges, formats); others keep their kind of value.
        const rule = CONFIG_RULES[key];
        if (rule ? !rule.safeParse(value).success : !sameShape(row.value, value))
          return 'type_mismatch' as const;
        // An object keeps its keys (e.g. every consent purpose keeps a version).
        if (typeof row.value === 'object' && row.value !== null && !sameShape(row.value, value))
          return 'type_mismatch' as const;
        await sql`update ref.app_config set value = ${JSON.stringify(value)}::jsonb, updated_at = now(),
                    updated_by = ${staff.id} where key = ${key}`.execute(tx);
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: 'admin.config.update',
            target_type: 'config',
            target_id: key,
            metadata: JSON.stringify({ reason, from: row.value, to: value }),
          })
          .execute();
        return 'ok' as const;
      });
    },

    async products() {
      const defaults = [
        {
          code: 'move_pass_30d' as const,
          nameEn: 'Move Pass',
          nameHi: 'मूव पास',
          durationDays: 30,
        },
        {
          code: 'listing_boost_7d' as const,
          nameEn: 'Listing boost',
          nameHi: 'लिस्टिंग बूस्ट',
          durationDays: 7,
        },
      ];
      const { rows } = await sql<{
        code: string;
        name_en: string;
        name_hi: string;
        price_paise: string | number;
        duration_days: number;
        is_active: boolean;
      }>`select code::text as code, name_en, name_hi, price_paise, duration_days, is_active
           from ref.products`.execute(db);
      return defaults.map((d) => {
        const r = rows.find((x) => x.code === d.code);
        return r
          ? {
              code: d.code,
              nameEn: r.name_en,
              nameHi: r.name_hi,
              pricePaise: Number(r.price_paise),
              durationDays: r.duration_days,
              isActive: r.is_active,
            }
          : { ...d, pricePaise: null, isActive: false };
      });
    },

    async setProduct(staff, code, p) {
      const names: Record<string, [string, string, number]> = {
        move_pass_30d: ['Move Pass', 'मूव पास', 30],
        listing_boost_7d: ['Listing boost', 'लिस्टिंग बूस्ट', 7],
      };
      const [en, hi, days] = names[code]!;
      await db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        await sql`
          insert into ref.products (code, name_en, name_hi, price_paise, duration_days, is_active)
          values (${code}::public.product_code, ${en}, ${hi}, ${p.pricePaise}, ${days}, ${p.isActive})
          on conflict (code) do update set price_paise = excluded.price_paise,
            is_active = excluded.is_active, updated_at = now()`.execute(tx);
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: 'admin.product.update',
            target_type: 'product',
            target_id: code,
            metadata: JSON.stringify({
              reason: p.reason,
              pricePaise: p.pricePaise,
              isActive: p.isActive,
            }),
          })
          .execute();
      });
    },

    async memberPurchases(userId) {
      const { rows } = await sql<{
        id: string;
        product: 'move_pass_30d' | 'listing_boost_7d';
        listing_id: string | null;
        amount_paise: string | number;
        status: 'created' | 'paid' | 'failed' | 'refunded';
        valid_from: Date | null;
        valid_until: Date | null;
        refunded_at: Date | null;
        created_at: Date;
      }>`select id, product, listing_id, amount_paise, status, valid_from, valid_until, refunded_at, created_at
           from public.purchases where user_id = ${userId} and status <> 'created'
          order by created_at desc limit 50`.execute(db);
      return rows.map((r) => ({
        id: r.id,
        product: r.product,
        listingId: r.listing_id,
        amountPaise: Number(r.amount_paise),
        status: r.status,
        validFrom: r.valid_from,
        validUntil: r.valid_until,
        refundedAt: r.refunded_at,
        createdAt: r.created_at,
      }));
    },

    async paidPurchase(purchaseId) {
      const { rows } = await sql<{ provider_payment_id: string; amount_paise: string | number }>`
        select provider_payment_id, amount_paise from public.purchases
         where id = ${purchaseId} and status = 'paid'`.execute(db);
      return rows[0]
        ? { paymentId: rows[0].provider_payment_id, amountPaise: Number(rows[0].amount_paise) }
        : null;
    },

    async refundPurchase(staff, purchaseId, reason) {
      return db.transaction().execute(async (tx) => {
        await actAs(tx, staff);
        const { rows } = await sql<{ status: string }>`
          select status::text as status from public.purchases
           where id = ${purchaseId} for update`.execute(tx);
        if (!rows[0]) return { status: 'not_found' as const };
        if (rows[0].status !== 'paid') return { status: 'not_paid' as const };
        await sql`select private.refund_purchase(${purchaseId}, ${reason}, ${staff.id})`.execute(
          tx,
        );
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: 'admin.purchase.refund',
            target_type: 'purchase',
            target_id: purchaseId,
            metadata: JSON.stringify({ reason }),
          })
          .execute();
        return { status: 'ok' as const };
      });
    },

    async reviewAccounts() {
      const { rows } = await sql<{
        user_id: string;
        display_name: string;
        verified_gender: 'female' | 'male' | null;
        created_at: Date;
      }>`select r.user_id, p.display_name, p.verified_gender, r.created_at
           from private.review_accounts r join public.profiles p on p.id = r.user_id
          order by r.created_at`.execute(db);
      return rows.map((r) => ({
        userId: r.user_id,
        displayName: r.display_name,
        gender: r.verified_gender,
        createdAt: r.created_at,
      }));
    },

    async markReviewAccount(staff, email, gender) {
      return db.transaction().execute(async (tx) => {
        const user = (
          await sql<{ id: string; dob: string | null }>`
            select p.id, p.date_of_birth::text as dob from auth.users u
              join public.profiles p on p.id = u.id
             where u.email = ${authEmail(email)} and p.deleted_at is null
             for update of p`.execute(tx)
        ).rows[0];
        if (!user) return { status: 'not_found' as const };
        const userId = user.id;
        const placeholder = deps.hasher('digilocker', `play-review-account:${userId}`);
        // Never over a real DigiLocker identity: this is for test accounts only.
        const existing = (
          await sql<{
            hash: Buffer;
          }>`select digilocker_id_hash as hash from private.identity_records
                                      where user_id = ${userId}`.execute(tx)
        ).rows[0];
        if (existing && !existing.hash.equals(placeholder))
          return { status: 'really_verified' as const };
        // Recorded as verified without DigiLocker: a placeholder name, and an id hash that no real
        // DigiLocker identity can have (the documented exception, docs/07 T7.1).
        await sql`
          insert into private.identity_records
                 (user_id, verified_name_enc, verified_dob, verified_gender, digilocker_id_hash)
          values (${userId}, ${deps.cipher.encrypt('Play review account', userId)},
                  ${user.dob ?? '1995-01-01'}::date, ${gender}::public.verified_gender,
                  ${placeholder})
          on conflict (user_id) do update
            set verified_gender = excluded.verified_gender`.execute(tx);
        await sql`
          update public.profiles
             set is_identity_verified = true, verified_gender = ${gender}::public.verified_gender,
                 date_of_birth = coalesce(date_of_birth, ${user.dob ?? '1995-01-01'}::date),
                 category = case when category = 'women_only' and ${gender} <> 'female'
                                 then 'professional'::public.user_category else category end
           where id = ${userId}`.execute(tx);
        await sql`insert into private.review_accounts (user_id, created_by)
                  values (${userId}, ${staff.id}) on conflict (user_id) do nothing`.execute(tx);
        // A match with every other review account, ready to chat (reviewers try chat and
        // meet-ups with each other; they never meet real members).
        const created = await sql<{ id: string }>`
          insert into public.matches (user_a, user_b, kind, score, breakdown, status)
          select least(${userId}::uuid, r.user_id), greatest(${userId}::uuid, r.user_id),
                 'person', 100, '{}'::jsonb, 'chatting'
            from private.review_accounts r
           where r.user_id <> ${userId}
             and not exists (
               select 1 from public.matches m
                where m.user_a = least(${userId}::uuid, r.user_id)
                  and m.user_b = greatest(${userId}::uuid, r.user_id))
          returning id`.execute(tx);
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: staff.id,
            actor_role: staff.role,
            action: 'admin.review_account.mark',
            target_type: 'user',
            target_id: userId,
            metadata: JSON.stringify({ gender, matchesCreated: created.rows.length }),
          })
          .execute();
        return { status: 'ok' as const, userId, matchesCreated: created.rows.length };
      });
    },

    async metrics(days, now) {
      // India-time days, oldest first, ending today.
      const { rows } = await sql<{
        day: string;
        signups: number;
        verifications: number;
        matches: number;
        reports: number;
        listings: number;
      }>`
        with d as (
          select generate_series(
                   (${now}::timestamptz at time zone 'Asia/Kolkata')::date - (${days}::int - 1),
                   (${now}::timestamptz at time zone 'Asia/Kolkata')::date, interval '1 day')::date as day)
        select to_char(d.day, 'YYYY-MM-DD') as day,
          (select count(*)::int from public.profiles p where (p.created_at at time zone 'Asia/Kolkata')::date = d.day) as signups,
          (select count(*)::int from public.verifications v where v.status = 'verified'
             and (v.completed_at at time zone 'Asia/Kolkata')::date = d.day) as verifications,
          (select count(*)::int from public.matches m where (m.created_at at time zone 'Asia/Kolkata')::date = d.day) as matches,
          (select count(*)::int from public.reports r where (r.created_at at time zone 'Asia/Kolkata')::date = d.day) as reports,
          (select count(*)::int from public.listings l where (l.published_at at time zone 'Asia/Kolkata')::date = d.day) as listings
          from d order by d.day`.execute(db);
      const open = await sql<{ created_at: Date; priority: number }>`
        select created_at, priority from public.reports where status in ('open', 'in_review')`.execute(
        db,
      );
      const counts = (
        await sql<{ active: number; hold: number; appeals: number; photos: number }>`select
          (select count(*)::int from public.listings where status = 'active' and deleted_at is null) as active,
          (select count(*)::int from public.profiles where review_hold_at is not null and deleted_at is null) as hold,
          (select count(*)::int from public.appeals where status = 'open') as appeals,
          (select count(*)::int from public.profile_photos ph
             join public.profiles p on p.id = ph.user_id and p.deleted_at is null
            where ph.moderation_status = 'pending') as photos`.execute(db)
      ).rows[0]!;
      return {
        days: rows.map((r) => ({
          day: r.day,
          signups: r.signups,
          verifications: r.verifications,
          matches: r.matches,
          reports: r.reports,
          listingsPublished: r.listings,
        })),
        now: {
          activeListings: counts.active,
          openReports: open.rows.length,
          overdueReports: open.rows.filter(
            (o) => reportDueAt(o.created_at, o.priority).getTime() < now.getTime(),
          ).length,
          photosWaiting: counts.photos,
          accountsOnHold: counts.hold,
          openAppeals: counts.appeals,
        },
      };
    },

    async auditLog({ actorId, targetId, cursor, limit }) {
      if (cursor !== undefined && !/^\d{1,18}$/.test(cursor)) throw badCursor();
      const before = cursor ? sql`id < ${cursor}::bigint` : sql`true`;
      const { rows } = await sql<{
        id: string;
        actor_id: string | null;
        actor_role: string;
        action: string;
        target_type: string | null;
        target_id: string | null;
        metadata: Record<string, unknown> | null;
        created_at: Date;
      }>`
        select id::text as id, actor_id, actor_role, action, target_type, target_id, metadata, created_at
          from private.audit_log
         where ${before}
           and ${actorId ? sql`actor_id = ${actorId}` : sql`true`}
           and ${targetId ? sql`target_id = ${targetId}` : sql`true`}
         order by id desc limit ${limit + 1}`.execute(db);
      const page = rows.slice(0, limit);
      return {
        rows: page.map((r) => ({
          id: r.id,
          actorId: r.actor_id,
          actorRole: r.actor_role,
          action: r.action,
          targetType: r.target_type,
          targetId: r.target_id,
          metadata: r.metadata,
          createdAt: r.created_at,
        })),
        nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
      };
    },
  };
}

export const ADMIN_PAGE = PAGE;

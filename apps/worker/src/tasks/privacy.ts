/**
 * Privacy jobs and retention (T6.5; FR-PRIV-01, 02; NFR-PRIV-03; docs/04 §12):
 *
 * - `export.build` (job): the member's data as JSON (what Flatrimony holds about them: their
 *   account's email address, profile, answers, photos, listings, swipes, matches, the messages they
 *   sent, the meet-ups of their chats, reports, appeals and blocks they made, trusted contacts by
 *   name, safety sessions, settings), plus copies of their profile and listing photos, into the
 *   `data-exports` bucket. Columns go out only from an allow-list per table: never other members'
 *   messages, encrypted numbers and addresses, exact locations, token, device and photo hashes,
 *   push tokens or moderation's notes and scores. The member is notified; the files are kept 7
 *   days. A request that runs out of attempts fails, so the member can ask again.
 * - `account.purge` (job, 30 days after the deletion request): their storage objects go, the audit
 *   log notes the purge, then the auth user is deleted and everything of theirs cascades. Ban
 *   records (hashes) and the audit log stay (docs/04 §12). Walkthrough videos in R2 are counted on
 *   the audit line, for removal there.
 * - Every tick: exports past their 7 days are deleted; deck caches older than 24 hours go.
 * - Daily: passed swipes older than 90 days go.
 *
 * Logs carry ids and counts only.
 */
import { CHAT_RETENTION_DAYS } from '@flatrimony/shared';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { EXPORT_LIMITS } from '@flatrimony/shared';
import type { Database } from '../db.js';
import { defineJob, type Task } from '../runner.js';
import { CHAT_IMAGE_BUCKET } from './chat-purge.js';
import type { ObjectStore, VideoRemover } from '../storage.js';

export const EXPORT_BUCKET = 'data-exports';
export const EXPORT_KIND = 'export.build';
export const PURGE_KIND = 'account.purge';
/** Media buckets in Supabase Storage (the purge's store); others (R2 videos) are elsewhere. */
const STORE_BUCKETS = new Set(['profile-photos', 'listing-photos']);
/** How listing_media names the walkthrough videos' bucket, whatever R2_BUCKET is called. */
const VIDEO_BUCKET = 'r2-walkthroughs';

/**
 * One section of the export: the columns of a table that go out (`keep`, an allow-list) and those
 * that never do (`omit`), for the member's rows. Every column of the table is in one of the two;
 * a test fails when a migration adds a column nobody has classified.
 */
export type Section = {
  name: string;
  table: string;
  keep: string[];
  omit: string[];
  /** Which rows are the member's. */
  where: (userId: string) => RawBuilder<unknown>;
};

const byUser =
  (col: string) =>
  (userId: string): RawBuilder<unknown> =>
    sql`t.${sql.ref(col)} = ${userId}`;
const ownListing = (userId: string): RawBuilder<unknown> =>
  sql`t.listing_id in (select id from public.listings where owner_id = ${userId})`;
const ownMatch = (userId: string): RawBuilder<unknown> =>
  sql`t.match_id in (select id from public.matches where ${userId} in (user_a, user_b))`;

/**
 * Tables that reference a member but are not in the export, each with the reason. A test fails when
 * a migration adds a table that points at a member and is in neither list.
 */
export const NOT_EXPORTED: Record<string, string> = {
  'public.commute_zones': 'derived from the exported anchor by the routing service',
  'public.deck_cache': 'a ranked list of other members, rebuilt every 10 minutes',
  'private.card_impressions': "who saw a new member's card, kept 14 days for ranking only",
  'private.nudge_quota': 'a same-day count of nudges, which never record their sender',
  'private.idempotency_keys': 'request replay records, kept 24 hours',
  'private.data_exports': 'the export requests themselves',
  'private.media_uploads':
    'photos waiting to be processed (seconds); the photos themselves are exported',
  'private.email_verifications': 'link tokens and address hashes; the badge is in the profile',
  'private.identity_records': 'encrypted DigiLocker name and id hash; the verification is exported',
  'private.user_contact': 'the email address, written at the top of the export instead',
  'private.ban_appeal_codes':
    'one-time code and ticket hashes for a ban appeal; the appeal is exported',
  'private.phone_change_grants': 'ten-minute grants holding a number hash only',
  'private.message_tombstones': 'deleted messages kept for moderators only',
  'private.moderation_actions':
    "moderators' decisions and notes; appeals and suspension are exported",
  'private.broker_signals': 'risk signals for moderators',
  'private.broker_risk': 'risk scores for moderators',
  'private.staff_roles': 'staff access, not member data',
  'private.review_accounts': 'Play review test accounts, not member data',
};

export const SECTIONS: Section[] = [
  {
    name: 'profile',
    table: 'public.profiles',
    keep: [
      'id',
      'display_name',
      'date_of_birth',
      'intent',
      'category',
      'bio',
      'languages',
      'locale',
      'verified_gender',
      'is_identity_verified',
      'has_work_badge',
      'has_college_badge',
      'has_selfie_badge',
      'is_paused',
      'hide_age',
      'biodata_completion',
      'college_name',
      'course_end_date',
      'last_active_at',
      'suspended_until',
      'deleted_at',
      'created_at',
      'updated_at',
    ],
    // Moderation state (T6.4): internal.
    omit: ['review_hold_at', 'hold_was_paused'],
    where: byUser('id'),
  },
  {
    name: 'preferences',
    table: 'public.preferences',
    keep: [
      'budget_min_inr',
      'budget_max_inr',
      'move_in_from',
      'move_in_to',
      'lease_months',
      'flatmate_gender_pref',
      'updated_at',
    ],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'preferenceAreas',
    table: 'public.preference_areas',
    keep: ['area_id'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'lifestyle',
    table: 'public.lifestyle',
    keep: [
      'bedtime',
      'wake_time',
      'cleaning',
      'smoking',
      'pets',
      'food',
      'cooks_at_home',
      'drinking',
      'guests',
      'parties',
      'work_mode',
      'updated_at',
    ],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'lifestyleImportance',
    table: 'public.lifestyle_importance',
    keep: ['attribute', 'importance'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'scenarioAnswers',
    table: 'public.scenario_answers',
    keep: ['question_id', 'option_id', 'answered_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'anchors',
    table: 'public.anchors',
    keep: ['kind', 'label', 'travel_mode', 'max_commute_min', 'updated_at'],
    // The exact point (a geography value) stays out; the label names it.
    omit: ['user_id', 'location'],
    where: byUser('user_id'),
  },
  {
    name: 'consents',
    table: 'public.consents',
    keep: ['id', 'purpose', 'version', 'granted_at', 'withdrawn_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'verifications',
    table: 'public.verifications',
    keep: [
      'id',
      'type',
      'status',
      'provider',
      'failure_code',
      'started_at',
      'completed_at',
      'expires_at',
    ],
    omit: ['user_id', 'provider_ref'],
    where: byUser('user_id'),
  },
  {
    name: 'photos',
    table: 'public.profile_photos',
    keep: ['id', 'storage_path', 'position', 'width', 'height', 'moderation_status', 'created_at'],
    omit: ['user_id', 'phash', 'has_face'],
    where: byUser('user_id'),
  },
  {
    name: 'listings',
    table: 'public.listings',
    keep: [
      'id',
      'status',
      'title',
      'description',
      'area_id',
      'bhk',
      'room_type',
      'furnishing',
      'available_from',
      'min_lease_months',
      'total_flatmates',
      'current_flatmates',
      'rent_per_person_inr',
      'deposit_per_person_inr',
      'offers_video_tour',
      'last_confirmed_at',
      'expires_at',
      'published_at',
      'deleted_at',
      'created_at',
      'updated_at',
    ],
    // Encrypted address and exact point; moderators' notes and the broker risk score (internal).
    omit: [
      'owner_id',
      'location_exact',
      'location_public',
      'address_enc',
      'review_notes',
      'risk_score',
      'boost_until',
      'expiry_reminded_for',
    ],
    where: byUser('owner_id'),
  },
  {
    name: 'listingRules',
    table: 'public.listing_rules',
    keep: [
      'listing_id',
      'bachelors_allowed',
      'food_rule',
      'guests_rule',
      'pets_allowed',
      'smoking_allowed',
      'gender_rule',
    ],
    omit: [],
    where: ownListing,
  },
  {
    name: 'listingCosts',
    table: 'public.listing_costs',
    keep: [
      'listing_id',
      'maintenance_inr',
      'electricity_estimate_inr',
      'wifi_inr',
      'help_inr',
      'other_recurring_inr',
      'one_time_costs',
      'brokerage_inr',
      'recurring_costs_per_person_inr',
    ],
    omit: [],
    where: ownListing,
  },
  {
    name: 'swipes',
    table: 'public.swipes',
    keep: ['id', 'target_id', 'listing_id', 'action', 'note', 'created_at'],
    omit: ['swiper_id'],
    where: byUser('swiper_id'),
  },
  {
    name: 'matches',
    table: 'public.matches',
    keep: [
      'id',
      'user_a',
      'user_b',
      'kind',
      'listing_id',
      'score',
      'status',
      'closed_reason',
      'last_message_at',
      'created_at',
      'closed_at',
    ],
    // The Rishta breakdown describes both members; who closed it is the other's business.
    omit: ['breakdown', 'closed_by', 'chat_purged_at'],
    where: (userId) => sql`${userId} in (t.user_a, t.user_b)`,
  },
  {
    name: 'messagesSent',
    table: 'public.messages',
    keep: ['id', 'match_id', 'kind', 'body', 'created_at', 'delivered_at', 'read_at', 'deleted_at'],
    // Shares' metadata can hold the other member's details; flags are moderation's.
    omit: ['sender_id', 'metadata', 'client_id', 'is_flagged'],
    where: byUser('sender_id'),
  },
  {
    name: 'meetups',
    table: 'public.meetups',
    keep: [
      'id',
      'match_id',
      'proposed_by',
      'starts_at',
      'place_name',
      'is_flat_visit',
      'status',
      'responded_at',
      'created_at',
      'completed_at',
    ],
    omit: [
      'place_location',
      'responded_by',
      'checked_in_by',
      'reminded_day_at',
      'reminded_hour_at',
    ],
    where: ownMatch,
  },
  {
    // FR-SAFE-06: that a tour happened in the member's chats, and when. Nothing of the call.
    name: 'videoTours',
    table: 'public.video_tours',
    keep: ['id', 'match_id', 'started_at', 'expires_at', 'ended_at'],
    omit: ['started_by', 'ended_by', 'provider', 'room_ref', 'room_closed_at'],
    where: ownMatch,
  },
  {
    name: 'stays',
    table: 'public.stays',
    keep: [
      'id',
      'listing_id',
      'origin_match_id',
      'status',
      'started_on',
      'ended_on',
      'created_by',
      'created_at',
      'activated_at',
    ],
    omit: [],
    where: (userId) =>
      sql`t.id in (select stay_id from public.stay_members where user_id = ${userId})`,
  },
  {
    name: 'stayMemberships',
    table: 'public.stay_members',
    keep: ['stay_id', 'joined_on', 'left_on', 'leaving_on', 'confirmed_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'habitConfirmationsGiven',
    table: 'public.habit_confirmations',
    keep: ['id', 'round_id', 'to_user', 'tag_id', 'verdict', 'submitted_at'],
    omit: ['from_user', 'is_hidden'],
    where: byUser('from_user'),
  },
  {
    name: 'referencesWritten',
    table: 'public.flatmate_references',
    keep: ['id', 'round_id', 'to_user', 'body', 'moderation_status', 'submitted_at'],
    omit: ['from_user'],
    where: byUser('from_user'),
  },
  {
    // What past flatmates wrote about the member, once revealed (never who wrote it).
    name: 'referencesReceived',
    table: 'public.flatmate_references',
    keep: ['id', 'round_id', 'body', 'submitted_at'],
    omit: ['from_user', 'to_user', 'moderation_status'],
    where: (userId) =>
      sql`t.to_user = ${userId} and t.moderation_status <> 'rejected' and t.round_id in
          (select id from public.review_rounds where revealed_at is not null)`,
  },
  {
    // Photos the member added to a move-in log (FR-MOVE-01): what and when (the photos are the
    // stay's evidence, kept for every member).
    name: 'moveInPhotosAdded',
    table: 'public.move_in_log_items',
    keep: ['id', 'log_id', 'room_label', 'note', 'taken_at', 'created_at'],
    omit: ['added_by', 'storage_key', 'sha256', 'location'],
    where: byUser('added_by'),
  },
  {
    name: 'moveInSignatures',
    table: 'public.move_in_log_signatures',
    keep: ['log_id', 'signed_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'depositShares',
    table: 'public.deposit_shares',
    keep: ['stay_id', 'amount_inr', 'paid_to', 'recorded_at', 'acknowledged_at'],
    omit: ['user_id', 'recorded_by'],
    where: byUser('user_id'),
  },
  {
    // House agreement versions the member wrote (FR-HOME-04), with the terms everyone signed.
    name: 'houseAgreementsWritten',
    table: 'public.house_agreements',
    keep: ['id', 'stay_id', 'version', 'terms', 'created_at'],
    omit: ['created_by'],
    where: byUser('created_by'),
  },
  {
    name: 'houseAgreementSignatures',
    table: 'public.agreement_signatures',
    keep: ['agreement_id', 'signed_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    // Chores the member did or skipped (FR-HOME-01).
    name: 'choreTurns',
    table: 'public.chore_completions',
    keep: ['chore_id', 'due_on', 'completed_at', 'skipped'],
    omit: ['id', 'user_id'],
    where: byUser('user_id'),
  },
  {
    // Bills the member paid for the home (FR-HOME-02).
    name: 'billsPaid',
    table: 'public.bills',
    keep: ['id', 'stay_id', 'title', 'amount_paise', 'due_on', 'created_at'],
    omit: ['paid_by', 'created_by'],
    where: byUser('paid_by'),
  },
  {
    name: 'billShares',
    table: 'public.bill_shares',
    keep: ['bill_id', 'amount_paise', 'status', 'settled_at'],
    omit: ['id', 'user_id', 'settled_by'],
    where: byUser('user_id'),
  },
  {
    // That a UPI ID is saved, and when (the ID itself stays encrypted, as phone numbers do).
    name: 'paymentHandle',
    table: 'public.payment_handles',
    keep: ['updated_at'],
    omit: ['user_id', 'upi_vpa_enc'],
    where: byUser('user_id'),
  },
  {
    // Chores the member added to the home's rota (FR-HOME-01); the rota names other members.
    name: 'choresCreated',
    table: 'public.chores',
    keep: ['id', 'stay_id', 'title', 'recurrence', 'next_due_on', 'is_active', 'created_at'],
    omit: ['created_by', 'rotation', 'current_index'],
    where: byUser('created_by'),
  },
  {
    // Move-in logs the member started (v1.1, FR-STAY); the hash is a seal, not member data.
    name: 'moveInLogsStarted',
    table: 'public.move_in_logs',
    keep: ['id', 'stay_id', 'locked_at', 'created_at'],
    omit: ['created_by', 'content_hash'],
    where: byUser('created_by'),
  },
  {
    // Review rounds the member was part of, and when they submitted.
    name: 'reviewRounds',
    table: 'public.review_round_members',
    keep: ['round_id', 'submitted_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    // Replacements the member asked for when moving out; the chosen candidate is someone else.
    name: 'replacementRequests',
    table: 'public.replacement_requests',
    keep: ['id', 'stay_id', 'listing_id', 'move_out_on', 'status', 'created_at', 'decided_at'],
    omit: ['leaving_user', 'accepted_candidate'],
    where: byUser('leaving_user'),
  },
  {
    // The member's votes on replacement candidates (not who the candidates were).
    name: 'replacementVotes',
    table: 'public.replacement_approvals',
    keep: ['request_id', 'verdict', 'decided_at'],
    omit: ['candidate_id', 'approver_id'],
    where: byUser('approver_id'),
  },
  {
    // The member's own answers to homes that chose them (FR-REPL-02).
    name: 'replacementAnswers',
    table: 'public.replacement_answers',
    keep: ['request_id', 'accepted', 'decided_at'],
    omit: ['candidate_id'],
    where: byUser('candidate_id'),
  },
  {
    // That the member agreed to remove a housemate, and when (not whom).
    name: 'removalVotes',
    table: 'public.stay_removal_votes',
    keep: ['stay_id', 'created_at'],
    omit: ['target_id', 'voter_id'],
    where: byUser('voter_id'),
  },
  {
    // "Still interested?" after a Pehli Mulaqat (FR-MEET).
    name: 'matchDecisions',
    table: 'public.match_decisions',
    keep: ['match_id', 'still_interested', 'decided_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    // That the member shared their number in a match, and when (FR-CHAT; the number is in profile).
    name: 'numberShares',
    table: 'public.contact_shares',
    keep: ['match_id', 'shared_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    // Room addresses the member shared (the address is with their listing, encrypted).
    name: 'addressShares',
    table: 'public.address_shares',
    keep: ['match_id', 'listing_id', 'shared_at'],
    omit: ['shared_by'],
    where: byUser('shared_by'),
  },
  {
    // Rooms the member showed in a person match (T5.4 follow-up).
    name: 'roomsShown',
    table: 'public.match_rooms',
    keep: ['match_id', 'listing_id', 'shared_at'],
    omit: ['shared_by'],
    where: byUser('shared_by'),
  },
  {
    name: 'addressRequests',
    table: 'public.address_requests',
    keep: ['match_id', 'listing_id', 'requested_at'],
    omit: ['requested_by'],
    where: byUser('requested_by'),
  },
  {
    // The member's own house-rules quiz answers (FR-CHAT-09), never the other member's.
    name: 'houseRulesAnswers',
    table: 'private.house_rules_answers',
    keep: ['match_id', 'answers', 'updated_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    // What the member wrote in their home's group chat (FR-CHAT-10).
    name: 'homeChatSent',
    table: 'public.stay_messages',
    keep: ['id', 'stay_id', 'body', 'created_at', 'deleted_at'],
    omit: ['sender_id', 'client_id'],
    where: byUser('sender_id'),
  },
  {
    // What the member bought (FR-PAY-03); provider references and refund notes stay internal.
    name: 'purchases',
    table: 'public.purchases',
    keep: [
      'id',
      'product',
      'listing_id',
      'amount_paise',
      'currency',
      'status',
      'valid_from',
      'valid_until',
      'paid_at',
      'refunded_at',
      'created_at',
    ],
    omit: [
      'user_id',
      'provider',
      'provider_order_id',
      'provider_payment_id',
      'idempotency_key',
      'refund_reason',
      'refunded_by',
      'updated_at',
    ],
    where: byUser('user_id'),
  },
  {
    name: 'reportsMade',
    table: 'public.reports',
    keep: ['id', 'target_type', 'target_id', 'match_id', 'reason', 'details', 'created_at'],
    // The queue's state and outcome are moderation's.
    omit: [
      'reporter_id',
      'target_user_id',
      'priority',
      'status',
      'action',
      'resolver_id',
      'resolution_note',
      'resolved_at',
    ],
    where: byUser('reporter_id'),
  },
  {
    name: 'appeals',
    table: 'public.appeals',
    keep: ['id', 'action_id', 'message', 'status', 'resolution_note', 'created_at', 'resolved_at'],
    omit: ['user_id', 'resolver_id'],
    where: byUser('user_id'),
  },
  {
    name: 'blocks',
    table: 'public.blocks',
    keep: ['blocked_id', 'created_at'],
    omit: ['blocker_id'],
    where: byUser('blocker_id'),
  },
  {
    name: 'trustedContacts',
    table: 'public.trusted_contacts',
    keep: ['id', 'name', 'email_hint', 'phone_last4', 'created_at'],
    omit: ['user_id', 'email_enc', 'phone_enc'],
    where: byUser('user_id'),
  },
  {
    name: 'safetySessions',
    table: 'public.safety_sessions',
    keep: ['id', 'type', 'meetup_id', 'started_at', 'expires_at', 'ended_at'],
    omit: ['user_id', 'share_token_hash'],
    where: byUser('user_id'),
  },
  {
    name: 'notifications',
    table: 'public.notifications',
    keep: ['id', 'type', 'title_key', 'params', 'deep_link', 'read_at', 'created_at'],
    omit: ['user_id', 'push_state', 'push_attempts', 'push_claimed_at', 'pushed_at'],
    where: byUser('user_id'),
  },
  {
    name: 'notificationSettings',
    table: 'public.notification_settings',
    keep: ['muted_categories', 'quiet_hours', 'quiet_start', 'quiet_end', 'updated_at'],
    omit: ['user_id'],
    where: byUser('user_id'),
  },
  {
    name: 'devices',
    table: 'public.devices',
    keep: ['id', 'platform', 'app_version', 'last_seen_at', 'created_at'],
    omit: ['user_id', 'device_hash', 'push_token', 'integrity_verdict'],
    where: byUser('user_id'),
  },
];

/** The member's data, section by section (no other member's personal data). */
export async function exportData(db: Database, userId: string): Promise<Record<string, unknown>> {
  const account = await sql<{ email: string | null; phone: string | null; created_at: Date }>`
    select email, phone, created_at from auth.users where id = ${userId}`.execute(db);
  const out: Record<string, unknown> = {
    account: account.rows[0]
      ? {
          email: account.rows[0].email,
          ...(account.rows[0].phone ? { phone: `+${account.rows[0].phone}` } : {}),
          createdAt: account.rows[0].created_at,
        }
      : null,
  };
  for (const s of SECTIONS) {
    const pairs = sql.join(s.keep.map((c) => sql`${sql.lit(c)}::text, t.${sql.ref(c)}`));
    const { rows } = await sql<{ data: unknown[] }>`
      select coalesce(jsonb_agg(jsonb_build_object(${pairs})), '[]'::jsonb) as data
        from ${sql.table(s.table)} t
       where ${s.where(userId)}`.execute(db);
    out[s.name] = rows[0]?.data ?? [];
  }
  return out;
}

/** The member's photos: profile photos and their listings' photos (videos stay out: too big). */
async function photoKeys(db: Database, userId: string) {
  const { rows } = await sql<{ bucket: string; key: string }>`
    select 'profile-photos' as bucket, storage_path as key from public.profile_photos where user_id = ${userId}
    union all
    select m.storage_bucket, m.storage_key from public.listing_media m
      join public.listings l on l.id = m.listing_id
     where l.owner_id = ${userId} and m.storage_bucket = 'listing-photos'`.execute(db);
  return rows;
}

export function exportJob(store: ObjectStore, now: () => number = Date.now) {
  return defineJob({
    payload: z.object({ exportId: z.uuid() }),
    async run({ exportId }, { db, log, job }) {
      const row = await sql<{ user_id: string; status: string; deleted: boolean }>`
        select e.user_id, e.status, p.deleted_at is not null as deleted
          from private.data_exports e join public.profiles p on p.id = e.user_id
         where e.id = ${exportId}`.execute(db);
      const r = row.rows[0];
      if (!r || r.status !== 'pending') return;
      const userId = r.user_id;
      const folder = `${userId}/${exportId}`;
      const files: { path: string; kind: 'data' | 'photo' }[] = [];
      const fail = async () => {
        if (files.length)
          await store.remove(
            EXPORT_BUCKET,
            files.map((f) => f.path),
          );
        await sql`update private.data_exports set status = 'failed'
                   where id = ${exportId} and status = 'pending'`.execute(db);
      };
      // Deleted since asking: nothing is built (the purge would miss files made after it).
      if (r.deleted) {
        await fail();
        return;
      }
      try {
        await build();
      } catch (err) {
        // Out of attempts: the request fails, so the member can ask again.
        if (job.attempts >= job.maxAttempts) {
          await fail();
          log.warn('data export failed', { exportId });
          return;
        }
        throw err;
      }
      log.info('data export ready', { exportId, files: files.length });

      async function build() {
        const data = await exportData(db, userId);
        const json = Buffer.from(
          JSON.stringify(
            { exportedAt: new Date(now()).toISOString(), format: 'flatrimony-export-v1', ...data },
            null,
            2,
          ),
          'utf8',
        );
        await store.upload(EXPORT_BUCKET, `${folder}/data.json`, json, 'application/json');
        files.push({ path: `${folder}/data.json`, kind: 'data' });

        let n = 0;
        for (const p of await photoKeys(db, userId)) {
          const bytes = await store.download(p.bucket, p.key);
          if (!bytes) continue;
          n += 1;
          const ext = p.key.endsWith('.jpg') || p.key.endsWith('.jpeg') ? 'jpg' : 'webp';
          const path = `${folder}/photo-${n}.${ext}`;
          await store.upload(
            EXPORT_BUCKET,
            path,
            bytes,
            ext === 'jpg' ? 'image/jpeg' : 'image/webp',
          );
          files.push({ path, kind: 'photo' });
        }

        await db.transaction().execute(async (tx) => {
          const done = await sql`
          update private.data_exports
             set status = 'ready', files = ${JSON.stringify(files)}::jsonb, ready_at = now(),
                 expires_at = now() + make_interval(days => ${EXPORT_LIMITS.keepDays}::int)
           where id = ${exportId} and status = 'pending'`.execute(tx);
          if (Number(done.numAffectedRows ?? 0) === 0) return;
          await tx
            .insertInto('notifications')
            .values({
              user_id: userId,
              type: 'account.export_ready',
              title_key: 'notifications.account.exportReady',
              params: JSON.stringify({ exportId }),
              deep_link: 'flatrimony://privacy',
            })
            .execute();
        });
      }
    },
  });
}

export function purgeJob(store: ObjectStore, videos?: VideoRemover) {
  return defineJob({
    payload: z.object({ userId: z.uuid() }),
    async run({ userId }, { db, log }) {
      const p = await db
        .selectFrom('profiles')
        .select('deleted_at')
        .where('id', '=', userId)
        .executeTakeFirst();
      // Restored by support (or already gone): nothing to do.
      if (!p?.deleted_at) return;

      // Storage first: a failure here retries the whole job, with the account still in place.
      const { rows: listings } = await sql<{ id: string }>`
        select id from public.listings where owner_id = ${userId}`.execute(db);
      const { rows: media } = await sql<{ bucket: string; key: string }>`
        select m.storage_bucket as bucket, m.storage_key as key from public.listing_media m
          join public.listings l on l.id = m.listing_id where l.owner_id = ${userId}`.execute(db);
      let objects = 0;
      const gone = async (bucket: string, keys: string[]) => {
        if (keys.length === 0) return;
        await store.remove(bucket, keys);
        objects += keys.length;
      };
      await gone('profile-photos', await store.list('profile-photos', userId));
      for (const l of listings)
        await gone('listing-photos', await store.list('listing-photos', l.id));
      // The chats go with the account (matches cascade), so their photos do too: once the rows are
      // gone nothing else would know they exist.
      const { rows: chats } = await sql<{ id: string }>`
        select id from public.matches where ${userId} in (user_a, user_b)`.execute(db);
      for (const c of chats)
        await gone(CHAT_IMAGE_BUCKET, await store.list(CHAT_IMAGE_BUCKET, c.id));
      const byBucket = new Map<string, string[]>();
      for (const m of media) byBucket.set(m.bucket, [...(byBucket.get(m.bucket) ?? []), m.key]);
      // Walkthrough videos live in Cloudflare R2 (T3.6), not in this store. A worker without R2
      // settings counts them on the audit line for removal there, and never sends them to this
      // store (a missing bucket would fail the purge on every attempt).
      let videosLeft = 0;
      for (const [bucket, keys] of byBucket) {
        if (bucket === 'listing-photos') continue;
        if (STORE_BUCKETS.has(bucket)) await gone(bucket, keys);
        else if (videos && bucket === VIDEO_BUCKET) {
          await videos.remove(keys);
          objects += keys.length;
        } else videosLeft += keys.length;
      }
      await gone(EXPORT_BUCKET, await store.list(EXPORT_BUCKET, userId));

      const purged = await db.transaction().execute(async (tx) => {
        // Restored by support while the files went: keep the account.
        const still = await sql<{ id: string }>`select id from public.profiles
          where id = ${userId} and deleted_at is not null for update`.execute(tx);
        if (!still.rows[0]) return false;
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: null,
            actor_role: 'system',
            action: 'account.purged',
            target_type: 'user',
            target_id: userId,
            ...(videosLeft ? { metadata: JSON.stringify({ videosLeft }) } : {}),
          })
          .execute();
        // The auth user goes; the profile and everything of theirs cascade.
        await sql`delete from auth.users where id = ${userId}`.execute(tx);
        return true;
      });
      if (!purged) return;
      if (videosLeft) log.warn('account purged; videos left in r2', { videosLeft });
      log.info('account purged', { objects });
    },
  });
}

export function exportExpiry(store: ObjectStore, batch = 200): Task {
  return {
    name: 'exports.expire',
    async run({ db }) {
      // Stuck: pending for over a day (its job lost, timed out or never run) → failed, so the
      // member can ask again. Any files it made go with the folder at the purge or a new export.
      const stuck = await sql`update private.data_exports set status = 'failed'
        where status = 'pending' and created_at < now() - interval '1 day'`.execute(db);
      const { rows } = await sql<{ id: string; files: { path: string }[] }>`
        select id, files from private.data_exports
         where status = 'ready' and expires_at <= now()
         order by expires_at limit ${batch}`.execute(db);
      for (const r of rows) {
        await store.remove(
          EXPORT_BUCKET,
          r.files.map((f) => f.path),
        );
        await sql`update private.data_exports set status = 'expired', files = '[]'::jsonb
                   where id = ${r.id} and status = 'ready'`.execute(db);
      }
      return { expired: rows.length, failed: Number(stuck.numAffectedRows ?? 0) };
    },
  };
}

/** Passed swipes older than 90 days (docs/04 §12): the card can come back after 30 anyway. */
export function swipeRetention(): Task {
  return {
    name: 'swipes.purge',
    async run({ db }) {
      const r = await sql`delete from public.swipes
                           where action = 'pass' and created_at < now() - interval '90 days'`.execute(
        db,
      );
      return { swipes: Number(r.numAffectedRows ?? 0) };
    },
  };
}

/** Deck caches older than 24 hours (docs/04 §12): rebuilt on the next deck request. */
export function deckCacheRetention(): Task {
  return {
    name: 'deck_cache.purge',
    async run({ db }: { db: Database }) {
      const r = await sql`delete from public.deck_cache
                           where computed_at < now() - interval '24 hours'`.execute(db);
      return { decks: Number(r.numAffectedRows ?? 0) };
    },
  };
}

/**
 * Card impressions older than 14 days (migration 0051; docs/04 §12): the new-member boost they
 * count lasts 14 days, so by then the card's owner is no longer new.
 */
export function cardImpressionRetention(): Task {
  return {
    name: 'card_impressions.purge',
    async run({ db }: { db: Database }) {
      const r = await sql`delete from private.card_impressions
                           where seen_at < now() - interval '14 days'`.execute(db);
      return { impressions: Number(r.numAffectedRows ?? 0) };
    },
  };
}

/**
 * The home chat (FR-CHAT-10; docs/04 §12): a stay's group chat is deleted 12 months after the stay
 * ended, as a 1:1 chat is after its match closes.
 */
export function homeChatRetention(): Task {
  return {
    name: 'home_chat.purge',
    async run({ db }: { db: Database }) {
      const r = await sql`delete from public.stay_messages m using public.stays st
                           where st.id = m.stay_id and st.status = 'ended'
                             and st.ended_on < current_date - make_interval(days => ${CHAT_RETENTION_DAYS.otherwise}::int)`.execute(
        db,
      );
      return { messages: Number(r.numAffectedRows ?? 0) };
    },
  };
}

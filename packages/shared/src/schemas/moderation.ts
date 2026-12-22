/**
 * Reports, blocks and unmatching (docs/05 §8.13, §8.8; FR-CHAT-06, 07; FR-ADM-05).
 */
import { z } from 'zod';
import { ReportReason } from '../enums.js';
import { IsoDateTime, Uuid } from '../primitives.js';

/** Reasons that put a report first in the moderation queue (FR-ADM-05: within 2 hours). */
export const SAFETY_REASONS = ['harassment', 'threat_safety'] as const;

/** The queue priority of a report: 1 safety, 2 money and fraud, 3 the rest. */
export function reportPriority(reason: z.infer<typeof ReportReason>): 1 | 2 | 3 {
  if ((SAFETY_REASONS as readonly string[]).includes(reason)) return 1;
  if (reason === 'scam_payment' || reason === 'broker' || reason === 'sexual_content') return 2;
  return 3;
}

/** `POST /reports` (`Idempotency-Key` required). A member, a listing or a message. */
export const CreateReportRequest = z
  .object({
    targetType: z.enum(['user', 'listing', 'message']),
    targetId: Uuid,
    reason: ReportReason,
    details: z
      .string()
      .trim()
      .max(1000)
      .optional()
      .transform((s) => (s ? s : undefined)),
    /** The chat it was reported from, if any: moderators see its messages. */
    matchId: Uuid.optional(),
  })
  .strict();
export type CreateReportRequest = z.infer<typeof CreateReportRequest>;
/** What a client sends (details may be left out). */
export type CreateReportInput = z.input<typeof CreateReportRequest>;

export const ReportCreated = z.object({ reportId: Uuid }).strict();

/** A member's own report, as they see it (never what was done to the other member, docs/05). */
export const MyReport = z
  .object({
    id: Uuid,
    targetType: z.enum(['user', 'listing', 'message', 'reference']),
    reason: ReportReason,
    status: z.enum(['open', 'in_review', 'closed']),
    /** Once closed: "We took action", or not. */
    outcome: z.enum(['action_taken', 'no_action']).nullable(),
    createdAt: IsoDateTime,
  })
  .strict();
export type MyReport = z.infer<typeof MyReport>;

export const MyReportList = z.object({ data: z.array(MyReport) }).strict();
export type MyReportList = z.infer<typeof MyReportList>;

/** Where a report stands, as one word: the screens' `moderation.reports.status` keys. */
export function reportProgress(r: Pick<MyReport, 'status' | 'outcome'>) {
  return r.status === 'closed' ? (r.outcome ?? 'closed') : r.status;
}

/** `POST /blocks`. */
export const BlockRequest = z.object({ userId: Uuid }).strict();

export const BlockedMember = z
  .object({ userId: Uuid, displayName: z.string(), blockedAt: IsoDateTime })
  .strict();
export type BlockedMember = z.infer<typeof BlockedMember>;

export const BlockList = z.object({ data: z.array(BlockedMember) }).strict();
export type BlockList = z.infer<typeof BlockList>;

/** How long a closed chat's history is kept for moderation (FR-CHAT-07; docs/04 §12). */
export const CHAT_RETENTION_DAYS = { unmatched: 90, otherwise: 365 } as const;

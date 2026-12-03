/**
 * Data export and account deletion (docs/05 §8.15; FR-PRIV-01, 02).
 */
import { z } from 'zod';
import { IsoDateTime, Uuid } from '../primitives.js';

/** How long an export's files are kept once ready, and how long a download link works. */
export const EXPORT_LIMITS = { keepDays: 7, linkHours: 24, perWeek: 3 } as const;
/** Deleting the account needs a phone OTP this recent (`auth.recent_login_required`). */
export const DELETION_RECENT_LOGIN_MINUTES = 5;
/** A deleted account is purged this many days after the request (FR-PRIV-02: within 30). */
export const DELETION_PURGE_DAYS = 30;

export const DataExportFile = z
  .object({ name: z.string(), kind: z.enum(['data', 'photo']), url: z.string() })
  .strict();

export const DataExport = z
  .object({
    id: Uuid,
    status: z.enum(['pending', 'ready', 'failed', 'expired']),
    createdAt: IsoDateTime,
    readyAt: IsoDateTime.nullable(),
    expiresAt: IsoDateTime.nullable(),
    /** Signed download links (24 hours), while ready. */
    files: z.array(DataExportFile),
  })
  .strict();
export type DataExport = z.infer<typeof DataExport>;

export const DataExportList = z.object({ data: z.array(DataExport) }).strict();
export type DataExportList = z.infer<typeof DataExportList>;

export const DataExportRequested = z.object({ requestId: Uuid }).strict();

export const DeletionAccepted = z
  .object({ status: z.literal('scheduled'), purgeAfter: IsoDateTime })
  .strict();
export type DeletionAccepted = z.infer<typeof DeletionAccepted>;

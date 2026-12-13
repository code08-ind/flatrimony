/**
 * Living together (v1.2; docs/05 §8.20; FR-HOME-01..04): the shared home of an active stay.
 */
import { z } from 'zod';
import { ENUMS } from '../enums.js';
import { IsoDate, IsoDateTime, Uuid } from '../primitives.js';
import { HOUSE_RULES } from './chat.js';

/** Bounds of the house agreement (FR-HOME-04). */
export const AGREEMENT_LIMITS = { maxNoticeDays: 90, notesMaxChars: 500 } as const;

/**
 * The terms the members write. Quiet hours, guests, cleaning, bills and groceries use the same
 * choices as the house-rules quiz (FR-CHAT-09), so a match's answers carry over.
 */
export const AgreementTerms = z
  .object({
    quiet: z.enum(HOUSE_RULES.quiet),
    guests: z.enum(HOUSE_RULES.guests),
    cleaning: z.enum(HOUSE_RULES.cleaning),
    bills: z.enum(HOUSE_RULES.bills),
    groceries: z.enum(HOUSE_RULES.groceries),
    /** How many days' notice before moving out. */
    noticeDays: z.number().int().min(0).max(AGREEMENT_LIMITS.maxNoticeDays),
    /** Anything else agreed, in the members' words (contact details are hidden). */
    notes: z.string().trim().max(AGREEMENT_LIMITS.notesMaxChars).default(''),
  })
  .strict();
export type AgreementTerms = z.infer<typeof AgreementTerms>;
export type AgreementTermsInput = z.input<typeof AgreementTerms>;

const Person = z.object({ userId: Uuid, displayName: z.string() }).strict();

/** One version of a stay's house agreement, as a member of the stay sees it. */
export const HouseAgreement = z
  .object({
    id: Uuid,
    version: z.number().int().min(1),
    terms: AgreementTerms,
    /** The deposit shares recorded when this version was written (FR-MOVE-03), in rupees. */
    deposits: z.array(Person.extend({ amountInr: z.number().int() }).strict()),
    /** Who wrote this version (null once that account is gone). */
    createdBy: Uuid.nullable(),
    createdAt: IsoDateTime,
    signatures: z.array(Person.extend({ signedAt: IsoDateTime }).strict()),
    /** Members living there now who have not signed it (empty for an older version). */
    waitingFor: z.array(Person),
    /** The newest version: the only one that can be signed. */
    latest: z.boolean(),
    /** Everyone living there now has signed it. */
    allSigned: z.boolean(),
  })
  .strict();
export type HouseAgreement = z.infer<typeof HouseAgreement>;

/** `GET /stays/{stayId}/agreements`: every version, newest first. */
export const HouseAgreements = z.object({ data: z.array(HouseAgreement) }).strict();
export type HouseAgreements = z.infer<typeof HouseAgreements>;

/** `POST /stays/{stayId}/agreements`: a new version (the writer signs it at once). */
export const CreateAgreementRequest = z.object({ terms: AgreementTerms }).strict();
export type CreateAgreementInput = z.input<typeof CreateAgreementRequest>;

/** Chore rota (FR-HOME-01). */
export const CHORE_LIMITS = {
  titleMaxChars: 60,
  maxRotation: 12,
  /** Active chores per stay. */
  maxChores: 30,
  /** How far ahead the first due day may be, in days. */
  maxAheadDays: 60,
} as const;
export const ChoreRecurrence = z.enum(ENUMS.chore_recurrence);
export type ChoreRecurrence = z.infer<typeof ChoreRecurrence>;

export const Chore = z
  .object({
    id: Uuid,
    title: z.string(),
    recurrence: ChoreRecurrence,
    /** The day the current turn is due (India time). */
    nextDueOn: IsoDate,
    /** Whose turn it is. */
    assignee: Person,
    /** Everyone in the rotation, in turn order starting with the assignee. */
    rotation: z.array(Person),
    /** The last time someone did or skipped it. */
    last: Person.extend({ dueOn: IsoDate, skipped: z.boolean(), at: IsoDateTime })
      .strict()
      .nullable(),
  })
  .strict();
export type Chore = z.infer<typeof Chore>;

/** `GET /stays/{stayId}/chores`: the active chores, soonest due first. */
export const Chores = z.object({ data: z.array(Chore) }).strict();
export type Chores = z.infer<typeof Chores>;

const ChoreFields = {
  title: z.string().trim().min(1).max(CHORE_LIMITS.titleMaxChars),
  recurrence: ChoreRecurrence,
  /** Members living there, in turn order (the first is up first). */
  rotation: z
    .array(Uuid)
    .min(1)
    .max(CHORE_LIMITS.maxRotation)
    .refine((ids) => new Set(ids).size === ids.length, 'Each member once'),
  nextDueOn: IsoDate,
};

/** `POST /stays/{stayId}/chores`. */
export const CreateChoreRequest = z.object(ChoreFields).strict();
export type CreateChoreInput = z.input<typeof CreateChoreRequest>;

/** `PATCH /chores/{choreId}`: any of the fields; a new rotation starts with its first member. */
export const UpdateChoreRequest = z
  .object(ChoreFields)
  .partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Change at least one field');
export type UpdateChoreInput = z.input<typeof UpdateChoreRequest>;

/** `POST /chores/{choreId}/complete` and `/skip`: the due day the caller saw (a stale one is 409). */
export const ChoreTurnRequest = z.object({ dueOn: IsoDate }).strict();

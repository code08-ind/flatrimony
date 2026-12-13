/**
 * Living together (v1.2; docs/05 §8.20; FR-HOME-01..04): the shared home of an active stay.
 */
import { z } from 'zod';
import { IsoDateTime, Uuid } from '../primitives.js';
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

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

/** Bills (FR-HOME-02). Amounts are whole paise. */
export const BILL_LIMITS = {
  titleMaxChars: 60,
  /** ₹10,00,000. */
  maxAmountPaise: 100_000_000,
  /** Bills listed (newest first). */
  listLimit: 100,
} as const;

/** A UPI ID (VPA): name@bank. */
export const UpiVpa = z
  .string()
  .trim()
  .max(100)
  .regex(/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z][a-zA-Z0-9.-]{1,32}$/, 'A UPI ID looks like name@bank');

export const BillShare = z
  .object({
    id: Uuid,
    userId: Uuid,
    displayName: z.string(),
    amountPaise: z.number().int(),
    status: z.enum(ENUMS.bill_share_status),
    settledAt: IsoDateTime.nullable(),
  })
  .strict();
export type BillShare = z.infer<typeof BillShare>;

export const Bill = z
  .object({
    id: Uuid,
    title: z.string(),
    amountPaise: z.number().int(),
    /** Who paid it (null once that account is gone). */
    paidBy: Person.nullable(),
    dueOn: IsoDate.nullable(),
    createdAt: IsoDateTime,
    /** The payer has saved a UPI ID, so a share can be paid with a UPI link. */
    payerHasUpi: z.boolean(),
    shares: z.array(BillShare),
    settled: z.boolean(),
  })
  .strict();
export type Bill = z.infer<typeof Bill>;

/** `GET /stays/{stayId}/bills`: newest first, with what the caller owes and is owed (pending). */
export const Bills = z
  .object({
    data: z.array(Bill),
    youOwePaise: z.number().int(),
    owedToYouPaise: z.number().int(),
  })
  .strict();
export type Bills = z.infer<typeof Bills>;

const Paise = z.number().int().min(1).max(BILL_LIMITS.maxAmountPaise);

/** `POST /stays/{stayId}/bills`: split equally among everyone living there, or as given. */
export const CreateBillRequest = z
  .object({
    title: z.string().trim().min(1).max(BILL_LIMITS.titleMaxChars),
    amountPaise: Paise,
    paidBy: Uuid,
    dueOn: IsoDate.nullable().default(null),
    split: z.union([
      z.literal('equal'),
      z
        .array(
          z
            .object({
              userId: Uuid,
              amountPaise: z.number().int().min(0).max(BILL_LIMITS.maxAmountPaise),
            })
            .strict(),
        )
        .min(1)
        .max(12)
        .refine((s) => new Set(s.map((x) => x.userId)).size === s.length, 'Each member once'),
    ]),
  })
  .strict()
  .refine(
    (b) => b.split === 'equal' || b.split.reduce((n, s) => n + s.amountPaise, 0) === b.amountPaise,
    { message: 'The shares add up to the amount', path: ['split'] },
  );
export type CreateBillInput = z.input<typeof CreateBillRequest>;

/** `GET /bill-shares/{shareId}/upi-link`. */
export const UpiLink = z.object({ upiUri: z.string() }).strict();

/** `GET|PUT /me/payment-handle`: the caller's own UPI ID (null when none is saved). */
export const PaymentHandle = z.object({ upiVpa: UpiVpa.nullable() }).strict();
export const PutPaymentHandleRequest = z.object({ upiVpa: UpiVpa }).strict();

/** The share of `amount` each of `n` members pays: equal, the first ones taking the odd paise. */
export function equalShares(amountPaise: number, n: number): number[] {
  const base = Math.floor(amountPaise / n);
  return Array.from({ length: n }, (_, i) => base + (i < amountPaise - base * n ? 1 : 0));
}

/** Anonymous nudges (FR-HOME-03): templates only, 3 a day per member. */
export const NUDGE_TEMPLATES = [
  'dishes_pending',
  'trash_out',
  'bill_due',
  'quiet_hours',
  'cleaning_turn',
] as const;
export const NudgeTemplate = z.enum(NUDGE_TEMPLATES);
export type NudgeTemplate = z.infer<typeof NudgeTemplate>;
export const NUDGE_LIMITS = { perDay: 3, listed: 20 } as const;

/** `GET /stays/{stayId}/nudges`: the latest nudges to the home (never who sent them). */
export const Nudges = z
  .object({
    data: z.array(z.object({ template: NudgeTemplate, createdAt: IsoDateTime }).strict()),
    /** How many more the caller may send today (India time). */
    leftToday: z.number().int().min(0),
  })
  .strict();
export type Nudges = z.infer<typeof Nudges>;

/** `POST /stays/{stayId}/nudges`. */
export const SendNudgeRequest = z.object({ template: NudgeTemplate }).strict();

/**
 * The home chat (FR-CHAT-10): a group chat for everyone living in a stay. Each member sees the
 * messages sent since they joined; senders are named (they are flatmates).
 */
export const HomeMessage = z
  .object({
    id: Uuid,
    /** Null once the sender's account is deleted. */
    senderId: Uuid.nullable(),
    senderName: z.string().nullable(),
    body: z.string(),
    createdAt: IsoDateTime,
    /** To the sender only: the app's id for the message, to settle its pending copy. */
    clientId: Uuid.nullable(),
  })
  .strict();
export type HomeMessage = z.infer<typeof HomeMessage>;

export const HomeChatPage = z
  .object({
    data: z.array(HomeMessage),
    page: z.object({ nextCursor: z.string().nullable(), hasMore: z.boolean() }).strict(),
  })
  .strict();
export type HomeChatPage = z.infer<typeof HomeChatPage>;

export const SendHomeMessageRequest = z
  .object({ clientId: Uuid, body: z.string().trim().min(1).max(2000) })
  .strict();
export type SendHomeMessageRequest = z.infer<typeof SendHomeMessageRequest>;

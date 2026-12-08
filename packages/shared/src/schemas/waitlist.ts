/**
 * The Phase 0 waitlist (T0.4; docs/05 §8.23; spec §11 "Validate"): who wants Flatrimony, and
 * where, before the app opens. Anyone may join, without an account.
 */
import { z } from 'zod';
import { normaliseEmail } from '../email.js';

/** "I'm a…" on the landing page (docs/08 W01). */
export const WAITLIST_PERSONAS = ['professional', 'student', 'women_only', 'relocating'] as const;
export type WaitlistPersona = (typeof WAITLIST_PERSONAS)[number];

/**
 * Monthly rent bands (per person) offered on the form. Form choices only, to learn what people
 * look for; the founder may change them (docs/07 T0.4).
 */
export const WAITLIST_BUDGETS = [
  'under_10k',
  '10k_15k',
  '15k_20k',
  '20k_25k',
  '25k_35k',
  'over_35k',
] as const;
export type WaitlistBudget = (typeof WAITLIST_BUDGETS)[number];

/**
 * The notice shown next to the form ("we only use this to tell you when we launch in your area").
 * Stored with each entry, so what each person agreed to is known when the wording changes. The
 * wording waits on the lawyer (T0.15), as does publishing the page.
 */
export const WAITLIST_NOTICE_VERSION = 'waitlist-2026-12-draft';

export type WaitlistContact = { kind: 'phone'; value: string } | { kind: 'email'; value: string };

/**
 * A WhatsApp-able Indian mobile (10 digits from 6–9, with or without +91, spaces or dashes) as
 * +91XXXXXXXXXX, or an email address as typed (domain in lower case); null otherwise.
 */
export function parseWaitlistContact(raw: string): WaitlistContact | null {
  const text = raw.trim();
  if (!text.includes('@')) {
    const digits = text.replace(/[\s\-()]/g, '').replace(/^\+/, '');
    const national = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
    return /^[6-9]\d{9}$/.test(national) ? { kind: 'phone', value: `+91${national}` } : null;
  }
  const email = normaliseEmail(text);
  return email ? { kind: 'email', value: email.address } : null;
}

export const JoinWaitlistRequest = z
  .object({
    /** A mobile number or an email address (parseWaitlistContact). */
    contact: z
      .string()
      .max(254)
      .refine((v) => parseWaitlistContact(v) !== null, 'Enter a mobile number or an email address'),
    persona: z.enum(WAITLIST_PERSONAS),
    /** A slug from GET /v1/reference areas, or null for "somewhere else". */
    areaSlug: z
      .string()
      .max(64)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .nullable(),
    budget: z.enum(WAITLIST_BUDGETS).nullable(),
    locale: z.enum(['en', 'hi']),
    /** A field people cannot see: bots fill it in, and their entries are dropped. */
    website: z.string().max(200).optional(),
  })
  .strict();
export type JoinWaitlistRequest = z.infer<typeof JoinWaitlistRequest>;

/** The same answer whether the contact was new, already there, or dropped (no oracle). */
export const JoinWaitlistResponse = z.object({ status: z.literal('joined') }).strict();
export type JoinWaitlistResponse = z.infer<typeof JoinWaitlistResponse>;

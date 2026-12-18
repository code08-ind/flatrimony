/**
 * Stay helpers shared by the Android app and the website (v1.1, v1.2): plain YYYY-MM-DD days in
 * India time (FR-PASS-02) and rupee amounts typed by a member (FR-HOME-02). Pure, so unit tested.
 */
import { STAY_LIMITS } from '@flatrimony/shared';
import { addDays } from './onboarding/logic.js';

const IST_OFFSET_MS = 5.5 * 3_600_000;

/** Today in India time as YYYY-MM-DD. */
export const istToday = (nowMs: number = Date.now()): string =>
  new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10);

/** The days a stay may start on, or a member leave on (on or after `notBefore`). */
export function dayWindow(today: string, notBefore?: string): { min: string; max: string } {
  const earliest = addDays(today, -STAY_LIMITS.maxPastDays);
  return {
    min: notBefore && notBefore > earliest ? notBefore : earliest,
    max: addDays(today, STAY_LIMITS.maxAheadDays),
  };
}

/** One step of the day picker, kept inside the window. */
export function stepDay(day: string, n: number, w: { min: string; max: string }): string {
  const next = addDays(day, n);
  return next < w.min ? w.min : next > w.max ? w.max : next;
}

/** A day as noon IST, for date formatting that never slips across midnight. */
export const dayAsDate = (day: string): Date => new Date(`${day}T06:30:00Z`);

/**
 * Rupee amounts typed by a member (FR-HOME-02): "1,000", "999.5", "₹ 1,250.75" → paise. Null for
 * anything that is not a positive amount with at most two decimals.
 */
export function parseRupees(text: string): number | null {
  const clean = text.replace(/[₹,\s]/g, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return paise > 0 ? paise : null;
}

/**
 * A whole number typed by a member (a deposit in rupees, notice days): the part before any decimal
 * point, with grouping commas, spaces and "₹" ignored. "12,500.50" → 12500, never 1250050. NaN when
 * nothing is left, so a form's own check refuses it.
 */
export function wholeNumberTyped(text: string): number {
  const digits = text.split('.')[0]!.replace(/[^0-9]/g, '');
  return digits === '' ? NaN : Number(digits);
}

/** Paise as a plain rupee string for an input box: 33333 → "333.33", 50000 → "500". */
export const rupeesText = (paise: number): string =>
  paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);

/** Home chat messages (FR-CHAT-10), newest first and one per id; incoming copies replace older ones. */
export function mergeHomeMessages<M extends { id: string; createdAt: string }>(
  current: M[],
  incoming: M[],
): M[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
}

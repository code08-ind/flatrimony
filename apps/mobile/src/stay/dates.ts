/**
 * Stay dates (FR-PASS-02): plain YYYY-MM-DD days in India time. Pure, so it is unit tested.
 */
import { STAY_LIMITS } from '@flatrimony/shared';

const IST_OFFSET_MS = 5.5 * 3_600_000;

/** Today in India time as YYYY-MM-DD. */
export const istToday = (nowMs: number = Date.now()): string =>
  new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10);

/** `day` moved by `n` days. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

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

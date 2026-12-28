/**
 * Safety (T5.6; FR-SAFE-01..03; docs/06 §8.11): what the safety banner, the SOS result and the
 * trusted contacts screen say, and when the phone uploads its location. The API decides the rest.
 */
import type { Locale, MessageKey } from '@flatrimony/i18n';
import { SAFETY_LIMITS, type SafetySession } from '@flatrimony/shared';

/** Upload the buffered fixes once there are this many, or this long after the last upload. */
export const FLUSH_EVERY_MS = 60_000;

/** "Priya", "Priya and Rahul", "Priya, Rahul and Maa" (Hindi: "और"). */
export function joinNames(names: readonly string[], locale: Locale): string {
  const and = locale === 'hi' ? ' और ' : ' and ';
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')}${and}${names[names.length - 1]}`;
}

/** The contacts an email reached, and those it could not (after the worker gave up). */
export function alertOutcome(session: Pick<SafetySession, 'alerts'>): {
  reached: string[];
  unreached: string[];
  trying: string[];
} {
  const by = (s: SafetySession['alerts'][number]['status']) =>
    session.alerts.filter((a) => a.status === s).map((a) => a.name);
  return { reached: by('sent'), unreached: by('failed'), trying: by('pending') };
}

/** Live: not ended, not past its end time. */
export const isLive = (s: Pick<SafetySession, 'endedAt' | 'expiresAt'>, now: number) =>
  s.endedAt === null && new Date(s.expiresAt).getTime() > now;

/** Whether the buffered fixes should go now (a full batch, or a minute since the last upload). */
export function shouldFlush(buffered: number, lastFlushAt: number, now: number): boolean {
  if (buffered === 0) return false;
  return buffered >= SAFETY_LIMITS.maxPointsPerBatch || now - lastFlushAt >= FLUSH_EVERY_MS;
}

/** What to tell the member when starting fails. */
export function safetyProblem(status: number | 'network', body?: unknown): MessageKey {
  const code = (body as { code?: string } | null | undefined)?.code;
  if (code === 'safety.contacts_required') return 'safety.share.needContacts';
  if (code === 'safety.contacts_full') return 'safety.contacts.full';
  if (code === 'safety.contacts_duplicate') return 'safety.contacts.duplicate';
  if (code === 'safety.contacts_own') return 'safety.contacts.own';
  if (status === 422) return 'safety.contacts.invalidEmail';
  return 'safety.share.error';
}

/** A tel: link to the only emergency number Flatrimony shows. */
export const EMERGENCY_TEL = `tel:${SAFETY_LIMITS.emergencyNumber}`;

/**
 * Whether an accepted meet-up offers "Share live location": from a day before it starts until 3
 * hours after (docs/06 §5: safety on meet-up days; a session lasts at most 3 hours).
 */
export function canShareFor(m: { status: string; startsAt: string }, now: number): boolean {
  if (m.status !== 'accepted') return false;
  const start = new Date(m.startsAt).getTime();
  return now >= start - 24 * 3_600_000 && now <= start + SAFETY_LIMITS.maxSessionMinutes * 60_000;
}

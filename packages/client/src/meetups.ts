/**
 * Pehli Mulaqat (T5.5; FR-MEET-01..03; docs/06 §8.10): the planner's choices and what a meet-up
 * card shows, shared by the Android app and the web app. The API decides what is allowed.
 */
import type { MessageKey } from '@flatrimony/i18n';
import type { Meetup } from '@flatrimony/shared';
import { MEETUP_LIMITS } from '@flatrimony/shared';

/** The planner's time steps (docs/06 §8.10: 15 minutes). */
export const STEP_MINUTES = 15;
/** Days offered as chips in the planner (the API allows up to 30). */
export const PLANNER_DAYS = 14;

// The planner thinks in India time (IST, +05:30 all year), as its labels do, whatever the
// device's own zone: a shifted copy is read with the UTC getters.
const IST_MS = 5.5 * 3_600_000;
const ist = (d: Date) => new Date(d.getTime() + IST_MS);
const fromIst = (shifted: Date) => new Date(shifted.getTime() - IST_MS);
const istDay = (d: Date) => {
  const s = ist(d);
  return `${s.getUTCFullYear()}-${s.getUTCMonth()}-${s.getUTCDate()}`;
};

/** The first time the planner suggests: two hours ahead, on a quarter hour, 8 am to 9 pm IST. */
export function defaultStart(now: Date): Date {
  const s = ist(new Date(now.getTime() + 2 * 3_600_000));
  s.setUTCSeconds(0, 0);
  s.setUTCMinutes(Math.ceil(s.getUTCMinutes() / STEP_MINUTES) * STEP_MINUTES);
  if (s.getUTCHours() < 8) s.setUTCHours(10, 0);
  if (s.getUTCHours() >= 21) {
    s.setUTCDate(s.getUTCDate() + 1);
    s.setUTCHours(10, 0);
  }
  return fromIst(s);
}

/** The planner's day chips: today and the next days, each at midnight IST. */
export function plannerDays(now: Date, count = PLANNER_DAYS): Date[] {
  return Array.from({ length: count }, (_, i) => {
    const s = ist(now);
    s.setUTCHours(0, 0, 0, 0);
    s.setUTCDate(s.getUTCDate() + i);
    return fromIst(s);
  });
}

/** The same time of day (IST) on another day. */
export function onDay(day: Date, time: Date): Date {
  const s = ist(day);
  const t = ist(time);
  s.setUTCHours(t.getUTCHours(), t.getUTCMinutes(), 0, 0);
  return fromIst(s);
}

/** Two instants on the same day in India. */
export const sameIstDay = (a: Date, b: Date) => istDay(a) === istDay(b);

/** Moves a time by whole steps, staying on its day (IST); unchanged at the day's edge. */
export function stepTime(time: Date, steps: number): Date {
  const d = new Date(time.getTime() + steps * STEP_MINUTES * 60_000);
  return sameIstDay(d, time) ? d : time;
}

/** Why a start time cannot be proposed, or null (the API's rule: an hour ahead, within 30 days). */
export function startProblem(at: Date, now: Date): MessageKey | null {
  const lead = at.getTime() - now.getTime();
  if (lead < MEETUP_LIMITS.minLeadMinutes * 60_000) return 'meetup.errors.tooSoon';
  if (lead > MEETUP_LIMITS.maxAheadDays * 86_400_000) return 'meetup.errors.tooFar';
  return null;
}

/** The meet-up that blocks a new proposal: one proposed or accepted, still ahead (as the API). */
export const activeMeetup = (list: readonly Meetup[], now: Date): Meetup | undefined =>
  list.find(
    (m) => (m.status === 'proposed' || m.status === 'accepted') && new Date(m.startsAt) > now,
  );

export type MeetupAction = 'answer' | 'waiting' | 'cancel' | 'none';

/** What the card offers the caller: answer (the other's proposal), wait (their own), cancel. */
export function meetupActions(m: Meetup, me: string, now: Date): MeetupAction[] {
  const ahead = new Date(m.startsAt) > now;
  if (!ahead) return ['none'];
  if (m.status === 'proposed') return m.proposedBy === me ? ['waiting', 'cancel'] : ['answer'];
  if (m.status === 'accepted') return ['cancel'];
  return ['none'];
}

/**
 * Whether the member can check in at this meet-up now (FR-SAFE-05): an accepted one, from 30
 * minutes before it starts until 3 hours after, and not checked in already.
 */
export function canCheckIn(m: Meetup, me: string, now: Date): boolean {
  if (m.status !== 'accepted' && m.status !== 'completed') return false;
  if (m.checkedInBy.includes(me)) return false;
  const start = new Date(m.startsAt).getTime();
  const t = now.getTime();
  return (
    t >= start - MEETUP_LIMITS.checkInBeforeMinutes * 60_000 &&
    t <= start + MEETUP_LIMITS.checkInAfterMinutes * 60_000
  );
}

/** What the API's error means for the planner or a card (docs/05 §8.11). */
export function meetupProblem(status: number | 'network', body?: unknown): MessageKey {
  const code = (body as { code?: string } | null | undefined)?.code;
  switch (code) {
    case 'meetup.invalid_time':
      return 'meetup.errors.time';
    case 'meetup.active_exists':
      return 'meetup.errors.activeExists';
    case 'meetup.check_in_closed':
      return 'meetup.errors.checkInClosed';
    case 'match.decision_not_open':
      return 'meetup.errors.decisionNotOpen';
    case 'match.closed':
      return 'chat.blocker.closed';
    case 'verification.required':
      return 'chat.blocker.verify';
    case 'verification.other_party_pending':
      return 'chat.blocker.otherPending';
    case 'conflict':
      return 'meetup.errors.changed';
  }
  if (status === 'network') return 'chat.errors.network';
  if (status === 422) {
    const field = (body as { errors?: { code?: string }[] } | null | undefined)?.errors?.[0]?.code;
    if (field === 'outside_ncr') return 'meetup.errors.outsideNcr';
    if (field === 'not_room_match') return 'meetup.errors.notRoom';
    return 'meetup.errors.invalid';
  }
  return 'chat.errors.generic';
}

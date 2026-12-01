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

/** The first time the planner suggests: two hours ahead, on a quarter hour, between 8 am and 9 pm. */
export function defaultStart(now: Date): Date {
  const d = new Date(now.getTime() + 2 * 3_600_000);
  d.setSeconds(0, 0);
  d.setMinutes(Math.ceil(d.getMinutes() / STEP_MINUTES) * STEP_MINUTES);
  if (d.getHours() < 8) d.setHours(10, 0);
  if (d.getHours() >= 21) {
    d.setDate(d.getDate() + 1);
    d.setHours(10, 0);
  }
  return d;
}

/** The planner's day chips: today and the next days, at midnight local time. */
export function plannerDays(now: Date, count = PLANNER_DAYS): Date[] {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + i);
    return d;
  });
}

/** The same time of day on another day. */
export function onDay(day: Date, time: Date): Date {
  const d = new Date(day);
  d.setHours(time.getHours(), time.getMinutes(), 0, 0);
  return d;
}

/** Moves a time by whole steps, staying on its day. */
export function stepTime(time: Date, steps: number): Date {
  const d = new Date(time.getTime() + steps * STEP_MINUTES * 60_000);
  return d.getDate() === time.getDate() ? d : time;
}

/** Why a start time cannot be proposed, or null (the API's rule: an hour ahead, within 30 days). */
export function startProblem(at: Date, now: Date): MessageKey | null {
  const lead = at.getTime() - now.getTime();
  if (lead < MEETUP_LIMITS.minLeadMinutes * 60_000) return 'meetup.errors.tooSoon';
  if (lead > MEETUP_LIMITS.maxAheadDays * 86_400_000) return 'meetup.errors.tooFar';
  return null;
}

/** The meet-up that blocks a new proposal: one proposed, or accepted and still ahead. */
export const activeMeetup = (list: readonly Meetup[], now: Date): Meetup | undefined =>
  list.find(
    (m) => m.status === 'proposed' || (m.status === 'accepted' && new Date(m.startsAt) > now),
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

/** What the API's error means for the planner or a card (docs/05 §8.11). */
export function meetupProblem(status: number | 'network', body?: unknown): MessageKey {
  const code = (body as { code?: string } | null | undefined)?.code;
  switch (code) {
    case 'meetup.invalid_time':
      return 'meetup.errors.tooSoon';
    case 'meetup.active_exists':
      return 'meetup.errors.activeExists';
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
  if (status === 422) return 'meetup.errors.invalid';
  return 'chat.errors.generic';
}

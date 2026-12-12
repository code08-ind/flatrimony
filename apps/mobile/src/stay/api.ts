/**
 * Stays (v1.1; FR-PASS-02; docs/05 §8.16). Each call answers the stay, or an error code to show.
 */
import { CurrentReviewRound, CurrentStay, Stay } from '@flatrimony/shared';
import { api, NetworkError } from '../api';

export type StayResult<T> = { ok: true; data: T } | { ok: false; code: string };

async function call<T>(
  path: string,
  init: Parameters<typeof api>[1],
  parse: (body: unknown) => T | undefined,
): Promise<StayResult<T>> {
  try {
    const res = await api(path, init);
    if (res.status >= 200 && res.status < 300) {
      const data = parse(res.body);
      if (data !== undefined) return { ok: true, data };
    }
    const code = (res.body as { code?: unknown } | null)?.code;
    return { ok: false, code: typeof code === 'string' ? code : 'unknown' };
  } catch (err) {
    if (err instanceof NetworkError) return { ok: false, code: 'network' };
    throw err;
  }
}

const stay = (b: unknown) => {
  const p = Stay.safeParse(b);
  return p.success ? p.data : undefined;
};
const current = (b: unknown) => {
  const p = CurrentStay.safeParse(b);
  return p.success ? p.data.data : undefined;
};

export const fetchCurrentStay = () => call('/stays/current', {}, current);
export const startStay = (matchId: string, startedOn: string) =>
  call('/stays', { method: 'POST', body: { matchId, startedOn } }, stay);
export const confirmStay = (stayId: string) =>
  call(`/stays/${stayId}/confirm`, { method: 'POST' }, stay);
export const leaveStay = (stayId: string, leftOn: string) =>
  call(`/stays/${stayId}/members/me/leave`, { method: 'POST', body: { leftOn } }, current);

const round = (b: unknown) => {
  const p = CurrentReviewRound.safeParse(b);
  return p.success ? p.data.data : undefined;
};
const done = () => true as const;

export const fetchReviewRound = (locale: 'en' | 'hi') =>
  call('/review-rounds/current', { locale }, round);
export const submitConfirmations = (
  roundId: string,
  confirmations: { toUserId: string; tagId: string; verdict: 'confirmed' | 'disputed' }[],
) =>
  call(
    `/review-rounds/${roundId}/habit-confirmations`,
    { method: 'POST', body: { confirmations } },
    done,
  );
export const writeReference = (roundId: string, toUserId: string, body: string) =>
  call(`/review-rounds/${roundId}/references`, { method: 'POST', body: { toUserId, body } }, done);

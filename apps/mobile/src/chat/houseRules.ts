/**
 * The house-rules quiz (FR-CHAT-09; docs/05 §8.10): load and save the caller's answers, and compare
 * them with the other member's once both have answered.
 */
import { HouseRules, type HouseRulesAnswers } from '@flatrimony/shared';
import { api } from '../api';

export type QuizResult = { ok: true; data: HouseRules } | { ok: false };

async function call(matchId: string, init: Parameters<typeof api>[1]): Promise<QuizResult> {
  try {
    const res = await api(`/matches/${matchId}/house-rules`, init);
    const parsed = res.status === 200 ? HouseRules.safeParse(res.body) : null;
    return parsed?.success ? { ok: true, data: parsed.data } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export const fetchHouseRules = (matchId: string) => call(matchId, {});
export const saveHouseRules = (matchId: string, answers: HouseRulesAnswers) =>
  call(matchId, { method: 'PUT', body: answers });

export { compareHouseRules } from './houseRulesLogic';

/** House-rules quiz comparison (FR-CHAT-09): pure, so it is unit-tested without the app. */
import {
  HOUSE_RULE_QUESTIONS,
  type HouseRuleQuestion,
  type HouseRulesAnswers,
} from '@flatrimony/shared';

/** Each question with both answers and whether they agree, and how many agree. */
export function compareHouseRules(mine: HouseRulesAnswers, theirs: HouseRulesAnswers) {
  const rows = HOUSE_RULE_QUESTIONS.map((q: HouseRuleQuestion) => ({
    question: q,
    mine: mine[q],
    theirs: theirs[q],
    same: mine[q] === theirs[q],
  }));
  return { rows, sameCount: rows.filter((r) => r.same).length };
}

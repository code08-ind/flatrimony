import { describe, expect, it } from 'vitest';
import { HOUSE_RULES, HOUSE_RULE_QUESTIONS, type HouseRulesAnswers } from '@flatrimony/shared';
import { messages } from '@flatrimony/i18n';
import { compareHouseRules } from '../src/chat/houseRulesLogic';

const mine: HouseRulesAnswers = {
  guests: 'with_notice',
  cleaning: 'rota',
  bills: 'equal',
  quiet: 'after_10pm',
  groceries: 'separate',
};

describe('house-rules quiz (FR-CHAT-09)', () => {
  it('compares question by question and counts what agrees', () => {
    const { rows, sameCount } = compareHouseRules(mine, {
      ...mine,
      guests: 'any_time',
      groceries: 'shared',
    });
    expect(rows.map((r) => [r.question, r.same])).toEqual([
      ['guests', false],
      ['cleaning', true],
      ['bills', true],
      ['quiet', true],
      ['groceries', false],
    ]);
    expect(sameCount).toBe(3);
  });

  it('every question and every option has words in English and Hindi', () => {
    for (const locale of ['en', 'hi'] as const) {
      const hr = messages[locale].houseRules;
      for (const q of HOUSE_RULE_QUESTIONS) {
        expect(hr.questions[q], `${locale} ${q}`).toBeTruthy();
        for (const option of HOUSE_RULES[q])
          expect(hr.options[option as keyof typeof hr.options], `${locale} ${option}`).toBeTruthy();
      }
    }
  });
});

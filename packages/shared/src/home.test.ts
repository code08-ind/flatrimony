import { describe, expect, it } from 'vitest';
import { AGREEMENT_LIMITS, CreateAgreementRequest } from './index.js';

const terms = {
  quiet: 'after_10pm',
  guests: 'with_notice',
  cleaning: 'rota',
  bills: 'equal',
  groceries: 'separate',
  noticeDays: 30,
};

describe('house agreement (FR-HOME-04)', () => {
  it('takes the quiz choices, a notice period and optional notes', () => {
    const ok = CreateAgreementRequest.safeParse({ terms });
    expect(ok.success && ok.data.terms.notes).toBe('');
    const noted = CreateAgreementRequest.safeParse({ terms: { ...terms, notes: '  No smoking ' } });
    expect(noted.success && noted.data.terms.notes).toBe('No smoking');
  });

  it('refuses unknown choices, fields and out-of-range notice', () => {
    const bad = [
      { ...terms, guests: 'whenever' },
      { ...terms, noticeDays: AGREEMENT_LIMITS.maxNoticeDays + 1 },
      { ...terms, noticeDays: 1.5 },
      { ...terms, notes: 'x'.repeat(AGREEMENT_LIMITS.notesMaxChars + 1) },
      { ...terms, rent: 1 },
    ];
    for (const t of bad) expect(CreateAgreementRequest.safeParse({ terms: t }).success).toBe(false);
  });
});

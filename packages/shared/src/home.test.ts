import { describe, expect, it } from 'vitest';
import {
  AGREEMENT_LIMITS,
  CHORE_LIMITS,
  ChoreTurnRequest,
  CreateAgreementRequest,
  CreateChoreRequest,
  UpdateChoreRequest,
} from './index.js';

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

const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';

describe('chore rota (FR-HOME-01)', () => {
  const chore = {
    title: ' Dishes ',
    recurrence: 'daily',
    rotation: [a, b],
    nextDueOn: '2026-12-13',
  };

  it('a chore has a title, a recurrence, a rotation and a first due day', () => {
    const ok = CreateChoreRequest.safeParse(chore);
    expect(ok.success && ok.data.title).toBe('Dishes');
    expect(CreateChoreRequest.safeParse({ ...chore, recurrence: 'yearly' }).success).toBe(false);
    expect(CreateChoreRequest.safeParse({ ...chore, title: ' ' }).success).toBe(false);
    expect(
      CreateChoreRequest.safeParse({ ...chore, title: 'x'.repeat(CHORE_LIMITS.titleMaxChars + 1) })
        .success,
    ).toBe(false);
  });

  it('each member is in the rotation once, and someone is', () => {
    expect(CreateChoreRequest.safeParse({ ...chore, rotation: [a, a] }).success).toBe(false);
    expect(CreateChoreRequest.safeParse({ ...chore, rotation: [] }).success).toBe(false);
  });

  it('an update changes at least one field; a turn names its due day', () => {
    expect(UpdateChoreRequest.safeParse({}).success).toBe(false);
    expect(UpdateChoreRequest.safeParse({ recurrence: 'weekly' }).success).toBe(true);
    expect(UpdateChoreRequest.safeParse({ rotation: [b, b] }).success).toBe(false);
    expect(ChoreTurnRequest.safeParse({ dueOn: '2026-12-13' }).success).toBe(true);
    expect(ChoreTurnRequest.safeParse({ dueOn: 'today' }).success).toBe(false);
  });
});

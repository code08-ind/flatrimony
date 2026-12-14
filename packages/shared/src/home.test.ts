import { describe, expect, it } from 'vitest';
import {
  AGREEMENT_LIMITS,
  CHORE_LIMITS,
  ChoreTurnRequest,
  CreateAgreementRequest,
  CreateBillRequest,
  CreateChoreRequest,
  equalShares,
  PutPaymentHandleRequest,
  SendNudgeRequest,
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

describe('bills (FR-HOME-02)', () => {
  const bill = { title: 'Wi-Fi', amountPaise: 99_900, paidBy: a, split: 'equal' };

  it('splits equally, the first members taking the odd paise', () => {
    expect(equalShares(100, 3)).toEqual([34, 33, 33]);
    expect(equalShares(99_900, 2)).toEqual([49_950, 49_950]);
    expect(equalShares(1, 2)).toEqual([1, 0]);
  });

  it('a custom split adds up to the amount, each member once', () => {
    const ok = CreateBillRequest.safeParse({
      ...bill,
      split: [
        { userId: a, amountPaise: 60_000 },
        { userId: b, amountPaise: 39_900 },
      ],
    });
    expect(ok.success && ok.data.dueOn).toBe(null);
    expect(
      CreateBillRequest.safeParse({ ...bill, split: [{ userId: a, amountPaise: 1 }] }).success,
    ).toBe(false);
    expect(
      CreateBillRequest.safeParse({
        ...bill,
        amountPaise: 2,
        split: [
          { userId: a, amountPaise: 1 },
          { userId: a, amountPaise: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(CreateBillRequest.safeParse({ ...bill, amountPaise: 0 }).success).toBe(false);
  });

  it('a UPI ID looks like name@bank', () => {
    expect(PutPaymentHandleRequest.safeParse({ upiVpa: ' ritu.s@okaxis ' }).success).toBe(true);
    for (const upiVpa of ['ritu', '@okaxis', 'ritu@', 'ri tu@okaxis', 'ritu@1bank'])
      expect(PutPaymentHandleRequest.safeParse({ upiVpa }).success).toBe(false);
  });
});

describe('nudges (FR-HOME-03)', () => {
  it('only the templates', () => {
    expect(SendNudgeRequest.safeParse({ template: 'dishes_pending' }).success).toBe(true);
    expect(SendNudgeRequest.safeParse({ template: 'you_are_late' }).success).toBe(false);
    expect(SendNudgeRequest.safeParse({ template: 'trash_out', to: a }).success).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { t } from '@flatrimony/i18n';
import type { PassportSummary } from '@flatrimony/shared';
import { passportFacts } from '../src/discover/passport';

const en = (key: Parameters<typeof t>[1], values?: Record<string, string | number>) =>
  t('en', key, values);
const base: PassportSummary = {
  identityVerified: true,
  memberSince: '2026-12-01',
  badges: [{ type: 'identity_verified' }],
  habitConfirmations: [],
  pastStays: 0,
  hasReferences: false,
};

describe('Flatmate Passport on profile detail (FR-PASS-01)', () => {
  it('today (v1.0): identity, and the v1.1 parts read "None yet"', () => {
    expect(passportFacts(base, en)).toEqual({
      identity: 'Verified with DigiLocker',
      badges: [],
      habits: [],
      pastStays: 'None yet',
      references: 'None yet',
    });
    expect(passportFacts({ ...base, identityVerified: false }, en).identity).toBe(
      'Not verified yet',
    );
  });
  it('every badge, including a verified woman', () => {
    const facts = passportFacts(
      {
        ...base,
        badges: [
          { type: 'identity_verified' },
          { type: 'female_verified' },
          { type: 'work_verified' },
          { type: 'student_verified' },
        ],
      },
      en,
    );
    expect(facts.badges).toEqual(['Verified woman', 'Verified company', 'Verified student']);
  });
  it('v1.1: confirmed habits with counts, past stays and references', () => {
    const facts = passportFacts(
      {
        ...base,
        habitConfirmations: [
          { tagId: 'tidy', label: 'Tidy', confirmedBy: 3 },
          { tagId: 'quiet', label: 'Quiet after 11 PM', confirmedBy: 0 },
        ],
        pastStays: 2,
        hasReferences: true,
      },
      en,
    );
    expect(facts.habits).toEqual(['Tidy · 3']);
    expect(facts.pastStays).toBe('2 stays');
    expect(passportFacts({ ...base, pastStays: 1 }, en).pastStays).toBe('1 stay');
    expect(facts.references).toBe('Has private references from past flatmates');
  });
});

import { describe, expect, it } from 'vitest';
import { parseRupees, rupeesText } from '../src/stay/money';

describe('rupee amounts (FR-HOME-02)', () => {
  it('reads what a member types', () => {
    expect(parseRupees('1,000')).toBe(100_000);
    expect(parseRupees('₹ 1,250.75')).toBe(125_075);
    expect(parseRupees('999.5')).toBe(99_950);
    expect(parseRupees('0.01')).toBe(1);
  });

  it('refuses what is not an amount', () => {
    for (const t of ['', '0', '0.00', '-5', '1.234', 'abc', '1e5', '.5'])
      expect(parseRupees(t)).toBe(null);
  });

  it('writes paise back for an input box', () => {
    expect(rupeesText(33_333)).toBe('333.33');
    expect(rupeesText(50_000)).toBe('500');
  });
});

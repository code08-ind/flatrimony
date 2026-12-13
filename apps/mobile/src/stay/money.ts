/**
 * Rupee amounts typed by a member (FR-HOME-02): "1,000", "999.5", "₹ 1,250.75" → paise. Pure, so
 * it is unit tested. Null for anything that is not a positive amount with at most two decimals.
 */
export function parseRupees(text: string): number | null {
  const clean = text.replace(/[₹,\s]/g, '');
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return paise > 0 ? paise : null;
}

/** Paise as a plain rupee string for an input box: 33333 → "333.33", 50000 → "500". */
export const rupeesText = (paise: number): string =>
  paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);

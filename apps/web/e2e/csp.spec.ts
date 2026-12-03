/**
 * The Content Security Policy (T6.6; spec §7.4; docs/03 §14) on the real build: every page gets
 * a nonce-based policy, a fresh nonce each time, and no page breaks it (a violation would mean a
 * script or style the policy blocks, i.e. a broken page in production).
 */
import { expect, test } from '@playwright/test';

const pages = ['/en', '/hi', '/en/terms', '/hi/privacy', '/en/s'];

test('every page has a nonce-based policy and breaks none of it', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { cspViolations: string[] }).cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { cspViolations: string[] }).cspViolations.push(
        `${e.violatedDirective} ${e.blockedURI}`,
      );
    });
  });
  const nonces = new Set<string>();
  for (const path of pages) {
    const res = await page.goto(path);
    const csp = res!.headers()['content-security-policy'] ?? '';
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce, `${path} has a nonce`).toBeTruthy();
    nonces.add(nonce!);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    await page.waitForLoadState('networkidle');
    const violations = await page.evaluate(
      () => (window as unknown as { cspViolations: string[] }).cspViolations,
    );
    expect(violations, `${path} breaks no rule`).toEqual([]);
  }
  expect(nonces.size).toBe(pages.length);
});

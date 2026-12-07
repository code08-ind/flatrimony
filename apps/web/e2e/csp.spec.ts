/**
 * The Content Security Policy (T6.6; spec §7.4; docs/03 §14) on the real build: every page,
 * including a 404, gets a nonce-based policy with a fresh nonce each time. Violations are checked
 * on every page of every spec (./fixtures).
 */
import { expect, test } from './fixtures';

const pages = ['/en', '/hi', '/en/terms', '/hi/privacy', '/en/s', '/robots.txt', '/no-such-page'];

test('every page has a nonce-based policy', async ({ page }) => {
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
  }
  expect(nonces.size).toBe(pages.length);
});

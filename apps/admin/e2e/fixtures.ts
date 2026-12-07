/**
 * Every web E2E page checks the Content Security Policy (T6.6): each `securitypolicyviolation`
 * (from the first script on, on every page and navigation) is reported to the test, which fails if
 * any happened: a blocked script, style, image or request would be a broken page in production.
 * Specs import `test` and `expect` from here instead of '@playwright/test'.
 */
import { test as base, expect } from '@playwright/test';

export const test = base.extend<{ cspGuard: void }>({
  cspGuard: [
    async ({ context }, use) => {
      const seen: string[] = [];
      await context.exposeBinding('__reportCspViolation', (_source, v: string) => {
        seen.push(v);
      });
      await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (e) => {
          void (
            window as unknown as { __reportCspViolation: (v: string) => Promise<void> }
          ).__reportCspViolation(`${e.violatedDirective} ${e.blockedURI} on ${location.pathname}`);
        });
      });
      await use();
      expect(seen, 'Content Security Policy violations').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/**
 * The landing page and waitlist (W01; T0.4): both languages load with nothing serious for axe;
 * the form explains what is missing, then joins through the web server and says so; the hidden
 * bot field stays out of the way.
 */
import AxeBuilder from '@axe-core/playwright';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';

for (const locale of ['en', 'hi'] as const) {
  test(`landing /${locale}`, async ({ page }) => {
    const m = messages[locale].landing;
    // Axe checks the settled page: mid-animation, fading text reads as low contrast.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect((await page.goto(`/${locale}`))?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(m.titleEnd);
    await expect(page.getByRole('heading', { name: m.steps.verifyTitle })).toBeVisible();
    await expect(page.getByRole('heading', { name: m.form.title })).toBeVisible();
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(
      violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`),
    ).toEqual([]);
  });
}

test('the waitlist form: what is missing, then joined', async ({ page }) => {
  const f = messages.en.landing.form;
  await page.goto('/en#waitlist');
  const submit = page.getByTestId('waitlist-submit');
  await submit.click();
  await expect(page.getByText(f.personaRequired)).toBeVisible();
  await expect(page.getByText(f.contactInvalid)).toBeVisible();

  await page.getByRole('radio', { name: f.personas.student }).check();
  await page.getByLabel(f.budget).selectOption('12k_18k');
  // Emails only for now: a mobile number is refused.
  await page.getByLabel(f.contact, { exact: true }).fill('9812345678');
  await submit.click();
  await expect(page.getByText(f.contactInvalid)).toBeVisible();
  // A fresh address each run (the test database keeps entries).
  await page.getByLabel(f.contact, { exact: true }).fill(`e2e-${Date.now()}@example.com`);
  await submit.click();
  await expect(page.getByTestId('waitlist-done')).toContainText(f.successBody);
  await expect(page.getByRole('status')).toBeFocused();
});

test('the hidden bot field is out of reach of keyboards, eyes and autofill', async ({ page }) => {
  await page.goto('/en#waitlist');
  // A meaningless name and ignore hints, so autofill and password managers leave it empty.
  const trap = page.locator('input[name="hp_x1"]');
  await expect(trap).toHaveAttribute('tabindex', '-1');
  await expect(trap).toHaveAttribute('autocomplete', 'off');
  await expect(trap).toHaveAttribute('data-lpignore', 'true');
  await expect(trap).not.toBeInViewport();
});

test('the page animates, and stays still for people who ask for reduced motion', async ({
  page,
}) => {
  await page.goto('/en');
  await expect(page.locator('.landing')).toHaveClass(/lp-motion/);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe(
    'smooth',
  );
  // Scrolling a section into view reveals it.
  const steps = page.locator('.lp-step').first();
  await steps.scrollIntoViewIfNeeded();
  await expect(steps).toHaveClass(/is-visible/);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.locator('.landing')).not.toHaveClass(/lp-motion/);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior)).toBe(
    'auto',
  );
});

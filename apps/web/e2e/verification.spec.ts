/**
 * DigiLocker verification on the website (FR-VER-01, 03, 07; docs/06 §8.8) against the real local
 * stack and the mock DigiLocker: Profile → the gate (what is kept, the consent line) → DigiLocker
 * opens in a new tab → it returns another first name: name mismatch → the name is fixed and
 * verification runs again → verified, with the age and never the legal name; Profile says so and
 * the chat opens. Axe on each state.
 */
import type { Page } from '@playwright/test';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import { accessible, cleanUp, query, shot, signedInMember } from './members';

const en = messages.en;
const v = en.verification;

test.afterAll(cleanUp);

/** Completes the mock DigiLocker consent page that the site opened in a new tab. */
async function consent(tab: Page, name: string) {
  await tab.waitForLoadState();
  await expect(tab.getByRole('heading', { name: 'DigiLocker (test)' })).toBeVisible();
  await tab.getByLabel('Name on the documents').fill(name);
  await tab.getByLabel('Date of birth').fill('1998-08-15');
  await tab.getByLabel('Gender').selectOption('female');
  await tab.getByRole('button', { name: 'Allow' }).click();
  await expect(tab.getByRole('heading', { name: 'Done' })).toBeVisible();
  await tab.close();
}

test('verify with DigiLocker on the web: name mismatch → fix the name → verified', async ({
  page,
  context,
  baseURL,
}) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Asha', intent: 'need_room' });

  await test.step('Profile → the verification gate', async () => {
    await page.goto('/en/home');
    await page.getByTestId('account-verify').click();
    await expect(page).toHaveURL(/\/en\/verify$/);
    await expect(page.getByRole('heading', { level: 1, name: v.gate.title })).toBeVisible();
    await expect(page.getByText(v.gate.consent)).toBeVisible();
    await accessible(page);
    await shot(page, 'verify-gate');
  });

  await test.step('DigiLocker returns another first name: name mismatch', async () => {
    const [tab] = await Promise.all([
      context.waitForEvent('page'),
      page.getByTestId('verify-start').click(),
    ]);
    await consent(tab, 'MEERA SHARMA');
    await expect(
      page.getByRole('heading', { level: 1, name: v.failed.nameMismatch.title }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('verify-update-name')).toBeDisabled();
    await accessible(page);
    await shot(page, 'verify-mismatch');
  });

  await test.step('fix the display name and retry: verified', async () => {
    await page.getByTestId('verify-name').fill('Meera');
    const [tab] = await Promise.all([
      context.waitForEvent('page'),
      page.getByTestId('verify-update-name').click(),
    ]);
    await consent(tab, 'MEERA SHARMA');
    await expect(page.getByRole('heading', { level: 1, name: v.verified.title })).toBeVisible({
      timeout: 20_000,
    });
    const card = page.getByTestId('verify-confirmed');
    await expect(card).toContainText(v.verified.tag);
    await expect(card).toContainText(/\d+ yrs/);
    await expect(card).not.toContainText('MEERA SHARMA');
    await accessible(page);
    await shot(page, 'verify-done');
    const [row] = (
      await query('select display_name, is_identity_verified from public.profiles where id = $1', [
        viewer.id,
      ])
    ).rows;
    expect(row).toEqual({ display_name: 'Meera', is_identity_verified: true });
  });

  await test.step('Profile says verified', async () => {
    await page.getByTestId('verify-done').click();
    await expect(page.getByTestId('account-verified')).toContainText(v.verified.tag);
  });
});

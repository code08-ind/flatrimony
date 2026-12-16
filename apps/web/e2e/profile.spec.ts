/**
 * Editing the Flat Biodata on the website (T2.11; FR-BIO-01..07; docs/06 §8.13) against the real
 * local stack: Profile → the editor (completion, every part) → basics (name, bio, languages) →
 * habits (an optional answer) → importance → scenarios → photos (added from a real JPEG, made main,
 * one removed after asking) → pause. Each save reaches the database. Axe on each page.
 */
import { join } from 'node:path';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import { accessible, cleanUp, query, shot, signedInMember } from './members';

const en = messages.en;
const p = en.profile;
const PHOTOS = ['047b1998cb56.jpg', '0a26d5059a39.jpg'].map((f) =>
  join(import.meta.dirname, '../../../docs/designs/assets/img', f),
);

test.afterAll(cleanUp);

test('edit the flat biodata on the web: basics, habits, importance, scenarios, photos, pause', async ({
  page,
  baseURL,
}) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  const row = async () =>
    (
      await query(
        `select p.display_name, p.bio, p.languages, p.is_paused, l.drinking,
                (select count(*)::int from public.profile_photos ph where ph.user_id = p.id) as photos
           from public.profiles p left join public.lifestyle l on l.user_id = p.id where p.id = $1`,
        [viewer.id],
      )
    ).rows[0];

  await test.step('Profile → the Flat Biodata editor', async () => {
    await page.goto('/en/home');
    await page.getByTestId('account-biodata').click();
    await expect(page.getByRole('heading', { level: 1, name: p.editor.title })).toBeVisible();
    await expect(page.getByRole('progressbar')).toBeVisible();
    await expect(page.getByTestId('nav-profile')).toHaveAttribute('aria-current', 'page');
    await accessible(page);
    await shot(page, 'biodata');
  });

  await test.step('basics: name, bio and languages', async () => {
    await page.getByTestId('section-basics').getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1, name: p.basics.title })).toBeVisible();
    await expect(page.getByTestId('edit-save')).toBeDisabled();
    await page.getByTestId('basics-name').fill('Ritika');
    await page.getByTestId('basics-bio').fill('Product designer, early riser, loves plants.');
    await page.getByRole('checkbox', { name: p.languages.hi }).check();
    await accessible(page);
    await page.getByTestId('edit-save').click();
    await expect(page.getByRole('heading', { level: 1, name: p.editor.title })).toBeVisible();
    await expect(page.getByTestId('section-basics')).toContainText('Product designer');
    expect(await row()).toMatchObject({
      display_name: 'Ritika',
      bio: 'Product designer, early riser, loves plants.',
      languages: ['hi'],
    });
  });

  await test.step('habits: an optional answer', async () => {
    await page.getByTestId('section-habits').getByRole('link').click();
    await page
      .getByRole('group', { name: p.habitsMore.drinking })
      .getByRole('checkbox', { name: p.habitsMore.rarely })
      .check();
    await accessible(page);
    await page.getByTestId('edit-save').click();
    await expect(page.getByRole('heading', { level: 1, name: p.editor.title })).toBeVisible();
    expect((await row()).drinking).toBe('rarely');
  });

  await test.step('importance: smoking is a dealbreaker', async () => {
    await page
      .getByRole('group', { name: p.attributes.smoking })
      .getByRole('radio', { name: p.editor.dealbreaker })
      .check();
    await page.getByTestId('save-importance').click();
    await expect(page.getByText(p.editor.saved)).toBeVisible();
    const imp = await query(
      `select importance::text from public.lifestyle_importance where user_id = $1 and attribute = 'smoking'`,
      [viewer.id],
    );
    expect(imp.rows).toEqual([{ importance: 'dealbreaker' }]);
  });

  await test.step('scenarios: answer the first question', async () => {
    await page.getByTestId('section-scenarios').getByRole('link').click();
    const first = page.locator('fieldset.group').first();
    await expect(first).toBeVisible();
    await first.locator('label.chip').first().click();
    await expect(first.getByRole('radio').first()).toBeChecked();
    await accessible(page);
    await page.getByTestId('edit-save').click();
    await expect(page.getByRole('heading', { level: 1, name: p.editor.title })).toBeVisible();
    const answered = await query(
      'select count(*)::int as n from public.scenario_answers where user_id = $1',
      [viewer.id],
    );
    expect(answered.rows[0]!.n).toBe(1);
  });

  await test.step('photos: two added, the second made main, one removed after asking', async () => {
    await page.getByTestId('section-photos').getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1, name: p.photos.title })).toBeVisible();
    for (const [i, file] of PHOTOS.entries()) {
      await page.getByTestId('photo-input').setInputFiles(file);
      await expect(page.getByTestId(`photo-slot-${i}`)).toBeVisible({ timeout: 60_000 });
    }
    expect((await row()).photos).toBe(2);
    await accessible(page);
    await shot(page, 'photos');
    // Signed URLs get a new token on each load: compare the stored file only.
    const fileOf = async (slot: number) =>
      (await page.getByTestId(`photo-slot-${slot}`).locator('img').getAttribute('src'))!.split(
        '?',
      )[0];
    const second = await fileOf(1);
    await page.getByTestId('photo-main-1').click();
    await expect.poll(() => fileOf(0)).toBe(second);
    await page.getByTestId('photo-remove-1').click();
    const dialog = page.getByRole('dialog', { name: p.photos.removeConfirmTitle });
    await dialog.getByTestId('confirm-yes').click();
    await expect(page.getByTestId('photo-slot-1')).toHaveCount(0);
    expect((await row()).photos).toBe(1);
    // The last photo cannot be removed.
    await expect(page.getByTestId('photo-remove-0')).toBeDisabled();
  });

  await test.step('pause: hidden from Discover, then back', async () => {
    await page.goto('/en/profile/biodata');
    // The switch follows the saved profile: it turns on once the save is answered.
    await page.getByTestId('pause-switch').click();
    await expect(page.getByTestId('pause-switch')).toBeChecked();
    await expect(page.getByText(p.pause.paused)).toBeVisible();
    await accessible(page);
    expect((await row()).is_paused).toBe(true);
    await page.getByTestId('pause-switch').click();
    await expect(page.getByTestId('pause-switch')).not.toBeChecked();
    await expect(page.getByText(p.pause.paused)).toHaveCount(0);
    expect((await row()).is_paused).toBe(false);
  });
});

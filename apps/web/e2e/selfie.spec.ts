/**
 * The selfie liveness check on the website (FR-VER-04) against the real local stack and the mock
 * liveness provider: on the verify page after DigiLocker, the check opens the provider's page in a
 * new tab; there the tester first finds the selfie "not live" (the page says why), then tries again
 * and passes; the page shows "Selfie checked" and the badge is on the profile. Axe on the page.
 */
import { randomUUID } from 'node:crypto';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import { accessible, cleanUp, query, setVerified, shot, signedInMember } from './members';

const sf = messages.en.verification.selfie;

test.afterAll(cleanUp);

test('the selfie check after digilocker: not live, then passed', async ({
  page,
  baseURL,
  context,
}) => {
  test.setTimeout(120_000);
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  await setVerified(viewer.id, true);
  await query(
    `insert into public.profile_photos (user_id, storage_path, position, width, height, phash, moderation_status)
     values ($1, $2, 0, 800, 600, $3, 'approved')`,
    [viewer.id, `${viewer.id}/${randomUUID()}.webp`, '0'.repeat(64)],
  );

  await page.goto('/en/verify');
  const card = page.getByTestId('selfie-check');
  await expect(card).toContainText(sf.body);
  await accessible(page);

  await test.step('not live: the page says why', async () => {
    const popup = context.waitForEvent('page');
    await card.getByTestId('selfie-start').click();
    const provider = await popup;
    await provider.waitForURL(/\/dev\/liveness\//);
    await provider.getByTestId('liveness-not_live').click();
    await expect(provider.getByRole('heading', { name: 'Done' })).toBeVisible();
    await provider.close();
    await expect(card.getByRole('alert')).toHaveText(sf.notLive, { timeout: 30_000 });
    await shot(page, 'selfie-not-live');
  });

  await test.step('again, live and matching: Selfie checked', async () => {
    const popup = context.waitForEvent('page');
    await card.getByTestId('selfie-start').click();
    const provider = await popup;
    await provider.waitForURL(/\/dev\/liveness\//);
    await provider.getByTestId('liveness-pass').click();
    await provider.close();
    await expect(card.getByTestId('selfie-checked')).toHaveText(new RegExp(sf.badge), {
      timeout: 30_000,
    });
    await accessible(page);
    await shot(page, 'selfie-checked');
    const badge = await query('select has_selfie_badge from public.profiles where id = $1', [
      viewer.id,
    ]);
    expect(badge.rows[0]!.has_selfie_badge).toBe(true);
  });
});

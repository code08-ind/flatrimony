/**
 * Rishtas and chat on the website (T5.3, T5.8; FR-CHAT-01, 02, 03, 05, 06, 07, 09; docs/06 §8.9)
 * against the real local stack: the Rishtas page (a new Rishta, a chat with its unread count and
 * warning), a chat (messages, the scam warning, read receipts), sending with a phone number hidden,
 * a reply arriving without a reload, a photo, sharing numbers both ways, a chat waiting for the
 * other member to verify, icebreakers, and a report that also blocks. Axe on each screen.
 */
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import {
  accessible,
  cleanUp,
  matchWith,
  member,
  query,
  say,
  setVerified,
  shot,
  signedInMember,
} from './members';

const en = messages.en;
const c = en.chat;
const r = en.rishtas;

/** A small camera-like JPEG (FR-CHAT-02). */
const PHOTO_JPEG =
  '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAkADADASIAAhEBAxEB/8QAGQAAAwEBAQAAAAAAAAAAAAAAAAMFBAEC/8QAJxAAAAQEBgIDAQAAAAAAAAAAAAIEBQZjk+MDVWak0eKU0lRWo5H/xAAZAQEAAwEBAAAAAAAAAAAAAAADAQIEBQb/xAAoEQACAQIEBQQDAAAAAAAAAAABAgADMRGBkbETUqHB0QQScXLC4uP/2gAMAwEAAhEDEQA/APJGdly1xpE9xiI26d3HQVCKZsRVLgeRTNiKpcHG4ri5xzPme7FaotyTmexElEbdO7joHEbdO7joOkZ2XLXGkT3GIjbp3cdAnvDWO4/OIKgexOpG7ymRt07uOgcRt07uOgmEbdO7joHEbdO7joDb56/vCb7df6RZFM2IqlwOIomxFUuDpEqT7A4/1RwMRFM2IqlwXwDW2IiAB7Y6EbykRTNiKpcDyKZsRVLgmEUzYiqXA4iibEVS4DZITU5wjOy5a40ie4xEbdO7joKhFM2IqlwPIpmxFUuCeK4uccz5lhWqLck5nsRMRHNf8r8ML1DiOa/5X4YXqAA0tQp8o0mpvTUeQaCYiJsXMHHyj8hxE2LmDj5R+QAENIaPImxcwcfKPyHETYuYOPlH5AAA0ztP/9k=';

test.afterAll(cleanUp);

test('rishtas and chat on the web: warning, masking, receipts, photo, sharing, report', async ({
  page,
  baseURL,
}) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  await setVerified(viewer.id, true);
  const meera = await member('Meera');
  const riya = await member('Riya');
  const kavya = await member('Kavya');
  await setVerified(kavya, false);
  const withMeera = await matchWith(viewer.id, meera);
  const withRiya = await matchWith(viewer.id, riya);
  const withKavya = await matchWith(viewer.id, kavya);
  await say(withMeera, meera, 'Hi Ritu! Is your move-in still December?');
  const scam = await say(withMeera, meera, 'Please pay the advance token to block the room', true);

  await test.step('Rishtas: a new Rishta, and a chat with unread messages and a warning', async () => {
    await page.goto('/en/rishtas');
    await expect(page.getByRole('heading', { level: 1, name: en.tabs.rishtas })).toBeVisible();
    await expect(page.getByTestId('nav-rishtas')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId(`rishta-new-${riya}`)).toBeVisible();
    const row = page.getByTestId(`rishta-chat-${meera}`);
    await expect(row).toContainText(r.warning);
    await expect(page.getByTestId(`rishta-unread-${meera}`)).toContainText('2');
    await accessible(page);
    await shot(page, 'rishtas');
  });

  await test.step('the chat: messages, the scam warning, read receipts', async () => {
    await page.getByTestId(`rishta-chat-${meera}`).click();
    await expect(page).toHaveURL((url) => url.pathname === `/en/chat/${withMeera}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Meera' })).toBeVisible();
    await expect(page.getByText('Is your move-in still December?', { exact: false })).toBeVisible();
    await expect(page.getByTestId(`warning-${scam}`)).toContainText(c.warning);
    await expect
      .poll(
        async () =>
          (
            await query(
              'select count(*)::int as n from public.messages where match_id = $1 and read_at is not null',
              [withMeera],
            )
          ).rows[0].n,
      )
      .toBe(2);
    await accessible(page);
  });

  await test.step('sending with Enter: the phone number is hidden, and the sender is told why', async () => {
    await page.getByTestId('chat-input').fill('Yes! Call me on 98765 43210');
    await page.getByTestId('chat-input').press('Enter');
    await expect(page.getByText('Yes! Call me on •••')).toBeVisible();
    await expect(page.getByText(c.masked)).toBeVisible();
    const stored = await query(
      'select body from public.messages where match_id = $1 and sender_id = $2',
      [withMeera, viewer.id],
    );
    expect(stored.rows).toEqual([{ body: 'Yes! Call me on •••' }]);
  });

  await test.step('a reply arrives without a reload', async () => {
    await say(withMeera, meera, 'Great, see you at the cafe');
    await expect(page.getByText('Great, see you at the cafe')).toBeVisible({ timeout: 15_000 });
  });

  await test.step('a photo: picked, sent as a fresh JPEG, shown and opened (FR-CHAT-02)', async () => {
    await page.getByTestId('chat-photo-input').setInputFiles({
      name: 'room.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(PHOTO_JPEG, 'base64'),
    });
    await expect
      .poll(
        async () =>
          (
            await query(
              `select count(*)::int as n from public.messages
                where match_id = $1 and sender_id = $2 and kind = 'image' and body is null`,
              [withMeera, viewer.id],
            )
          ).rows[0].n,
        { timeout: 30_000 },
      )
      .toBe(1);
    const sent = (
      await query(`select id from public.messages where match_id = $1 and kind = 'image'`, [
        withMeera,
      ])
    ).rows[0]!;
    const photo = page.getByTestId(`photo-${sent.id}`);
    await expect(photo).toBeVisible({ timeout: 15_000 });
    await photo.click();
    const viewerDialog = page.getByRole('dialog', { name: c.photo.mine });
    await expect(viewerDialog).toBeVisible();
    await viewerDialog.getByRole('button', { name: c.photo.close }).click();
    await expect(viewerDialog).toBeHidden();
  });

  await test.step('sharing numbers: mine first (asks first), then Meera’s, then both', async () => {
    await page.getByTestId('share-number').click();
    const confirm = page.getByRole('dialog', {
      name: c.share.confirmNumberTitle.replace('{name}', 'Meera'),
    });
    await expect(confirm).toBeVisible();
    await confirm.getByTestId('confirm-yes').click();
    await expect(page.getByTestId('share-waiting')).toBeVisible();
    // Meera shares hers (as her app would); on the next load both numbers show, hers to call.
    await query('insert into public.contact_shares (match_id, user_id) values ($1, $2)', [
      withMeera,
      meera,
    ]);
    await page.reload();
    const numbers = page.getByTestId('share-numbers');
    await expect(numbers).toContainText('Meera');
    await expect(numbers).toHaveAttribute('href', /^tel:\+?\d+$/);
    await expect(page.getByTestId('share-copy-number')).toBeVisible();
    await accessible(page);
    await shot(page, 'chat');
  });

  await test.step('a chat with someone not verified yet waits for them', async () => {
    await page.goto(`/en/chat/${withKavya}`);
    await expect(page.getByTestId('chat-blocker')).toContainText(
      c.blocker.otherPending.replace('{name}', 'Kavya'),
    );
    await expect(page.getByTestId('chat-input')).toHaveCount(0);
  });

  await test.step('an empty chat offers icebreakers; a click writes one (FR-CHAT-09)', async () => {
    await page.goto(`/en/chat/${withRiya}`);
    const ice = page.getByTestId('chat-icebreakers');
    await expect(ice).toBeVisible();
    await ice.getByRole('button', { name: c.icebreakers.one }).click();
    await expect(page.getByTestId('chat-input')).toHaveValue(c.icebreakers.one);
    await accessible(page);
  });

  await test.step('report Riya and block her: the chat ends and she leaves Rishtas', async () => {
    await page.getByTestId('chat-more').click();
    await page.getByTestId('chat-report').click();
    const dialog = page.getByRole('dialog', {
      name: en.moderation.reportTitle.replace('{name}', 'Riya'),
    });
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('report-send').click();
    await expect(dialog.getByText(en.moderation.pickReason)).toBeVisible();
    await dialog.getByTestId('reason-threat_safety').check();
    await expect(dialog.getByText(en.moderation.danger)).toBeVisible();
    await accessible(page);
    await shot(page, 'report');
    await dialog.getByTestId('report-details').fill('Kept messaging after I said no.');
    await dialog.getByTestId('report-send').click();
    await expect(dialog.getByText(en.moderation.sent)).toBeVisible();
    await expect(page).toHaveURL(/\/en\/rishtas$/, { timeout: 10_000 });
    await expect(page.getByTestId(`rishta-new-${riya}`)).toHaveCount(0);
    const rows = await query(
      `select (select count(*)::int from public.reports where reporter_id = $1 and target_id = $2) as reports,
              (select count(*)::int from public.blocks where blocker_id = $1 and blocked_id = $2) as blocks`,
      [viewer.id, riya],
    );
    expect(rows.rows[0]).toEqual({ reports: 1, blocks: 1 });
  });
});

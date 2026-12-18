/**
 * Live video tours in the chat on the website (FR-SAFE-06) against the real local stack and the
 * mock video provider: not offered between two members who are not relocating; offered once one
 * is; starting opens the test room in a new tab and shows the tour with Join and End; Asha is
 * notified; ending it puts the Video tour chip back. Axe on the page.
 */
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import {
  accessible,
  cleanUp,
  matchWith,
  member,
  query,
  setVerified,
  shot,
  signedInMember,
} from './members';

const vt = messages.en.chat.videoTour;

test.afterAll(cleanUp);

test('a video tour in the chat when relocating', async ({ page, baseURL, context }) => {
  test.setTimeout(120_000);
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  await setVerified(viewer.id, true);
  const asha = await member('Asha');
  const m = await matchWith(viewer.id, asha);

  await page.goto(`/en/chat/${m}`);
  await expect(page.getByTestId('chat-input')).toBeVisible();
  await expect(page.getByTestId('video-tour-start')).toHaveCount(0);

  // Ritu is relocating to Gurugram: tours are offered.
  await query(`update public.profiles set category = 'relocating' where id = $1`, [viewer.id]);
  await page.reload();
  const popup = context.waitForEvent('page');
  await page.getByTestId('video-tour-start').click();
  const room = await popup;
  await room.waitForURL(/\/dev\/video\//);
  await expect(room.getByRole('heading', { name: 'Video tour (test)' })).toBeVisible();
  await room.close();

  const live = page.getByTestId('video-tour-live');
  await expect(live).toContainText(vt.live);
  await expect(live).toContainText(vt.notice);
  await expect(page.getByTestId('video-tour-join')).toHaveAttribute('href', /\/dev\/video\//);
  await accessible(page);
  await shot(page, 'video-tour');
  const told = await query(
    `select count(*)::int as n from public.notifications where user_id = $1 and type = 'message.video_tour'`,
    [asha],
  );
  expect(told.rows[0]!.n).toBe(1);

  await page.getByTestId('video-tour-end').click();
  await expect(page.getByTestId('video-tour-start')).toBeVisible();
});

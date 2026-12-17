/**
 * Notifications on the website (T5.7; FR-NOTIF-02, 03; PRD §9.4) against the real local stack: the
 * unread badge in the top bar, the centre (newest first, unread marked, opening one marks it read
 * and goes to its chat, "Mark all as read"), the settings (a category off, quiet hours moved) saved
 * to the database, and appealing a decision on the account once. Axe on each page.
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

const en = messages.en;

test.afterAll(cleanUp);

test('notifications on the web: badge, centre, settings and an appeal', async ({
  page,
  baseURL,
}) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  await setVerified(viewer.id, true);
  const asha = await member('Asha');
  const withAsha = await matchWith(viewer.id, asha);
  await query(
    `insert into public.notifications (user_id, type, title_key, params, deep_link, created_at) values
       ($1, 'listing.expiring', 'notifications.listing.expiring', '{}', 'flatrimony://my-flat', now() - interval '2 hours'),
       ($1, 'meetup.reminder_hour', 'notifications.meetup.reminderHour', '{}', null, now() - interval '1 hour'),
       ($1, 'match.created', 'notifications.match.created', jsonb_build_object('matchId', $2::text), 'flatrimony://matches/' || $2, now())`,
    [viewer.id, withAsha],
  );

  await test.step('the top bar shows 3 unread; the centre lists them newest first', async () => {
    await page.goto('/en/discover');
    await expect(page.getByTestId('nav-unread')).toContainText('3');
    await page.getByTestId('nav-notifications').click();
    await expect(page.getByRole('heading', { level: 1, name: en.inbox.title })).toBeVisible();
    const rows = page.getByTestId('inbox-list').getByRole('button');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText(en.notifications.match.created.slice(0, 12));
    await accessible(page);
    await shot(page, 'inbox');
  });

  await test.step('opening the new Rishta marks it read and opens the chat', async () => {
    await page.getByTestId('inbox-list').getByRole('button').first().click();
    await expect(page).toHaveURL((url) => url.pathname === `/en/chat/${withAsha}`);
    await expect(page.getByTestId('nav-unread')).toContainText('2');
  });

  await test.step('mark all as read', async () => {
    await page.getByTestId('nav-notifications').click();
    await page.getByTestId('inbox-mark-all').click();
    await expect(page.getByTestId('nav-unread')).toHaveCount(0);
    const unread = await query(
      'select count(*)::int as n from public.notifications where user_id = $1 and read_at is null',
      [viewer.id],
    );
    expect(unread.rows[0]!.n).toBe(0);
  });

  await test.step('settings: listings off, quiet hours from 22:30, saved', async () => {
    await page.getByTestId('inbox-settings').click();
    await expect(
      page.getByRole('heading', { level: 1, name: en.notificationSettings.title }),
    ).toBeVisible();
    await page.getByTestId('notify-listings').uncheck();
    await page.getByTestId('quietStart-earlier').click();
    await expect(page.getByTestId('quietStart-value')).toHaveText('10:30 PM');
    await accessible(page);
    await shot(page, 'notification-settings');
    await page.getByTestId('notification-settings-save').click();
    await expect(page.getByText(en.notificationSettings.saved)).toBeVisible();
    const saved = await query(
      `select muted_categories, to_char(quiet_start, 'HH24:MI') as start
         from public.notification_settings where user_id = $1`,
      [viewer.id],
    );
    expect(saved.rows[0]).toEqual({ muted_categories: ['listings'], start: '22:30' });
  });

  await test.step('a decision on the account is appealed once from its notice', async () => {
    const action = (
      await query(
        `insert into private.moderation_actions (target_user, action, reason, actor_role)
         values ($1, 'warn', 'Asked for a token payment', 'system') returning id`,
        [viewer.id],
      )
    ).rows[0]!.id as string;
    await query(
      `insert into public.notifications (user_id, type, title_key, params, deep_link)
       values ($1, 'account.warning', 'notifications.account.warning',
               jsonb_build_object('actionId', $2::text), 'flatrimony://notifications')`,
      [viewer.id, action],
    );
    const appeal = en.appeal;
    await page.goto('/en/notifications');
    const row = page.getByTestId('inbox-list').getByRole('button').first();
    await expect(row).toContainText(appeal.action);
    await row.click();
    await expect(page.getByRole('heading', { level: 1, name: appeal.title })).toBeVisible();
    await page.getByTestId('appeal-send').click();
    await expect(page.getByText(appeal.tooShort)).toBeVisible();
    await page.getByTestId('appeal-message').fill('I never asked anyone for money.');
    await accessible(page);
    await page.getByTestId('appeal-send').click();
    await expect(page.getByText(appeal.sent)).toBeVisible();
    await page.goto('/en/notifications');
    await page.getByTestId('inbox-list').getByRole('button').first().click();
    await page.getByTestId('appeal-message').fill('Again');
    await page.getByTestId('appeal-send').click();
    await expect(page.getByText(appeal.already)).toBeVisible();
    const made = await query(
      'select count(*)::int as n from public.appeals where user_id = $1 and action_id = $2',
      [viewer.id, action],
    );
    expect(made.rows[0]!.n).toBe(1);
  });
});

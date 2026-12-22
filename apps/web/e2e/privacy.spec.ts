/**
 * Your data and account, and blocked members, on the website (T6.5; FR-PRIV-01..03; FR-CHAT-06)
 * against the real local stack: from Profile, request a copy of your data (preparing, then ready
 * with its download link), turn the analytics permission on and off again, the delete link to the
 * deletion page, and a blocked member unblocked after asking. Axe on each page.
 */
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import { accessible, cleanUp, member, query, shot, signedInMember } from './members';

const en = messages.en;
const pv = en.privacy;

test.afterAll(cleanUp);

test('privacy and blocked members on the web', async ({ page, baseURL }) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });

  await test.step('request your data: preparing, then ready with its link', async () => {
    await page.goto('/en/home');
    await page.getByTestId('account-privacy').click();
    await expect(page.getByRole('heading', { level: 1, name: pv.title })).toBeVisible();
    await page.getByTestId('export-request').click();
    await expect(page.getByTestId('privacy-export')).toContainText(pv.export.pending);
    const id = (await query('select id from private.data_exports where user_id = $1', [viewer.id]))
      .rows[0]!.id as string;
    // The worker's export.build (tested on its own): files in place, ready for 7 days.
    await query(
      `update private.data_exports set status = 'ready', ready_at = now(), expires_at = now() + interval '7 days',
         files = $2::jsonb where id = $1`,
      [id, JSON.stringify([{ path: `${viewer.id}/${id}/data.json`, kind: 'data' }])],
    );
    await query(
      `insert into storage.objects (bucket_id, name, metadata) values ('data-exports', $1, '{"mimetype":"application/json"}'::jsonb)`,
      [`${viewer.id}/${id}/data.json`],
    );
    await page.reload();
    await expect(page.getByTestId('export-file-0')).toContainText(pv.export.data);
    await expect(page.getByTestId('export-file-0')).toHaveAttribute('href', /data-exports/);
    await accessible(page);
    await shot(page, 'privacy');
  });

  await test.step('the analytics permission: on, then off again', async () => {
    const consent = page.getByTestId('consent-analytics');
    await consent.click();
    await expect(consent).toBeChecked();
    const on = await query(
      `select count(*)::int as n from public.consents where user_id = $1 and purpose = 'analytics' and withdrawn_at is null`,
      [viewer.id],
    );
    expect(on.rows[0]!.n).toBe(1);
    await consent.click();
    await expect(consent).not.toBeChecked();
  });

  await test.step('deleting the account opens the deletion page', async () => {
    await page.getByTestId('delete-start').click();
    await expect(page).toHaveURL(/\/en\/delete-account$/);
  });

  await test.step('blocked members: unblock after asking', async () => {
    const meera = await member('Meera');
    await query('insert into public.blocks (blocker_id, blocked_id) values ($1, $2)', [
      viewer.id,
      meera,
    ]);
    await page.goto('/en/home');
    await page.getByTestId('account-blocked').click();
    await expect(
      page.getByRole('heading', { level: 1, name: en.moderation.blocked.title }),
    ).toBeVisible();
    await expect(page.getByTestId('blocked-list')).toContainText('Meera');
    await accessible(page);
    await page.getByTestId(`unblock-${meera}`).click();
    await page.getByTestId('confirm-yes').click();
    await expect(page.getByText(en.moderation.blocked.empty)).toBeVisible();
    const left = await query('select count(*)::int as n from public.blocks where blocker_id = $1', [
      viewer.id,
    ]);
    expect(left.rows[0]!.n).toBe(0);
  });

  await test.step('my reports: where each one stands, never who', async () => {
    await page.goto('/en/profile/reports');
    await expect(page.getByText(en.moderation.reports.empty)).toBeVisible();
    const kabir = await member('Kabir');
    const file = (type: string, status: string, action: string | null) =>
      query(
        `insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason, status, action, resolved_at)
         values ($1, $2::public.report_target, gen_random_uuid(), $3, 'spam', $4::public.report_status,
                 $5, case when $4 in ('actioned', 'dismissed') then now() end)`,
        [viewer.id, type, kabir, status, action],
      );
    await file('user', 'open', null);
    await file('message', 'in_review', null);
    await file('listing', 'actioned', 'warn');
    await file('user', 'dismissed', null);
    await page.goto('/en/home');
    await page.getByTestId('account-reports').click();
    await expect(
      page.getByRole('heading', { level: 1, name: en.moderation.reports.title }),
    ).toBeVisible();
    const list = page.getByTestId('reports-list');
    await expect(list.getByRole('listitem')).toHaveCount(4);
    for (const s of ['open', 'in_review', 'action_taken', 'no_action'] as const)
      await expect(list).toContainText(en.moderation.reports.status[s]);
    await expect(list).not.toContainText('Kabir');
    await accessible(page);
  });
});

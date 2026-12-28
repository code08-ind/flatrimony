/**
 * Changing the email address, the Flatmate Passport and the Flat Biodata card on the website
 * (FR-AUTH-03, FR-PASS-05, 06, FR-BIO-10) against the real local stack: a code to both
 * addresses (from the dev email outbox), and the account is on the new address; a reference a past flatmate wrote shows on the member's own Passport and is
 * flagged as abusive (a report for moderators); the card preview loads and downloads. Axe on each
 * page.
 */
import type { APIRequestContext } from '@playwright/test';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import { API, accessible, cleanUp, member, query, shot, signedInMember } from './members';

const en = messages.en;
const ec = en.emailChange;

test.afterAll(cleanUp);

const latestCode = async (request: APIRequestContext, email: string): Promise<string | null> => {
  const res = await request.post(`${API}/dev/email-outbox/latest`, { data: { email } });
  return res.ok() ? (((await res.json()) as { otp?: string | null }).otp ?? null) : null;
};

test('change the email address with a code to both addresses', async ({ page, baseURL }) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  const email = (await query('select email from auth.users where id = $1', [viewer.id])).rows[0]!
    .email as string;
  const newEmail = `new-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const signInCode = await latestCode(page.request, email);

  await page.goto('/en/profile/privacy');
  const card = page.getByTestId('email-change');
  await expect(card.getByTestId('email-current')).toContainText(email);
  await accessible(page);

  await test.step('both codes are asked for', async () => {
    await card.getByTestId('email-change-start').click();
    await card.getByTestId('email-change-new').fill(email);
    await card.getByTestId('email-change-send').click();
    await expect(card).toContainText(ec.errors.same);
    await card.getByTestId('email-change-new').fill(newEmail);
    await card.getByTestId('email-change-send').click();
    await expect(card.getByTestId('email-change-new-code')).toBeVisible();
    await accessible(page);
  });

  await test.step('a wrong code changes nothing; both right ones change it', async () => {
    let old: string | null = null;
    await expect
      .poll(async () => {
        old = await latestCode(page.request, email);
        return old !== null && old !== signInCode;
      })
      .toBe(true);
    const fresh = (await latestCode(page.request, newEmail))!;
    await card.getByTestId('email-change-old-code').fill(old!);
    await card.getByTestId('email-change-new-code').fill(fresh === '000000' ? '111111' : '000000');
    await card.getByTestId('email-change-finish').click();
    await expect(card).toContainText(ec.errors.newCode);
    const now = async () =>
      (await query('select email from auth.users where id = $1', [viewer.id])).rows[0]!.email;
    expect(await now()).toBe(email);
    await card.getByTestId('email-change-new-code').fill(fresh);
    await card.getByTestId('email-change-finish').click();
    await expect(card).toContainText(ec.done.split('{email}')[0]!);
    await shot(page, 'email-changed');
    expect(await now()).toBe(newEmail);
    // Still signed in on this browser.
    await page.goto('/en/home');
    await expect(page.getByTestId('account-privacy')).toBeVisible();
    // On a new address now, so cleanUp (which goes by the old one) would miss it.
    await query('delete from auth.users where id = $1', [viewer.id]);
  });
});

test('the passport, a reference flagged, and the biodata card', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  const riya = await member('Riya');
  const stayId = (
    await query(
      `insert into public.stays (status, started_on, activated_at, ended_on)
       values ('ended', current_date - 60, now() - interval '60 days', current_date - 20) returning id`,
    )
  ).rows[0]!.id as string;
  await query(
    `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at, left_on) values
       ($1, $2, current_date - 60, now(), current_date - 20), ($1, $3, current_date - 60, now(), current_date - 20)`,
    [stayId, viewer.id, riya],
  );
  const roundId = (
    await query(
      `insert into public.review_rounds (stay_id, trigger, due_on, opened_at, reveal_at, revealed_at)
       values ($1, 'move_out', current_date - 20, now() - interval '20 days', now() - interval '6 days', now() - interval '6 days')
       returning id`,
      [stayId],
    )
  ).rows[0]!.id as string;
  await query(
    `insert into public.review_round_members (round_id, user_id, submitted_at) values ($1, $2, now()), ($1, $3, now())`,
    [roundId, viewer.id, riya],
  );
  const refId = (
    await query(
      `insert into public.flatmate_references (round_id, from_user, to_user, body, moderation_status)
       values ($1, $2, $3, 'Ritu threw loud parties every weekend and never cleaned.', 'approved') returning id`,
      [roundId, riya, viewer.id],
    )
  ).rows[0]!.id as string;

  await test.step('my passport: the reference, flagged as abusive', async () => {
    await page.goto('/en/home');
    await page.getByTestId('account-passport').click();
    await expect(page.getByRole('heading', { level: 1, name: en.passport.title })).toBeVisible();
    const item = page.getByTestId(`passport-item-${refId}`);
    await expect(item).toContainText('Ritu threw loud parties');
    await accessible(page);
    await item.getByTestId('passport-flag').click();
    await item.getByText(en.passport.reasonAbusive, { exact: true }).click();
    await item.getByTestId('passport-flag-details').fill('We never had a party.');
    await accessible(page);
    await shot(page, 'passport-flag');
    await item.getByTestId('passport-flag-send').click();
    await expect(item.getByTestId('passport-flagged')).toHaveText(en.passport.flagged);
    const report = await query(
      `select target_type::text, reason::text, details from public.reports where target_id = $1`,
      [refId],
    );
    expect(report.rows).toEqual([
      { target_type: 'reference', reason: 'harassment', details: 'We never had a party.' },
    ]);
  });

  await test.step('the flat biodata card: preview and download', async () => {
    await page.goto('/en/home');
    await page.getByTestId('account-biodata-card').click();
    const image = page.getByTestId('biodata-card-image');
    await expect(image).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(500);
    await expect(page.getByTestId('biodata-card-download')).toHaveAttribute(
      'download',
      'flat-biodata.png',
    );
    await accessible(page);
    await shot(page, 'biodata-card');
  });
});

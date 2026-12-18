/**
 * Changing the phone number, the Flatmate Passport and the Flat Biodata card on the website
 * (FR-AUTH-03, FR-PASS-05, 06, FR-BIO-10) against the real local stack: a code to the current
 * number, then one to the new number (the codes come from the dev SMS outbox), and the account is
 * on the new number; a reference a past flatmate wrote shows on the member's own Passport and is
 * flagged as abusive (a report for moderators); the card preview loads and downloads. Axe on each
 * page.
 */
import type { APIRequestContext } from '@playwright/test';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import { API, accessible, cleanUp, member, query, shot, signedInMember } from './members';

const en = messages.en;
const pc = en.phoneChange;

test.afterAll(cleanUp);

const latestCode = async (request: APIRequestContext, phone: string): Promise<string | null> => {
  const res = await request.post(`${API}/dev/sms-outbox/latest`, { data: { phone } });
  return res.ok() ? (((await res.json()) as { otp?: string | null }).otp ?? null) : null;
};

test('change the phone number with a code to both numbers', async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  const phone = `+${(await query('select phone from auth.users where id = $1', [viewer.id])).rows[0]!.phone as string}`;
  const newPhone = `+9194${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

  await page.goto('/en/profile/privacy');
  const card = page.getByTestId('phone-change');
  await expect(card.getByTestId('phone-current')).toContainText(phone.slice(-4));
  await accessible(page);

  await test.step('a code to the current number', async () => {
    const before = await latestCode(page.request, phone);
    await card.getByTestId('phone-change-start').click();
    // Signing in just sent a code to this number: Supabase asks to wait a little before another.
    await expect(async () => {
      await card.getByTestId('phone-change-send-old').click();
      await expect(card.getByTestId('phone-change-old-code')).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 90_000, intervals: [5_000] });
    let otp: string | null = null;
    await expect
      .poll(async () => {
        otp = await latestCode(page.request, phone);
        return otp !== null && otp !== before;
      })
      .toBe(true);
    await card.getByTestId('phone-change-old-code').fill(otp!);
    await card.getByTestId('phone-change-confirm-old').click();
    await expect(card.getByTestId('phone-change-new')).toBeVisible();
    await accessible(page);
  });

  await test.step('a code to the new number; then the account is on it', async () => {
    await card.getByTestId('phone-change-new').fill(newPhone.slice(3));
    await card.getByTestId('phone-change-send-new').click();
    await expect(card.getByTestId('phone-change-new-code')).toBeVisible();
    let otp: string | null = null;
    await expect
      .poll(async () => {
        otp = await latestCode(page.request, newPhone);
        return otp;
      })
      .toMatch(/^\d{6}$/);
    await card.getByTestId('phone-change-new-code').fill(otp!);
    await card.getByTestId('phone-change-finish').click();
    await expect(card).toContainText(pc.done.split('{phone}')[0]!);
    await shot(page, 'phone-changed');
    const users = await query('select phone from auth.users where id = $1', [viewer.id]);
    expect(users.rows[0]!.phone).toBe(newPhone.slice(1));
    // Still signed in on this browser.
    await page.goto('/en/home');
    await expect(page.getByTestId('account-privacy')).toBeVisible();
    // On a new number now, so cleanUp (which goes by the old one) would miss it.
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

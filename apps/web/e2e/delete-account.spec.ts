/**
 * Account deletion on the web (FR-PRIV-02; Google Play's data deletion page; T7.1), on the real
 * local stack: a member asks for deletion with a fresh phone code and confirms; the profile is
 * hidden at once (deleted_at) and a purge date is shown. A number without an account gets the
 * same "code sent" step, and no account is created for it.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const en = messages.en;
const random = () => `96${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const member = random();
const stranger = random();

async function db<T>(sql: string, params: unknown[]): Promise<T[]> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows as T[];
  } finally {
    await client.end();
  }
}

async function latestOtp(page: Page, phone: string): Promise<string> {
  let otp: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await page.request.post(`${API}/dev/sms-outbox/latest`, {
          data: { phone: `+91${phone}` },
        });
        otp = res.ok() ? ((await res.json()) as { otp?: string }).otp : undefined;
        return otp;
      },
      { message: 'OTP reached the dev outbox', timeout: 15_000 },
    )
    .toMatch(/^\d{6}$/);
  return otp!;
}

test.beforeAll(async () => {
  // A member with a profile, made directly (sign-up and onboarding are journey 1's job).
  await db(
    `with u as (
       insert into auth.users (instance_id, id, aud, role, phone, phone_confirmed_at, created_at,
         updated_at, confirmation_token, recovery_token, email_change_token_new, email_change,
         phone_change, phone_change_token, email_change_token_current, reauthentication_token,
         raw_app_meta_data, raw_user_meta_data)
       values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated',
         'authenticated', $1, now(), now(), now(), '', '', '', '', '', '', '', '',
         '{"provider":"phone","providers":["phone"]}', '{}')
       returning id)
     insert into public.profiles (id, display_name, intent) select id, 'Deletion test', 'need_room' from u`,
    [`91${member}`],
  );
});

test.afterAll(async () => {
  await db('delete from auth.users where phone = any($1)', [[`91${member}`, `91${stranger}`]]);
});

test('a member deletes their account with a fresh code', async ({ page }) => {
  await page.goto('/en/delete-account');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(en.privacy.delete.title);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);

  await page.getByLabel(en.auth.phone.label).fill(member);
  await page.getByTestId('delete-send-code').click();
  await expect(page.getByRole('heading', { name: en.privacy.delete.confirmTitle })).toBeVisible();
  await page.getByLabel(en.privacy.delete.code).fill(await latestOtp(page, member));

  await expect(page.getByTestId('delete-final')).toBeVisible();
  await page.getByTestId('delete-final').click();
  await expect(page.getByTestId('deletion-scheduled')).toBeVisible();

  const [row] = await db<{ deleted: boolean }>(
    `select p.deleted_at is not null as deleted from public.profiles p
       join auth.users u on u.id = p.id where u.phone = $1`,
    [`91${member}`],
  );
  expect(row?.deleted).toBe(true);
  // Signed out on this browser afterwards.
  expect((await page.context().cookies()).some((c) => c.name.endsWith('_rt'))).toBe(false);
});

test('a number without an account gets the same step, and no account is made', async ({ page }) => {
  await page.goto('/en/delete-account');
  await page.getByLabel(en.auth.phone.label).fill(stranger);
  await page.getByTestId('delete-send-code').click();
  await expect(page.getByRole('heading', { name: en.privacy.delete.confirmTitle })).toBeVisible();
  const users = await db('select 1 from auth.users where phone = $1', [`91${stranger}`]);
  expect(users).toHaveLength(0);
});

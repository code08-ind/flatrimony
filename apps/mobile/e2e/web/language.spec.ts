/**
 * Changing the language later (FR-AUTH-05) on the app's web build against the real local stack:
 * the Profile tab's language choice switches the app at once and saves it to the profile, which
 * notifications and emails use; it is still Hindi after a reload. "Hide my age" (FR-PRIV-04)
 * saves at once.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `language-${name}.png`) });
};

/** Supabase URL and anon key from the app's local config (pnpm dev:secrets). */
function supabaseConfig() {
  const env = Object.fromEntries(
    readFileSync(join(__dirname, '../../.env.local'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  );
  return { url: env.EXPO_PUBLIC_SUPABASE_URL!, anon: env.EXPO_PUBLIC_SUPABASE_ANON_KEY! };
}

const phone = `+9185${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function query(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

test.afterAll(async () => {
  // The member this run signed up (their rows cascade).
  await query('delete from auth.users where phone = $1', [phone.slice(1)]);
});

/** A signed-in member looking for a room who finished onboarding; returns the Supabase session. */
async function onboardedUser(page: Page): Promise<{ access_token: string; refresh_token: string }> {
  const sb = supabaseConfig();
  const auth = (path: string, data: object) =>
    page.request.post(`${sb.url}/auth/v1/${path}`, { headers: { apikey: sb.anon }, data });
  expect((await auth('otp', { phone })).ok()).toBe(true);
  const { otp } = (await (
    await page.request.post(`${API}/dev/sms-outbox/latest`, { data: { phone } })
  ).json()) as { otp: string };
  const sessionRes = await auth('verify', { type: 'sms', phone, token: otp });
  // Supabase limits code checks per IP; say so rather than fail later without a session.
  expect(
    sessionRes.ok(),
    `verify: ${sessionRes.status()} ${(await sessionRes.text()).slice(0, 200)}`,
  ).toBe(true);
  const session = (await sessionRes.json()) as {
    access_token: string;
    refresh_token: string;
  };
  const headers = {
    authorization: `Bearer ${session.access_token}`,
    'x-app-platform': 'web',
    'x-app-version': '0.1.0',
  };
  const writes: [string, 'post' | 'put', object][] = [
    [
      '/me/bootstrap',
      'post',
      {
        displayName: 'Ishita',
        dateOfBirth: '1999-01-01',
        intent: 'need_room',
        category: 'professional',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: 'e2e-language-web', platform: 'web', appVersion: '0.1.0' },
      },
    ],
    [
      '/me/preferences',
      'put',
      {
        budgetMinInr: 10000,
        budgetMaxInr: 20000,
        moveInFrom: '2026-12-01',
        moveInTo: '2026-12-31',
        leaseMonths: 11,
        flatmateGenderPref: 'any',
        areaIds: [1],
      },
    ],
    [
      '/me/lifestyle',
      'put',
      {
        bedtime: '23:00',
        wakeTime: '07:00',
        cleaning: 'daily',
        smoking: 'no',
        pets: 'ok',
        food: 'veg',
      },
    ],
  ];
  for (const [path, method, data] of writes) {
    const res = await page.request[method](`${API}/v1${path}`, { headers, data });
    // Say why a setup call failed (status and the start of the answer: no personal data in it).
    expect(res.ok(), `${path}: ${res.status()} ${(await res.text()).slice(0, 300)}`).toBe(true);
  }
  return session;
}

const savedLocale = async () =>
  (
    await query(
      'select p.locale from public.profiles p join auth.users u on u.id = p.id where u.phone = $1',
      [phone.slice(1)],
    )
  ).rows[0]!.locale as string;

test('Profile settings: the language switches and is kept; "Hide my age" saves', async ({
  page,
}) => {
  const session = await onboardedUser(page);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
    if (!localStorage.getItem('flatrimony.locale')) localStorage.setItem('flatrimony.locale', 'en');
  }, JSON.stringify(session));
  // A settled screen is quiet: an effect that runs on every render would ask again and again.
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'GET' && r.url().includes('/v1/')) asked.push(new URL(r.url()).pathname);
  });
  await page.goto('/profile');
  const row = page.getByTestId('language-row');
  await row.scrollIntoViewIfNeeded();
  await expect(row).toContainText(messages.en.language.title);
  await page.waitForTimeout(1_500);
  for (const path of new Set(asked))
    expect(asked.filter((p) => p === path).length, path).toBeLessThanOrEqual(5);
  expect(await savedLocale()).toBe('en');

  await row.getByRole('radio', { name: messages.en.language.hindi }).click();
  await expect(row).toContainText(messages.hi.language.title);
  await expect(row.getByRole('radio', { name: messages.hi.language.hindi })).toBeChecked();
  await expect.poll(savedLocale).toBe('hi');
  await shot(page, 'hindi');

  await page.reload();
  await expect(page.getByTestId('language-row')).toContainText(messages.hi.language.title);

  await page
    .getByTestId('language-row')
    .getByRole('radio', { name: messages.hi.language.english })
    .click();
  await expect(page.getByTestId('language-row')).toContainText(messages.en.language.title);
  await expect.poll(savedLocale).toBe('en');

  // "Hide my age" (FR-PRIV-04) saves at once, and back.
  const hidden = async () =>
    (
      await query(
        'select p.hide_age from public.profiles p join auth.users u on u.id = p.id where u.phone = $1',
        [phone.slice(1)],
      )
    ).rows[0]!.hide_age as boolean;
  await expect(page.getByTestId('hide-age')).toContainText(messages.en.profile.hideAge.title);
  expect(await hidden()).toBe(false);
  await page.getByTestId('hide-age-switch').click();
  await expect.poll(hidden).toBe(true);
  await page.getByTestId('hide-age').scrollIntoViewIfNeeded();
  await shot(page, 'hide-age');
  await page.getByTestId('hide-age-switch').click();
  await expect.poll(hidden).toBe(false);
});

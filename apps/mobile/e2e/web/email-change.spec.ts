/**
 * Changing the email address (FR-AUTH-03) on the app's web build against the real local stack
 * (Supabase Auth and the API's Send Email hook): a code to BOTH addresses; one is not enough.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const ec = messages.en.emailChange;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `email-change-${name}.png`) });
};
const newEmail = `new-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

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

const email = `e2e-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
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
  // The member this run signed up, by either address (their rows cascade).
  await query('delete from auth.users where email = any($1)', [[email, newEmail]]);
});

/** A signed-in member looking for a room who finished onboarding; returns the Supabase session. */
async function onboardedUser(page: Page): Promise<{ access_token: string; refresh_token: string }> {
  const sb = supabaseConfig();
  const auth = (path: string, data: object) =>
    page.request.post(`${sb.url}/auth/v1/${path}`, { headers: { apikey: sb.anon }, data });
  expect((await auth('otp', { email })).ok()).toBe(true);
  const { otp } = (await (
    await page.request.post(`${API}/dev/email-outbox/latest`, { data: { email } })
  ).json()) as { otp: string };
  const sessionRes = await auth('verify', { type: 'email', email, token: otp });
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
        displayName: 'Rohini',
        dateOfBirth: '1999-01-01',
        intent: 'need_room',
        category: 'professional',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: 'e2e-email-change-web', platform: 'web', appVersion: '0.1.0' },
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

const latestCode = async (page: Page, to: string) =>
  (await (
    await page.request.post(`${API}/dev/email-outbox/latest`, { data: { email: to } })
  ).json()) as {
    otp?: string | null;
  };

test('change the email address with a code to both addresses', async ({ page }) => {
  const session = await onboardedUser(page);
  await page.addInitScript((value) => {
    if (!sessionStorage.getItem('e2e-signed-in')) {
      localStorage.setItem('flatrimony.auth', value);
      sessionStorage.setItem('e2e-signed-in', '1');
    }
  }, JSON.stringify(session));
  await page.goto('/profile/privacy');
  const card = page.getByTestId('email-change');
  await expect(card).toContainText(ec.title);
  await expect(card).toContainText(email);
  const inUse = async () =>
    (await query('select email from auth.users where email = any($1)', [[email, newEmail]])).rows
      .map((r) => r.email as string)
      .join();

  await page.getByTestId('email-change-start').click();
  await page.getByTestId('email-change-new').fill(newEmail);
  await shot(page, 'new');
  await page.getByTestId('email-change-send').click();
  await expect(page.getByTestId('email-change-old-code')).toBeVisible();

  const fresh = (await latestCode(page, newEmail)).otp!;
  const old = (await latestCode(page, email)).otp!;
  await page.getByTestId('email-change-old-code').fill(old === '000000' ? '111111' : '000000');
  await page.getByTestId('email-change-new-code').fill(fresh);
  await page.getByTestId('email-change-finish').click();
  await expect(card).toContainText(ec.errors.oldCode);
  expect(await inUse()).toBe(email);

  await page.getByTestId('email-change-old-code').fill(old);
  await page.getByTestId('email-change-finish').click();
  await expect(card).toContainText(ec.done.split('{email}')[0]!);
  await shot(page, 'done');
  expect(await inUse()).toBe(newEmail);
});

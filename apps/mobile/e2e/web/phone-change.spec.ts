/**
 * Changing the phone number (FR-AUTH-03) on the app's web build against the real local stack
 * (Supabase Auth and the API's Send SMS hook): a code to BOTH numbers. Asking Auth for the change
 * without confirming the current number first is refused by the hook (no code is sent); the full
 * flow (code to the current number, then to the new one) changes the number the member signs in with.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const pc = messages.en.phoneChange;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `phone-change-${name}.png`) });
};
const newPhone = `+9188${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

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

const phone = `+9187${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
  // The member this run signed up, by either number (their rows cascade).
  await query('delete from auth.users where phone = any($1)', [
    [phone.slice(1), newPhone.slice(1)],
  ]);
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
        displayName: 'Rohini',
        dateOfBirth: '1999-01-01',
        intent: 'need_room',
        category: 'professional',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: 'e2e-phone-change-web', platform: 'web', appVersion: '0.1.0' },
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
    await page.request.post(`${API}/dev/sms-outbox/latest`, { data: { phone: to } })
  ).json()) as {
    otp?: string | null;
  };

test('change the phone number with a code to the current number, then to the new one', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const session = await onboardedUser(page);
  const sb = supabaseConfig();

  await test.step('asking Auth directly, without confirming the current number, sends nothing', async () => {
    const res = await page.request.put(`${sb.url}/auth/v1/user`, {
      headers: { apikey: sb.anon, authorization: `Bearer ${session.access_token}` },
      data: { phone: newPhone },
    });
    expect(res.ok()).toBe(false);
    expect((await latestCode(page, newPhone)).otp ?? null).toBeNull();
  });

  await page.addInitScript((value) => {
    if (!sessionStorage.getItem('e2e-signed-in')) {
      localStorage.setItem('flatrimony.auth', value);
      sessionStorage.setItem('e2e-signed-in', '1');
    }
  }, JSON.stringify(session));
  await page.goto('/profile/privacy');
  const card = page.getByTestId('phone-change');
  await expect(card).toContainText(pc.title);

  await test.step('a code to the current number', async () => {
    await page.getByTestId('phone-change-start').click();
    // The sign-up code went out seconds ago: wait out the 30-second resend interval.
    await page.waitForTimeout(31_000);
    await page.getByTestId('phone-change-send-old').click();
    await expect(page.getByTestId('phone-change-old-code')).toBeVisible();
    const { otp } = await latestCode(page, phone);
    await page.getByTestId('phone-change-old-code').fill(otp!);
    await page.getByTestId('phone-change-confirm-old').click();
    await expect(page.getByTestId('phone-change-new')).toBeVisible();
  });

  await test.step('a code to the new number changes it', async () => {
    await page.getByTestId('phone-change-new').fill(newPhone.slice(3));
    await shot(page, 'new');
    await page.getByTestId('phone-change-send-new').click();
    await expect(page.getByTestId('phone-change-new-code')).toBeVisible();
    const { otp } = await latestCode(page, newPhone);
    expect(otp).toMatch(/^\d{6}$/);
    await page.getByTestId('phone-change-new-code').fill(otp!);
    await page.getByTestId('phone-change-finish').click();
    await expect(card).toContainText(pc.done.split('{phone}')[0]!);
    await shot(page, 'done');
    const users = await query('select phone from auth.users where phone = any($1)', [
      [phone.slice(1), newPhone.slice(1)],
    ]);
    expect(users.rows.map((r) => r.phone)).toEqual([newPhone.slice(1)]);
  });
});

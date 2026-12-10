/**
 * Signing out (FR-AUTH-04; docs/05 §2 Logout) on the app's web build against the real local stack:
 * "Sign out" ends this session only (the member's other session stays); "Sign out of all devices",
 * after a confirmation, ends every session and stops pushes to every phone.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const so = messages.en.signOut;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `sign-out-${name}.png`) });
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

const phone = `+9184${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
        displayName: 'Kavya',
        dateOfBirth: '1999-01-01',
        intent: 'need_room',
        category: 'professional',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: 'e2e-signout-web', platform: 'web', appVersion: '0.1.0' },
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

/** A second session for the same member, as from another phone (a new code). */
async function anotherSession(page: Page) {
  const sb = supabaseConfig();
  const auth = (path: string, data: object) =>
    page.request.post(`${sb.url}/auth/v1/${path}`, { headers: { apikey: sb.anon }, data });
  // Wait out the 30-second per-number resend interval (auth.sms.max_frequency).
  await page.waitForTimeout(31_000);
  expect((await auth('otp', { phone })).ok()).toBe(true);
  const { otp } = (await (
    await page.request.post(`${API}/dev/sms-outbox/latest`, { data: { phone } })
  ).json()) as { otp: string };
  const res = await auth('verify', { type: 'sms', phone, token: otp });
  expect(res.ok(), `verify: ${res.status()}`).toBe(true);
  return (await res.json()) as { access_token: string; refresh_token: string };
}

const sessions = async (userId: string) =>
  (await query('select count(*)::int as n from auth.sessions where user_id = $1', [userId]))
    .rows[0]!.n as number;

test('sign out of this device, then of all devices', async ({ page, context }) => {
  test.setTimeout(150_000);
  const first = await onboardedUser(page);
  const second = await anotherSession(page);
  const userId = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  // Two phones getting this member's pushes.
  for (const [token, deviceId] of [
    [first.access_token, 'e2e-signout-phone-a'],
    [second.access_token, 'e2e-signout-phone-b'],
  ] as const) {
    const res = await page.request.put(`${API}/v1/devices/current`, {
      headers: {
        authorization: `Bearer ${token}`,
        'x-app-platform': 'web',
        'x-app-version': '0.1.0',
      },
      data: {
        deviceId,
        platform: 'android',
        appVersion: '0.1.0',
        pushToken: `ExponentPushToken[${deviceId}-${Date.now()}]`,
      },
    });
    expect(res.status()).toBe(204);
  }
  expect(await sessions(userId)).toBe(2);

  await test.step('"Sign out": this session ends, the other phone stays signed in', async () => {
    await context.addInitScript((value) => {
      if (!sessionStorage.getItem('e2e-signed-in')) {
        localStorage.setItem('flatrimony.auth', value);
        sessionStorage.setItem('e2e-signed-in', '1');
      }
    }, JSON.stringify(first));
    await page.goto('/profile');
    await page.getByTestId('sign-out-device').click();
    await expect(page).toHaveURL(/\/welcome$/, { timeout: 15_000 });
    expect(await sessions(userId)).toBe(1);
  });

  await test.step('"Sign out of all devices": confirmed, every session ends, no pushes', async () => {
    await page.evaluate((value) => {
      localStorage.setItem('flatrimony.auth', value);
    }, JSON.stringify(second));
    await page.goto('/profile');
    await expect(page.getByTestId('sign-out')).toContainText(so.title);
    await page.getByTestId('sign-out').scrollIntoViewIfNeeded();
    await shot(page, 'profile');
    // Cancelling the confirmation changes nothing.
    page.once('dialog', (d) => void d.dismiss());
    await page.getByTestId('sign-out-all').click();
    await expect(page.getByTestId('sign-out-all')).toBeEnabled();
    expect(await sessions(userId)).toBe(1);
    page.once('dialog', (d) => {
      expect(d.message()).toContain(so.allConfirmTitle);
      void d.accept();
    });
    await page.getByTestId('sign-out-all').click();
    await expect(page).toHaveURL(/\/welcome$/, { timeout: 15_000 });
    expect(await sessions(userId)).toBe(0);
    const pushes = await query(
      'select count(*)::int as n from public.devices where user_id = $1 and push_token is not null',
      [userId],
    );
    expect(pushes.rows[0]!.n).toBe(0);
  });
});

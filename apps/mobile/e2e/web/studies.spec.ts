/**
 * A student's college and course end (FR-BIO-09) on the app's web build against the real local
 * stack: Profile → Basics shows "Your studies" only to students; a wrong month is refused before
 * saving; a saved college and course end show on the Flat Biodata summary.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const b = messages.en.profile.basics;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `studies-${name}.png`) });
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

const phone = `+9186${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
        displayName: 'Aarav',
        dateOfBirth: '1999-01-01',
        intent: 'need_room',
        category: 'student',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: 'e2e-studies-web', platform: 'web', appVersion: '0.1.0' },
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

test('a student adds the college and when the course ends', async ({ page }) => {
  const session = await onboardedUser(page);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  await page.goto('/profile/edit-basics');
  const studies = page.getByTestId('studies');
  await expect(studies).toContainText(b.studies);

  await page.getByTestId('college-name').fill('E2E Test College');
  await page.getByTestId('course-end-month').fill('13');
  await page.getByTestId('course-end-year').fill('2028');
  await expect(studies).toContainText(b.courseEndInvalid);
  await expect(page.getByTestId('save')).toBeDisabled();

  await page.getByTestId('course-end-month').fill('6');
  await expect(studies).not.toContainText(b.courseEndInvalid);
  await studies.scrollIntoViewIfNeeded();
  await shot(page, 'edit');
  await page.getByTestId('save').click();
  await expect
    .poll(async () => {
      const r = await query(
        `select p.college_name, p.course_end_date::text as course_end
           from public.profiles p join auth.users u on u.id = p.id where u.phone = $1`,
        [phone.slice(1)],
      );
      return r.rows[0];
    })
    .toEqual({ college_name: 'E2E Test College', course_end: '2028-06-30' });

  await page.goto('/profile/biodata');
  await expect(page.getByTestId('biodata-studies')).toContainText('E2E Test College');
  await expect(page.getByTestId('biodata-studies')).toContainText('2028');
  await shot(page, 'biodata');
});

/**
 * Journey 3 (docs/03 §8.2: swipe right on both sides → match → DigiLocker → first message), in one
 * go on the app's web build against the real local stack. Asha has already liked the viewer; the
 * viewer likes her back in the people deck ("It's a Rishta!"), verifies with DigiLocker (the API's
 * mock provider) straight from the match, and sends the first message in their chat.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const d = messages.en.discover;
const en = messages.en;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `journey-3-${name}.png`) });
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

const phone = `+9187${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const made: string[] = [];

/** Statements in one transaction with triggers off (test data without photos or identity records). */
async function seed(statements: [string, unknown[]][]) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('set local session_replication_role = replica');
    for (const [text, values] of statements) await client.query(text, values);
    await client.query('commit');
  } finally {
    await client.end();
  }
}

async function query(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

/** Another member, DigiLocker-verified, in area 1 with the viewer's budget and dates. */
async function member(name: string, intent = 'need_room') {
  const id = randomUUID();
  made.push(id);
  const tel = `9190${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  await seed([
    [
      `insert into auth.users (id, aud, role, phone) values ($1, 'authenticated', 'authenticated', $2)`,
      [id, tel],
    ],
    [
      `insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender, date_of_birth)
       values ($1, $2, $3::public.user_intent, true, 'female', '1998-08-15')`,
      [id, name, intent],
    ],
    [
      `insert into public.preferences (user_id, budget_min_inr, budget_max_inr, move_in_from, move_in_to)
       values ($1, 10000, 20000, '2026-12-01', '2026-12-31')`,
      [id],
    ],
    [
      `insert into public.lifestyle (user_id, bedtime, wake_time, cleaning, smoking, pets, food)
       values ($1, '23:00', '07:00', 'daily', 'no', 'ok', 'veg')`,
      [id],
    ],
    [`insert into public.preference_areas (user_id, area_id) values ($1, 1)`, [id]],
  ]);
  return id;
}

test.afterAll(async () => {
  // Rooms first (their owners' rows go with the users), then every user this run made.
  await query('update public.listings set deleted_at = now() where owner_id = any($1::uuid[])', [
    made,
  ]);
  await query('delete from public.listings where owner_id = any($1::uuid[])', [made]);
  await query('delete from auth.users where id = any($1::uuid[]) or phone = $2', [
    made,
    phone.slice(1),
  ]);
});

/** A signed-in member looking for a room who finished onboarding; returns the Supabase session. */
async function onboardedUser(page: Page): Promise<{ access_token: string }> {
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
        displayName: 'Ritu',
        dateOfBirth: '1999-01-01',
        intent: 'need_room',
        category: 'professional',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: 'e2e-journey-3', platform: 'web', appVersion: '0.1.0' },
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

/** Completes the mock DigiLocker consent page that the app opened in a new tab. */
async function consent(tab: Page, name: string) {
  await tab.waitForLoadState();
  await expect(tab.getByRole('heading', { name: 'DigiLocker (test)' })).toBeVisible();
  await tab.getByLabel('Name on the documents').fill(name);
  await tab.getByLabel('Date of birth').fill('1998-08-15');
  await tab.getByLabel('Gender').selectOption('female');
  await tab.getByRole('button', { name: 'Allow' }).click();
  await expect(tab.getByRole('heading', { name: 'Done' })).toBeVisible();
  await tab.close();
}

test('journey 3: like back → match → verify with DigiLocker → first message', async ({
  page,
  context,
}) => {
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  const asha = await member('Asha');
  await query(`insert into public.swipes (swiper_id, target_id, action) values ($1, $2, 'like')`, [
    asha,
    viewer,
  ]);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));

  let matchId = '';
  await test.step('people deck: like Asha back → It’s a Rishta!', async () => {
    await page.goto('/');
    await page.getByRole('radio', { name: d.views.people }).click();
    await expect(page.getByTestId(`deck-card-${asha}`)).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('deck-like').click();
    await expect(page.getByTestId('match-sheet')).toContainText('Rishta!');
    await shot(page, 'match');
    const m = await query(
      'select id from public.matches where user_a = least($1::uuid, $2::uuid) and user_b = greatest($1::uuid, $2::uuid)',
      [viewer, asha],
    );
    matchId = m.rows[0]!.id as string;
  });

  await test.step('verify with DigiLocker from the match', async () => {
    await page.getByTestId('match-verify').click();
    await expect(page.getByRole('heading', { name: en.verification.gate.title })).toBeVisible();
    const [tab] = await Promise.all([
      context.waitForEvent('page'),
      page.getByTestId('verify-start').click(),
    ]);
    await consent(tab, 'RITU SHARMA');
    await expect(page.getByRole('heading', { name: en.verification.verified.title })).toBeVisible();
    const me = await query('select is_identity_verified from public.profiles where id = $1', [
      viewer,
    ]);
    expect(me.rows[0]!.is_identity_verified).toBe(true);
  });

  await test.step('the first message', async () => {
    await page.getByTestId('verify-start-chatting').click();
    await expect(page).toHaveURL(/\/rishtas$/);
    await page.goto(`/chat/${matchId}`);
    await expect(page.getByTestId('chat-header')).toContainText('Asha');
    await page.getByTestId('chat-input').fill('Hi Asha! When can we talk about the flat?');
    await page.getByTestId('chat-send').click();
    await expect(page.getByText('Hi Asha! When can we talk about the flat?')).toBeVisible();
    await shot(page, 'first-message');
    // The bubble shows at once while it sends: wait for the message to be stored.
    await expect
      .poll(
        async () =>
          (
            await query(`select body from public.messages where match_id = $1 and sender_id = $2`, [
              matchId,
              viewer,
            ])
          ).rows,
        { timeout: 15_000 },
      )
      .toEqual([{ body: 'Hi Asha! When can we talk about the flat?' }]);
    const status = await query('select status from public.matches where id = $1', [matchId]);
    expect(status.rows[0]!.status).toBe('chatting');
  });
});

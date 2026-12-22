/**
 * Report, block and unmatch (T5.8; FR-CHAT-06, 07; docs/06 §8.9) on the app's web build against
 * the real local stack: the chat header's menu, a harassment report (112 shown) that also blocks,
 * the chat gone and the match closed, unmatching another chat, and unblocking from Profile.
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
const md = messages.en.moderation;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `moderation-${name}.png`) });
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

const phone = `+9189${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
        device: { deviceId: 'e2e-moderation-web', platform: 'web', appVersion: '0.1.0' },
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

async function matchWith(viewer: string, other: string): Promise<string> {
  const [a, b] = viewer < other ? [viewer, other] : [other, viewer];
  const res = await query(
    `insert into public.matches (user_a, user_b, kind, score, breakdown)
     values ($1, $2, 'person', 86, $3::jsonb) returning id`,
    [
      a,
      b,
      JSON.stringify({
        score: 86,
        agreements: [{ attribute: 'bedtime', similarity: 1 }],
        perAttribute: { bedtime: 1 },
        youId: viewer,
      }),
    ],
  );
  return res.rows[0].id as string;
}

test('report and block, unmatch, unblock', async ({ page }) => {
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  await seed([
    [
      `update public.profiles set is_identity_verified = true, verified_gender = 'female' where id = $1`,
      [viewer],
    ],
  ]);
  const rohan = await member('Rohan');
  const dev = await member('Dev');
  const withRohan = await matchWith(viewer, rohan);
  const withDev = await matchWith(viewer, dev);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  // Confirmations are the browser's dialog on web.
  page.on('dialog', (d) => void d.accept());

  await test.step('report Rohan for harassment (112 shown) and block him too', async () => {
    await page.goto(`/chat/${withRohan}`);
    await page.getByTestId('chat-more').click();
    await expect(page.getByTestId('chat-actions')).toBeVisible();
    await shot(page, 'menu');
    await page.getByTestId('chat-report').click();
    await page.getByTestId('report-send').click();
    await expect(page.getByText(md.pickReason)).toBeVisible();
    await page.getByTestId('reason-harassment').click();
    await expect(page.getByText(md.danger)).toBeVisible();
    await page.getByTestId('report-details').fill('Keeps messaging at night');
    await shot(page, 'report');
    await page.getByTestId('report-send').click();
    await expect(page.getByText(md.sent)).toBeVisible();
    await expect(page).toHaveURL(/\/rishtas$/, { timeout: 10_000 });
    const report = await query(
      `select reason, priority, match_id, details from public.reports where reporter_id = $1`,
      [viewer],
    );
    expect(report.rows).toEqual([
      {
        reason: 'harassment',
        priority: 1,
        match_id: withRohan,
        details: 'Keeps messaging at night',
      },
    ]);
    const m = await query(`select status, closed_reason from public.matches where id = $1`, [
      withRohan,
    ]);
    expect(m.rows[0]).toEqual({ status: 'closed', closed_reason: 'blocked' });
  });

  await test.step('unmatch Dev: the chat ends for both', async () => {
    await page.goto(`/chat/${withDev}`);
    await page.getByTestId('chat-more').click();
    await page.getByTestId('chat-unmatch').click();
    await expect(page).toHaveURL(/\/rishtas$/, { timeout: 10_000 });
    const m = await query(`select status, closed_reason from public.matches where id = $1`, [
      withDev,
    ]);
    expect(m.rows[0]).toEqual({ status: 'closed', closed_reason: 'unmatched' });
  });

  await test.step('Profile → Your reports: where they stand', async () => {
    await page.goto('/profile');
    await page.getByTestId('reports-row').click();
    await expect(page.getByTestId('reports-list')).toContainText(md.reports.status.open);
    await expect(page.getByTestId('reports-list')).not.toContainText('Rohan');
    await shot(page, 'reports');
  });

  await test.step('Profile → Blocked members: unblock Rohan', async () => {
    await page.goto('/profile/blocked');
    await expect(page.getByTestId('blocked-list')).toContainText('Rohan');
    await shot(page, 'blocked');
    await page.getByTestId(`unblock-${rohan}`).click();
    await expect(page.getByText(md.blocked.empty)).toBeVisible();
    const left = await query(`select count(*)::int as n from public.blocks where blocker_id = $1`, [
      viewer,
    ]);
    expect(left.rows[0]!.n).toBe(0);
  });
});

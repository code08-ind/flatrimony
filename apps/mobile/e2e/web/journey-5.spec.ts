/**
 * Journey 5 (docs/03 §8.2: report and block a user → hidden from each other; FR-CHAT-06) on the
 * app's web build against the real local stack. Before: each is in the other's people deck and
 * they have a chat. The viewer reports Rohan from the chat header and blocks him too. After: the
 * chat is closed for both, neither appears in the other's deck, and each other's profile is gone.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const md = messages.en.moderation;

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
        device: { deviceId: 'e2e-journey-5', platform: 'web', appVersion: '0.1.0' },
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

/**
 * Another member who signs up through the real OTP flow and onboards through the API (so the
 * test can also act as them); DigiLocker-verified with `gender` in the database afterwards.
 */
async function signedUp(
  page: Page,
  name: string,
  gender: 'female' | 'male',
  intent: 'need_room' | 'have_room' = 'need_room',
): Promise<{ id: string; headers: Record<string, string> }> {
  const sb = supabaseConfig();
  const tel = `+9184${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const auth = (path: string, data: object) =>
    page.request.post(`${sb.url}/auth/v1/${path}`, { headers: { apikey: sb.anon }, data });
  expect((await auth('otp', { phone: tel })).ok()).toBe(true);
  const { otp } = (await (
    await page.request.post(`${API}/dev/sms-outbox/latest`, { data: { phone: tel } })
  ).json()) as { otp: string };
  const sRes = await auth('verify', { type: 'sms', phone: tel, token: otp });
  // Supabase limits code checks per IP; say so rather than fail later without a session.
  expect(sRes.ok(), `verify: ${sRes.status()} ${(await sRes.text()).slice(0, 200)}`).toBe(true);
  const s = (await sRes.json()) as {
    access_token: string;
    user: { id: string };
  };
  made.push(s.user.id);
  const headers = {
    authorization: `Bearer ${s.access_token}`,
    'x-app-platform': 'web',
    'x-app-version': '0.1.0',
  };
  const writes: [string, 'post' | 'put', object][] = [
    [
      '/me/bootstrap',
      'post',
      {
        displayName: name,
        dateOfBirth: '1998-08-15',
        intent,
        category: 'professional',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: `e2e-${name}-${s.user.id}`, platform: 'web', appVersion: '0.1.0' },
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
  await seed([
    [
      `update public.profiles set is_identity_verified = true, verified_gender = $2::public.verified_gender where id = $1`,
      [s.user.id, gender],
    ],
  ]);
  return { id: s.user.id, headers };
}

/** Who a member's people deck shows (all of it), through the API. */
async function peopleIn(page: Page, headers: Record<string, string>): Promise<string[]> {
  const res = await page.request.get(`${API}/v1/discover/deck?mode=people&limit=50`, { headers });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { data: { person: { id: string } }[] }).data.map(
    (c) => c.person.id,
  );
}

test('journey 5: report and block → hidden from each other', async ({ page }) => {
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  await seed([
    [
      `update public.profiles set is_identity_verified = true, verified_gender = 'female' where id = $1`,
      [viewer],
    ],
  ]);
  const { id: rohan, headers: rohanApi } = await signedUp(page, 'Rohan', 'male');
  const [a, b] = viewer < rohan ? [viewer, rohan] : [rohan, viewer];
  const matchId = (
    await query(
      `insert into public.matches (user_a, user_b, kind, score, breakdown, status)
       values ($1, $2, 'person', 84, $3::jsonb, 'chatting') returning id`,
      [
        a,
        b,
        JSON.stringify({
          score: 84,
          agreements: [{ attribute: 'bedtime', similarity: 1 }],
          perAttribute: { bedtime: 1 },
          youId: viewer,
        }),
      ],
    )
  ).rows[0]!.id as string;
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  page.on('dialog', (d) => void d.accept());
  const viewerApi = {
    authorization: `Bearer ${session.access_token}`,
    'x-app-platform': 'web',
    'x-app-version': '0.1.0',
  };

  await test.step('before: each can see the other', async () => {
    // A match is not in the deck; their profiles are visible to each other.
    expect(
      (await page.request.get(`${API}/v1/profiles/${rohan}`, { headers: viewerApi })).status(),
    ).toBe(200);
    expect(
      (await page.request.get(`${API}/v1/profiles/${viewer}`, { headers: rohanApi })).status(),
    ).toBe(200);
    expect(
      (await page.request.get(`${API}/v1/matches/${matchId}`, { headers: rohanApi })).status(),
    ).toBe(200);
  });

  await test.step('report Rohan from the chat header, and block him too', async () => {
    await page.goto(`/chat/${matchId}`);
    await page.getByTestId('chat-more').click();
    await page.getByTestId('chat-report').click();
    await page.getByTestId('reason-harassment').click();
    await expect(page.getByText(md.danger)).toBeVisible();
    await page.getByTestId('report-send').click();
    await expect(page.getByText(md.sent)).toBeVisible();
    await expect(page).toHaveURL(/\/rishtas$/, { timeout: 10_000 });
  });

  await test.step('after: hidden from each other everywhere', async () => {
    // The chat: gone for both.
    expect(
      (await page.request.get(`${API}/v1/matches/${matchId}`, { headers: viewerApi })).status(),
    ).toBe(404);
    expect(
      (await page.request.get(`${API}/v1/matches/${matchId}`, { headers: rohanApi })).status(),
    ).toBe(404);
    // Profiles: gone both ways.
    expect(
      (await page.request.get(`${API}/v1/profiles/${rohan}`, { headers: viewerApi })).status(),
    ).toBe(404);
    expect(
      (await page.request.get(`${API}/v1/profiles/${viewer}`, { headers: rohanApi })).status(),
    ).toBe(404);
    // Decks: neither shows the other, even with the match gone.
    await query('delete from public.matches where id = $1', [matchId]);
    expect(await peopleIn(page, viewerApi)).not.toContain(rohan);
    expect(await peopleIn(page, rohanApi)).not.toContain(viewer);
    // The report is in the safety queue.
    const r = await query('select reason, priority from public.reports where reporter_id = $1', [
      viewer,
    ]);
    expect(r.rows).toEqual([{ reason: 'harassment', priority: 1 }]);
    // Rohan is told nothing.
    const told = await query(
      'select count(*)::int as n from public.notifications where user_id = $1',
      [rohan],
    );
    expect(told.rows[0]!.n).toBe(0);
  });
});

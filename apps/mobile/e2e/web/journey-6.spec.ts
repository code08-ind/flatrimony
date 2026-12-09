/**
 * Journey 6 (docs/03 §8.2; FR-SAFE-04: women-only members are never shown to anyone whose
 * DigiLocker gender is not female) on the app's web build and the API against the real local
 * stack. A male-verified viewer's people and rooms decks and the list never show Priya (women-only)
 * or her room, and her profile is 404; Asha (not women-only) shows. A female-verified member does
 * see Priya (the control).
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
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `journey-6-${name}.png`) });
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

/** A live room of `owner` in area 1. */
async function room(owner: string, gender = 'any') {
  const id = randomUUID();
  await seed([
    [
      `insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type, furnishing,
         available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr,
         published_at, last_confirmed_at, expires_at)
       values ($1, $2, 'active', 'Sunny room near Cyber Hub', 1,
         extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
         '2026-12-15', 3, 2, 18000, 36000, now(), now(), now() + interval '7 days')`,
      [id, owner],
    ],
    [
      `insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule, pets_allowed, smoking_allowed, gender_rule)
       values ($1, true, 'any', 'allowed', true, true, $2::public.gender_preference)`,
      [id, gender],
    ],
    [`insert into public.listing_costs (listing_id, maintenance_inr) values ($1, 1500)`, [id]],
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
        device: { deviceId: 'e2e-journey-6', platform: 'web', appVersion: '0.1.0' },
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

/** Who owns the rooms in a member's rooms deck, through the API. */
async function roomOwnersIn(page: Page, headers: Record<string, string>): Promise<string[]> {
  const res = await page.request.get(`${API}/v1/discover/deck?mode=rooms&limit=50`, { headers });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { data: { person: { id: string } }[] }).data.map(
    (c) => c.person.id,
  );
}

test('journey 6: a male-verified account never sees a women-only member', async ({ page }) => {
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  await seed([
    [
      `update public.profiles set is_identity_verified = true, verified_gender = 'male' where id = $1`,
      [viewer],
    ],
  ]);
  // Priya looks for a room and Nidhi has one; both are women-only members.
  const priya = await member('Priya');
  const nidhi = await member('Nidhi', 'have_room');
  await seed([
    [
      `update public.profiles set category = 'women_only' where id = any($1::uuid[])`,
      [[priya, nidhi]],
    ],
  ]);
  await room(nidhi);
  const asha = await member('Asha');
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  const viewerApi = {
    authorization: `Bearer ${session.access_token}`,
    'x-app-platform': 'web',
    'x-app-version': '0.1.0',
  };

  await test.step('the API: never in his decks; their profiles are 404', async () => {
    const people = await peopleIn(page, viewerApi);
    expect(people).toContain(asha);
    expect(people).not.toContain(priya);
    expect(await roomOwnersIn(page, viewerApi)).not.toContain(nidhi);
    for (const id of [priya, nidhi])
      expect(
        (await page.request.get(`${API}/v1/profiles/${id}`, { headers: viewerApi })).status(),
      ).toBe(404);
  });

  await test.step('the app: the people list shows Asha, never Priya', async () => {
    await page.goto('/');
    await page.getByRole('radio', { name: d.views.people }).click();
    await page.getByRole('radio', { name: d.views.list }).click();
    const list = page.getByTestId('discover-list');
    await expect(list).toContainText('Asha', { timeout: 30_000 });
    await expect(list).not.toContainText('Priya');
    await shot(page, 'list');
    await page.goto(`/profiles/${priya}`);
    await expect(page.getByText('Priya')).toHaveCount(0);
  });

  await test.step('the control: a woman verified by DigiLocker does see them', async () => {
    const { headers: kavyaApi } = await signedUp(page, 'Kavya', 'female');
    expect(await peopleIn(page, kavyaApi)).toContain(priya);
    expect(await roomOwnersIn(page, kavyaApi)).toContain(nidhi);
  });
});

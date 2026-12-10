/**
 * Discover (T4.6; FR-DISC-01, 04, 05, 06, 11, 12) on the app's web build against the real local
 * stack: the rooms deck (a card with match %, all-in cost and shared habits; a locked women-only
 * room), passing with the button, the empty deck with its hints, the people deck, a profile with
 * its Rishta report, a mutual like ending in "It's a Rishta!", and the list.
 *
 * The viewer signs in and onboards through the API; the other members and the rooms are written
 * straight into the database (triggers off for that transaction), as the API's integration tests
 * do. Every run removes what it made.
 */
import { randomBytes, randomUUID } from 'node:crypto';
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
  await page.screenshot({ path: join(shots, `discover-${name}.png`) });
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

const phone = `+9191${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
        device: { deviceId: 'e2e-discover', platform: 'web', appVersion: '0.1.0' },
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

test('discover: deck, a locked room, hints, a profile, a match and the list', async ({ page }) => {
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  const owner = await member('Meera', 'have_room');
  await room(owner);
  const lockedOwner = await member('Neha', 'have_room');
  await room(lockedOwner, 'female_only');
  const asha = await member('Asha');
  // Asha speaks Hindi and English and confirmed a work email (her Passport badge, FR-PASS-01).
  const workEmail = randomUUID();
  await seed([
    [
      `insert into public.verifications (id, user_id, type, provider, status, started_at, completed_at)
       values ($1, $2, 'work_email', 'internal_email', 'verified', now(), now())`,
      [workEmail, asha],
    ],
    [
      `insert into private.email_verifications
         (verification_id, user_id, type, email_domain, token_hash, address_hash, expires_at, consumed_at)
       values ($1, $2, 'work_email', 'example.com', $3, $4, now() + interval '1 day', now())`,
      [workEmail, asha, randomBytes(32), randomBytes(32)],
    ],
    [
      `update public.profiles set languages = '{hi,en}', has_work_badge = true where id = $1`,
      [asha],
    ],
  ]);
  // Asha already liked the viewer: liking her back makes a match.
  await query(`insert into public.swipes (swiper_id, target_id, action) values ($1, $2, 'like')`, [
    asha,
    viewer,
  ]);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));

  await test.step('the rooms deck shows a room card', async () => {
    await page.goto('/');
    const card = page
      .getByTestId(`deck-card-${owner}`)
      .or(page.getByTestId(`deck-card-${lockedOwner}`));
    await expect(card.first()).toBeVisible();
    await expect(card.first()).toContainText('% match');
    await expect(card.first()).toContainText('all-in');
    await shot(page, 'deck');
  });

  await test.step('the list view shows the same cards', async () => {
    await page.getByRole('radio', { name: d.views.list }).click();
    const list = page.getByTestId('discover-list');
    await expect(list).toBeVisible();
    await expect(list.getByTestId(`deck-card-${owner}`)).toBeVisible();
    await expect(list.getByTestId(`deck-card-${lockedOwner}`)).toBeVisible();
    await page.getByRole('radio', { name: d.views.deck }).click();
  });

  await test.step('a women-only room is locked for an unverified viewer (FR-DISC-12)', async () => {
    if (!(await page.getByTestId('deck-card-locked').first().isVisible()))
      await page.getByTestId('deck-pass').click();
    await expect(page.getByText(d.locked.title).first()).toBeVisible();
    await shot(page, 'locked');
    // Liking it opens DigiLocker verification instead.
    await page.getByTestId('deck-like').click();
    await expect(page).toHaveURL(/\/profile\/verify/);
    await page.goBack();
    await expect(page.getByTestId('deck-card-locked').first()).toBeVisible();
  });

  await test.step('passing the last room: the empty deck with hints', async () => {
    while (await page.getByTestId('deck-pass').isVisible()) {
      await page.getByTestId('deck-pass').click();
      await page.waitForTimeout(300);
    }
    await expect(page.getByTestId('deck-empty')).toBeVisible();
    await expect(page.getByText(d.empty.title)).toBeVisible();
    await shot(page, 'empty');
  });

  await test.step('people: Asha’s profile with its Rishta report, languages and Passport', async () => {
    await page.getByRole('radio', { name: d.views.people }).click();
    await expect(page.getByTestId(`deck-card-${asha}`)).toBeVisible();
    await page.getByRole('button', { name: d.card.openDetails.replace('{name}', 'Asha') }).click();
    await expect(page.getByTestId('detail-name')).toContainText('Asha');
    await expect(page.getByTestId('detail-rishta')).toContainText(d.detail.agreements);
    await shot(page, 'detail');
    await expect(page.getByTestId('detail-languages')).toContainText('Hindi · English');
    const passport = page.getByTestId('detail-passport');
    await expect(passport).toContainText(d.detail.passport.title);
    await expect(passport).toContainText(d.detail.passport.identityVerified);
    await expect(passport).toContainText(messages.en.verification.email.verified.work);
    await expect(passport).toContainText(d.detail.passport.memberSince);
    await expect(passport).toContainText(d.detail.passport.femaleVerified);
    // Stays, confirmations and references arrive with v1.1.
    await expect(passport).toContainText(d.detail.passport.pastStays);
    await expect(passport).toContainText(d.detail.passport.noneYet);
    await passport.scrollIntoViewIfNeeded();
    await shot(page, 'detail-passport');
    await page.getByRole('button', { name: d.detail.back }).first().click();
  });

  await test.step('Asha hides her age: her profile shows her name only (FR-PRIV-04)', async () => {
    await expect(page.getByTestId('detail-name')).toHaveCount(0);
    await query('update public.profiles set hide_age = true where id = $1', [asha]);
    await page.getByRole('button', { name: d.card.openDetails.replace('{name}', 'Asha') }).click();
    await expect(page.getByTestId('detail-name')).toHaveText('Asha');
    await query('update public.profiles set hide_age = false where id = $1', [asha]);
    await page.getByRole('button', { name: d.detail.back }).first().click();
  });

  await test.step('liking Asha back: It’s a Rishta!', async () => {
    await page.getByTestId('deck-like').click();
    await expect(page.getByTestId('match-sheet')).toBeVisible();
    await expect(page.getByTestId('match-sheet')).toContainText('Rishta!');
    // The viewer has not verified yet: verify first, then say hi (docs/06 §8.7).
    await expect(page.getByTestId('match-verify')).toBeVisible();
    await shot(page, 'match');
    await page.getByTestId('match-keep-swiping').click();
    const match = await query(
      'select kind from public.matches where user_a = least($1::uuid, $2::uuid) and user_b = greatest($1::uuid, $2::uuid)',
      [viewer, asha],
    );
    expect(match.rows).toEqual([{ kind: 'person' }]);
  });
});

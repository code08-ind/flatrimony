/**
 * The replacement finder (v1.1; FR-REPL-01..03) on the app's web build against the real local stack:
 * the leaving member starts a request and gets the flat's listing as their draft (then stops
 * looking); then, staying while Asha moves out, the viewer approves the person who liked the room
 * and she is asked. Last, another home chose the viewer: they cannot take it while living
 * elsewhere, then say yes and join.
 *
 * The viewer signs in and onboards through the API; the flatmates, the stay, its listing, Asha's
 * request and Cara's like are written straight into the database. Every run removes what it made.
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
const en = messages.en;
const rp = en.replacement;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `replacement-${name}.png`) });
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

const phone = `+9188${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
  await query(
    'delete from public.reports where reporter_id = any($1::uuid[]) or target_user_id = any($1::uuid[])',
    [made],
  );
  await query('delete from public.swipes where swiper_id = any($1::uuid[])', [made]);
  await query(
    'delete from public.stays where id in (select stay_id from public.stay_members where user_id = any($1::uuid[]))',
    [made],
  );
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
        device: { deviceId: 'e2e-replacement-web', platform: 'web', appVersion: '0.1.0' },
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

/** An active stay of the viewer and Asha, with Asha's live listing (rules and costs too). */
async function stayWithListing(
  viewer: string,
  asha: string,
): Promise<{ stay: string; listing: string }> {
  const listing = randomUUID();
  await seed([
    [
      `insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type,
         furnishing, available_from, total_flatmates, current_flatmates, rent_per_person_inr,
         deposit_per_person_inr, published_at, expires_at)
       values ($1, $2, 'active', 'Sunny room in Sector 45', 1,
         extensions.st_point(77.07, 28.45)::extensions.geography, 2, 'private', 'semi_furnished',
         current_date, 2, 1, 18000, 36000, now(), now() + interval '30 days')`,
      [listing, asha],
    ],
    [
      `insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule,
         pets_allowed, smoking_allowed, gender_rule) values ($1, true, 'any', 'allowed', false, false, 'any')`,
      [listing],
    ],
    [`insert into public.listing_costs (listing_id, maintenance_inr) values ($1, 1500)`, [listing]],
  ]);
  const stay = (
    await query(
      `insert into public.stays (status, started_on, activated_at, listing_id)
       values ('active', current_date - 100, now(), $1) returning id`,
      [listing],
    )
  ).rows[0]!.id as string;
  await query(
    `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at) values
       ($1, $2, current_date - 100, now()), ($1, $3, current_date - 100, now())`,
    [stay, viewer, asha],
  );
  return { stay, listing };
}

test('replacement: the leaving member lists their room; the one staying approves who takes it', async ({
  page,
}) => {
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  await seed([
    [
      `update public.profiles set is_identity_verified = true, verified_gender = 'female' where id = $1`,
      [viewer],
    ],
  ]);
  const asha = await member('Asha', 'have_room');
  const cara = await member('Cara');
  const { stay, listing } = await stayWithListing(viewer, asha);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  page.on('dialog', (d) => void d.accept());

  await test.step('moving out: start, and the flat listing is copied as the viewer’s draft', async () => {
    await page.goto('/profile/stay');
    await page.getByTestId('stay-replacement').click();
    await page.getByTestId('replacement-start-button').click();
    await expect(page.getByTestId('replacement-listing')).toContainText(rp.listingDraft);
    await expect(page.getByTestId('replacement-finish-listing')).toBeVisible();
    const copy = await query(
      `select l.owner_id, l.status::text as status from public.replacement_requests r
         join public.listings l on l.id = r.listing_id where r.stay_id = $1 and r.status = 'open'`,
      [stay],
    );
    expect(copy.rows).toEqual([{ owner_id: viewer, status: 'draft' }]);
    await shot(page, 'leaving');
    await page.getByTestId('replacement-cancel').click();
    await expect(page.getByTestId('replacement-start')).toBeVisible();
  });

  await test.step('staying: Asha moves out; Cara likes the room; the viewer says yes and she is asked', async () => {
    await query(
      `insert into public.replacement_requests (stay_id, leaving_user, listing_id, move_out_on, created_at)
       values ($1, $2, $3, current_date + 20, now() - interval '1 minute')`,
      [stay, asha, listing],
    );
    await seed([
      [
        `insert into public.swipes (swiper_id, target_id, listing_id, action) values ($1, $2, $3, 'like')`,
        [cara, asha, listing],
      ],
    ]);
    await page.goto('/profile/replacement');
    await expect(page.getByTestId('replacement-leaving')).toContainText('Asha is moving out');
    const card = page.getByTestId(`candidate-${cara}`);
    await expect(card).toContainText(rp.pending);
    await shot(page, 'candidate');
    await page.getByTestId(`candidate-approve-${cara}`).click();
    await expect(card).toContainText(rp.approved);
    // Nobody joins a home without saying yes: she is asked, and is not a member yet.
    const told = await query('select type from public.notifications where user_id = $1', [cara]);
    expect(told.rows).toEqual([{ type: 'stay.replacement_offer' }]);
    const members = await query(
      'select 1 from public.stay_members where stay_id = $1 and user_id = $2',
      [stay, cara],
    );
    expect(members.rows).toHaveLength(0);
    await shot(page, 'asked');
  });

  await test.step('chosen by another home: not while living here, then yes, and the viewer joins', async () => {
    const dev = await member('Dev', 'have_room');
    const esha = await member('Esha', 'have_room');
    const other = await stayWithListing(dev, esha);
    const request = (
      await query(
        `insert into public.replacement_requests (stay_id, leaving_user, listing_id, move_out_on)
         values ($1, $2, $3, current_date + 20) returning id`,
        [other.stay, esha, other.listing],
      )
    ).rows[0]!.id as string;
    await seed([
      [
        `insert into public.swipes (swiper_id, target_id, listing_id, action) values ($1, $2, $3, 'like')`,
        [viewer, esha, other.listing],
      ],
      [
        `insert into public.replacement_approvals (request_id, candidate_id, approver_id, verdict)
         values ($1, $2, $3, 'approved')`,
        [request, viewer, dev],
      ],
    ]);
    await page.goto('/profile/stay');
    const offer = page.getByTestId('stay-offer');
    await expect(offer).toContainText('Sunny room in Sector 45');
    await expect(offer).toContainText('Dev');
    await shot(page, 'offer');
    await page.getByTestId('offer-accept').click();
    await expect(page.getByText(en.stay.offer.busy)).toBeVisible();
    await query('delete from public.stays where id = $1', [stay]);
    await page.reload();
    await page.getByTestId('offer-accept').click();
    await expect(page.getByTestId('offer-done')).toBeVisible();
    await expect(page.getByTestId('stay-offer')).toHaveCount(0);
    await expect(page.getByTestId(`stay-member-${dev}`)).toContainText('Dev');
    await expect(page.getByTestId(`stay-member-${esha}`)).toContainText('Moving out on');
    await shot(page, 'offer-done');
  });
});

/**
 * Safety (T5.6; FR-SAFE-01..03; docs/06 §8.11) on the app's web build against the real local stack:
 * "Share live location" on an accepted meet-up sends the member to add a trusted contact first;
 * then sharing starts, the banner shows, the phone's location reaches the contacts' page and "I'm
 * safe" ends it (the page then says so); an SOS alerts the contact and shows "Call 112".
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
const st = messages.en.safety;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `safety-${name}.png`) });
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

const phone = `+9193${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
        device: { deviceId: 'e2e-safety-web', platform: 'web', appVersion: '0.1.0' },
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

test('safety: trusted contact, live location for a meet-up, I am safe, SOS', async ({
  page,
  context,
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
  const asha = await member('Asha');
  const withAsha = await matchWith(viewer, asha);
  const meetupId = randomUUID();
  // An accepted meet-up in two hours: "Share live location" is offered around its time.
  await seed([
    [
      `insert into public.meetups (id, match_id, proposed_by, starts_at, place_name, status, responded_by, responded_at)
       values ($1, $2, $3, now() + interval '2 hours', 'Cafe at Cyber Hub', 'accepted', $4, now())`,
      [meetupId, withAsha, asha, viewer],
    ],
    [
      `insert into public.messages (match_id, sender_id, kind, metadata, client_id)
       values ($1, $2, 'meetup', jsonb_build_object('meetupId', $3::text, 'event', 'proposed'), gen_random_uuid())`,
      [withAsha, asha, meetupId],
    ],
  ]);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 28.4951, longitude: 77.0891, accuracy: 15 });
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  // The confirmations ("Share your live location?", "Send SOS now") are the browser's dialog on web.
  page.on('dialog', (d) => void d.accept());
  const contactPhone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

  await test.step('no trusted contact yet: sharing opens the contacts screen', async () => {
    await page.goto(`/chat/${withAsha}`);
    await page.getByTestId('meetup-share-location').click();
    await expect(page).toHaveURL(/\/profile\/safety$/);
    await expect(page.getByText(st.contacts.empty)).toBeVisible();
  });

  await test.step('add Priya: shown by the last 4 digits only', async () => {
    await page.getByTestId('contact-add').click();
    await expect(page.getByText(st.contacts.invalidName)).toBeVisible();
    await page.getByTestId('contact-name').fill('Priya');
    await page.getByTestId('contact-phone').fill(contactPhone);
    await page.getByTestId('contact-add').click();
    const list = page.getByTestId('trusted-contacts');
    await expect(list).toContainText('Priya');
    await expect(list).toContainText(st.contacts.ending.replace('{last4}', contactPhone.slice(-4)));
    await expect(list).not.toContainText(contactPhone);
    await shot(page, 'contacts');
  });

  let token = '';
  await test.step('share live location for the meet-up: banner, text to Priya, location on her page', async () => {
    await page.goto(`/chat/${withAsha}`);
    await page.getByTestId('meetup-share-location').click();
    await expect(page.getByTestId('safety-banner')).toBeVisible();
    await expect(page.getByTestId('safety-send-link')).toBeVisible();
    await shot(page, 'sharing');
    const text = (await (
      await page.request.post(`${API}/dev/safety-outbox/latest`, {
        data: { phone: `+91${contactPhone}` },
      })
    ).json()) as { text: string };
    expect(text.text).toContain('Ritu');
    expect(text.text).toContain('112');
    token = /\/en\/s#([A-Za-z0-9_-]{43})/.exec(text.text)![1]!;
    await expect
      .poll(
        async () => {
          const res = await page.request.post(`${API}/v1/public/safety`, { data: { token } });
          return ((await res.json()) as { lastLocation: { lat: number } | null }).lastLocation?.lat;
        },
        { timeout: 20_000 },
      )
      .toBeCloseTo(28.4951, 3);
    const view = (await (
      await page.request.post(`${API}/v1/public/safety`, { data: { token } })
    ).json()) as {
      firstName: string;
      meetup: { placeName: string } | null;
    };
    expect(view).toMatchObject({ firstName: 'Ritu', meetup: { placeName: 'Cafe at Cyber Hub' } });
  });

  await test.step("I'm safe: sharing ends, the points go, Priya's page says so", async () => {
    await page.getByTestId('safety-safe').click();
    await expect(page.getByTestId('safety-banner')).toHaveCount(0);
    expect((await page.request.post(`${API}/v1/public/safety`, { data: { token } })).status()).toBe(
      410,
    );
    const left = await query(
      `select count(*)::int as n from private.safety_location_points p
         join public.safety_sessions s on s.id = p.session_id where s.user_id = $1`,
      [viewer],
    );
    expect(left.rows[0]!.n).toBe(0);
  });

  await test.step('SOS: Priya is alerted, and 112 is one tap away', async () => {
    await page.goto('/profile/safety');
    await page.getByTestId('sos-now').click();
    const result = page.getByTestId('sos-result');
    await expect(result).toContainText(st.sos.sentTo.replace('{names}', 'Priya'));
    await expect(page.getByTestId('sos-call')).toContainText(st.sos.call);
    await shot(page, 'sos');
    await page.getByTestId('sos-done').click();
    await expect(page.getByTestId('safety-banner')).toBeVisible();
    await page.getByTestId('safety-safe').click();
    await expect(page.getByTestId('safety-banner')).toHaveCount(0);
  });
});

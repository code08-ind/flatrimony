/**
 * Move Pass (v1.1; FR-PAY-01..04) on the app's web build against the real local stack with the
 * mock payment provider: not on sale until priced; the offer shows the price and the refund note;
 * the test checkout pays and Move Pass turns on only once the (signed) webhook confirms it.
 *
 * The viewer signs in and onboards through the API; the price is written straight into the
 * database and put back afterwards. Every run removes what it made.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

let savedPrice: {
  name_en: string;
  name_hi: string;
  price_paise: string;
  is_active: boolean;
} | null = null;

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const mp = messages.en.movePass;
const dl = messages.en.discover;
const rl = messages.en.rishtas.likes;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `move-pass-${name}.png`) });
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
  await query(
    'delete from public.swipes where swiper_id = any($1::uuid[]) or target_id = any($1::uuid[])',
    [made],
  );
  await query(
    'delete from public.purchases where user_id in (select id from auth.users where phone = $1)',
    [phone.slice(1)],
  );
  await query('delete from ref.products where code = $1', ['move_pass_30d']);
  if (savedPrice)
    await query(
      `insert into ref.products (code, name_en, name_hi, price_paise, duration_days, is_active)
       values ('move_pass_30d', $1, $2, $3, 30, $4)`,
      [savedPrice.name_en, savedPrice.name_hi, savedPrice.price_paise, savedPrice.is_active],
    );
  await query(
    'delete from public.reports where reporter_id = any($1::uuid[]) or target_user_id = any($1::uuid[])',
    [made],
  );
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
        device: { deviceId: 'e2e-move-pass-web', platform: 'web', appVersion: '0.1.0' },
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

test('move pass: priced by an admin, bought through the test checkout, active once confirmed', async ({
  page,
}) => {
  const session = await onboardedUser(page);
  savedPrice =
    (
      await query(
        `select name_en, name_hi, price_paise, is_active from ref.products where code = 'move_pass_30d'`,
      )
    ).rows[0] ?? null;
  await query(`delete from ref.products where code = 'move_pass_30d'`);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));

  await test.step('not on sale until an admin sets a price', async () => {
    await page.goto('/profile');
    await page.getByTestId('move-pass-row').click();
    await expect(page.getByTestId('move-pass-not-on-sale')).toHaveText(mp.notOnSale);
  });

  await test.step('priced: buy, pay in the test checkout, and it is active', async () => {
    await query(
      `insert into ref.products (code, name_en, name_hi, price_paise, duration_days)
       values ('move_pass_30d', 'Move Pass', 'मूव पास', 9900, 30)`,
    );
    await page.reload();
    await expect(page.getByTestId('move-pass-offer')).toContainText('₹99');
    await expect(page.getByTestId('move-pass-offer')).toContainText(mp.refund);
    await shot(page, 'offer');
    await page.getByTestId('move-pass-buy').click();
    await expect(page.getByTestId('test-checkout')).toBeVisible();
    await shot(page, 'checkout');
    await page.getByTestId('test-checkout-pay').click();
    await expect(page.getByTestId('move-pass-active')).toContainText('Move Pass is active until', {
      timeout: 15_000,
    });
    const rows = await query(
      `select p.status::text as status, p.valid_until > now() + interval '29 days' as month
         from public.purchases p join auth.users u on u.id = p.user_id where u.phone = $1`,
      [phone.slice(1)],
    );
    expect(rows.rows).toEqual([{ status: 'paid', month: true }]);
    await shot(page, 'active');
  });

  await test.step('with Move Pass: see who liked you', async () => {
    const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
      .rows[0]!.id as string;
    const sita = await member('Sita');
    await seed([
      [
        `insert into public.swipes (swiper_id, target_id, action, note) values ($1, $2, 'super_like', 'Love your habits!')`,
        [sita, viewer],
      ],
    ]);
    await page.goto('/rishtas');
    await expect(page.getByTestId('rishtas-likes')).toContainText('1 person liked you');
    await page.getByTestId('rishtas-likes').click();
    await expect(page.getByTestId(`like-${sita}`)).toContainText('Sita');
    await expect(page.getByTestId(`like-${sita}`)).toContainText('Love your habits!');
    await expect(page.getByRole('heading', { name: rl.title })).toBeVisible();
    await shot(page, 'likes');
  });

  await test.step('with Move Pass: super like with a note, then undo it', async () => {
    const tara = await member('Tara');
    const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
      .rows[0]!.id as string;
    await page.goto('/');
    await page.getByRole('radio', { name: dl.views.people }).click();
    await expect(page.getByTestId(`deck-card-${tara}`)).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('deck-super-like').click();
    await page.getByTestId('super-like-note').fill('Same bedtime as me!');
    await shot(page, 'super-like');
    await page.getByTestId('super-like-send').click();
    await expect
      .poll(
        async () =>
          (
            await query(
              'select action::text as action, note from public.swipes where swiper_id = $1 and target_id = $2',
              [viewer, tara],
            )
          ).rows,
      )
      .toEqual([{ action: 'super_like', note: 'Same bedtime as me!' }]);
    await page.getByTestId('deck-rewind').click();
    await expect(page.getByTestId(`deck-card-${tara}`)).toBeVisible();
    await expect
      .poll(
        async () =>
          (
            await query('select 1 from public.swipes where swiper_id = $1 and target_id = $2', [
              viewer,
              tara,
            ])
          ).rows.length,
      )
      .toBe(0);
  });
});

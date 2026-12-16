/**
 * Sharing in a chat (T5.4; FR-CHAT-03, FR-LST-06; docs/06 §8.9) on the app's web build against the
 * real local stack. The viewer owns a room (made through the API, so its address is encrypted by
 * the API) and is matched with a seeker for it: sharing the flat's exact address (after a
 * confirmation), "Share my number" waiting for the other member, and both numbers once the other
 * member shares too.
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
const s = messages.en.chat.share;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `sharing-${name}.png`) });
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
        intent: 'have_room',
        category: 'professional',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: 'e2e-sharing-web', platform: 'web', appVersion: '0.1.0' },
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

// The copy buttons write to the clipboard; the test reads it back.
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test("sharing: the flat's address, and numbers once both shared", async ({ page }) => {
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  await seed([
    [
      `update public.profiles set is_identity_verified = true, verified_gender = 'female' where id = $1`,
      [viewer],
    ],
  ]);
  const headers = {
    authorization: `Bearer ${session.access_token}`,
    'x-app-platform': 'web',
    'x-app-version': '0.1.0',
  };
  const created = await page.request.post(`${API}/v1/listings`, {
    headers,
    data: {
      title: 'Sunny room near Cyber Hub',
      areaId: 1,
      location: { lat: 28.4951, lng: 77.0889 },
      address: 'Tower B, Flat 1203, DLF Phase 2',
      bhk: 3,
      roomType: 'private',
      furnishing: 'semi_furnished',
      availableFrom: '2026-12-15',
      totalFlatmates: 3,
      currentFlatmates: 2,
      rentPerPersonInr: 18000,
      depositPerPersonInr: 36000,
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const listingId = ((await created.json()) as { id: string }).id;
  const asha = await member('Asha');
  const ashaPhone = (await query('select phone from auth.users where id = $1', [asha])).rows[0]!
    .phone as string;
  const [a, b] = viewer < asha ? [viewer, asha] : [asha, viewer];
  const m = (
    await query(
      `insert into public.matches (user_a, user_b, kind, listing_id, score, breakdown)
       values ($1, $2, 'room', $3, 84, '{"score": 84, "agreements": [], "perAttribute": {}}'::jsonb) returning id`,
      [a, b, listingId],
    )
  ).rows[0]!.id as string;
  page.on('dialog', (dialog) => void dialog.accept());
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));

  await test.step('the owner offers the address; it shows once Asha asks (FR-LST-06)', async () => {
    await page.goto(`/chat/${m}`);
    await page.getByTestId('share-address').click();
    await expect(page.getByTestId('share-address-waiting')).toContainText(
      s.offeredWaiting.replace('{name}', 'Asha'),
    );
    await expect(page.getByText(s.note.youAddress)).toBeVisible();
    await expect(page.getByTestId('share-address-place')).toHaveCount(0);
    // Asha asks (both sides have now agreed).
    await query(
      'insert into public.address_requests (match_id, listing_id, requested_by) values ($1, $2, $3)',
      [m, listingId, asha],
    );
    await query(
      `insert into public.messages (match_id, sender_id, kind, metadata, client_id)
       values ($1, $2, 'contact_share', '{"event": "address_requested"}', gen_random_uuid())`,
      [m, asha],
    );
    await expect(page.getByTestId('share-address-place')).toContainText('Tower B, Flat 1203', {
      timeout: 15_000,
    });
    await expect(page.getByText(s.note.theirRequest.replace('{name}', 'Asha'))).toBeVisible();
    await page.getByTestId('share-copy-address').click();
    await expect(page.getByTestId('share-copy-address')).toHaveAttribute('aria-label', s.copied);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      'Tower B, Flat 1203',
    );
  });

  await test.step('"Share my number" waits for the other member', async () => {
    await page.getByTestId('share-number').click();
    await expect(page.getByTestId('share-waiting')).toContainText(
      s.waiting.replace('{name}', 'Asha'),
    );
    await expect(page.getByText(s.note.youNumber)).toBeVisible();
    await shot(page, 'waiting');
  });

  await test.step('once Asha shares too, both see the numbers', async () => {
    await query('insert into public.contact_shares (match_id, user_id) values ($1, $2)', [m, asha]);
    await query(
      `insert into public.messages (match_id, sender_id, kind, metadata, client_id)
       values ($1, $2, 'contact_share', '{"event": "number_shared"}', gen_random_uuid())`,
      [m, asha],
    );
    const shown = `+91 ${ashaPhone.slice(2, 7)} ${ashaPhone.slice(7)}`;
    await expect(page.getByTestId('share-numbers')).toContainText(shown, { timeout: 15_000 });
    await expect(page.getByText(s.note.theirNumber.replace('{name}', 'Asha'))).toBeVisible();
    // Copy puts the number on the clipboard without spaces, ready to paste or save.
    await page.getByTestId('share-copy-number').click();
    await expect(page.getByTestId('share-copy-number')).toHaveAttribute('aria-label', s.copied);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      shown.replace(/\s/g, ''),
    );
    await shot(page, 'numbers');
  });

  await test.step('a person match: the owner shows the room, which then has its card', async () => {
    // The room goes live (as submitting would), and Meera matched the owner as a person.
    await seed([
      [
        `update public.listings set status = 'active', published_at = now(),
           last_confirmed_at = now(), expires_at = now() + interval '7 days' where id = $1`,
        [listingId],
      ],
    ]);
    const meera = await member('Meera');
    const [x, y] = viewer < meera ? [viewer, meera] : [meera, viewer];
    const pm = (
      await query(
        `insert into public.matches (user_a, user_b, kind, score, breakdown)
         values ($1, $2, 'person', 80, '{"score": 80, "agreements": [], "perAttribute": {}}'::jsonb) returning id`,
        [x, y],
      )
    ).rows[0]!.id as string;
    await page.goto(`/chat/${pm}`);
    await page.getByTestId('share-room').click(); // one live room: a confirmation, accepted
    const card = page.getByTestId('share-room-card');
    await expect(card).toContainText('Sunny room near Cyber Hub', { timeout: 15_000 });
    await expect(card).toContainText(s.room.yours);
    await expect(card).toContainText('3 BHK');
    await expect(page.getByText(s.note.youRoom)).toBeVisible();
    await expect(page.getByTestId('share-room')).toHaveCount(0);
    // As in a room match, the address still needs Meera to ask: the owner can offer it.
    await expect(page.getByTestId('share-address')).toBeVisible();
    await shot(page, 'room-shown');
    const shown = await query('select listing_id from public.match_rooms where match_id = $1', [
      pm,
    ]);
    expect(shown.rows).toEqual([{ listing_id: listingId }]);
  });
});

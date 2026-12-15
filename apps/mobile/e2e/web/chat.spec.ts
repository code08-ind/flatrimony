/**
 * Chat (T5.3; FR-CHAT-01, 02, 03, 05; docs/06 §8.9) on the app's web build against the real local
 * stack: the Rishtas tab (a new Rishta and a chat with its unread count), opening the chat (the
 * other member's messages, a scam warning on one of them, read receipts), sending a message whose
 * phone number is hidden, a reply arriving without a refresh, and a chat that waits for the other
 * member to verify.
 *
 * The viewer signs in and onboards through the API and is marked DigiLocker-verified in the
 * database; the other members, the matches and their messages are written straight into it.
 * Every run removes what it made.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

/** A small camera-like JPEG for the photo step (FR-CHAT-02). */
const PHOTO_JPEG =
  '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAkADADASIAAhEBAxEB/8QAGQAAAwEBAQAAAAAAAAAAAAAAAAMFBAEC/8QAJxAAAAQEBgIDAQAAAAAAAAAAAAIEBQZjk+MDVWak0eKU0lRWo5H/xAAZAQEAAwEBAAAAAAAAAAAAAAADAQIEBQb/xAAoEQACAQIEBQQDAAAAAAAAAAABAgADMRGBkbETUqHB0QQScXLC4uP/2gAMAwEAAhEDEQA/APJGdly1xpE9xiI26d3HQVCKZsRVLgeRTNiKpcHG4ri5xzPme7FaotyTmexElEbdO7joHEbdO7joOkZ2XLXGkT3GIjbp3cdAnvDWO4/OIKgexOpG7ymRt07uOgcRt07uOgmEbdO7joHEbdO7joDb56/vCb7df6RZFM2IqlwOIomxFUuDpEqT7A4/1RwMRFM2IqlwXwDW2IiAB7Y6EbykRTNiKpcDyKZsRVLgmEUzYiqXA4iibEVS4DZITU5wjOy5a40ie4xEbdO7joKhFM2IqlwPIpmxFUuCeK4uccz5lhWqLck5nsRMRHNf8r8ML1DiOa/5X4YXqAA0tQp8o0mpvTUeQaCYiJsXMHHyj8hxE2LmDj5R+QAENIaPImxcwcfKPyHETYuYOPlH5AAA0ztP/9k=';
const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const c = messages.en.chat;
const r = messages.en.rishtas;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `chat-${name}.png`) });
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

const phone = `+9192${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
        device: { deviceId: 'e2e-chat-web', platform: 'web', appVersion: '0.1.0' },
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

async function say(matchId: string, sender: string, body: string, flagged = false) {
  const res = await query(
    `insert into public.messages (match_id, sender_id, body, client_id, is_flagged)
     values ($1, $2, $3, $4, $5) returning id`,
    [matchId, sender, body, randomUUID(), flagged],
  );
  return res.rows[0].id as string;
}

test('chat: the Rishtas tab, a warning, sending with masking, receipts and a live reply', async ({
  page,
}) => {
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  // Chat needs both members DigiLocker-verified (FR-CHAT-01).
  await seed([
    [
      `update public.profiles set is_identity_verified = true, verified_gender = 'female' where id = $1`,
      [viewer],
    ],
  ]);
  const meera = await member('Meera');
  const riya = await member('Riya');
  const kavya = await member('Kavya');
  await query(
    `update public.profiles set is_identity_verified = false, verified_gender = null where id = $1`,
    [kavya],
  );
  const withMeera = await matchWith(viewer, meera);
  const withRiya = await matchWith(viewer, riya);
  const withKavya = await matchWith(viewer, kavya);
  await say(withMeera, meera, 'Hi Ritu! Is your move-in still December?');
  const scam = await say(withMeera, meera, 'Please pay the advance token to block the room', true);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));

  await test.step('the Rishtas tab: a new Rishta, and a chat with unread messages', async () => {
    await page.goto('/rishtas');
    await expect(page.getByTestId(`rishta-new-${riya}`)).toBeVisible();
    const row = page.getByTestId(`rishta-chat-${meera}`);
    await expect(row).toBeVisible();
    await expect(row).toContainText(r.warning);
    await expect(page.getByTestId(`rishta-unread-${meera}`)).toHaveText('2');
    await shot(page, 'rishtas');
  });

  await test.step('the chat: messages, the warning on the scam one, and read receipts', async () => {
    await page.getByTestId(`rishta-chat-${meera}`).click();
    await expect(page.getByTestId('chat-header')).toContainText('Meera');
    await expect(page.getByText('Is your move-in still December?', { exact: false })).toBeVisible();
    await expect(page.getByTestId(`warning-${scam}`)).toContainText(c.warning);
    await expect
      .poll(async () =>
        Number(
          (
            await query(
              'select count(*) as n from public.messages where match_id = $1 and read_at is not null',
              [withMeera],
            )
          ).rows[0].n,
        ),
      )
      .toBe(2);
    await shot(page, 'thread');
  });

  await test.step('sending: the phone number is hidden, and the sender is told why', async () => {
    await page.getByTestId('chat-input').fill('Yes! Call me on 98765 43210');
    await page.getByTestId('chat-send').click();
    await expect(page.getByText('Yes! Call me on •••')).toBeVisible();
    await expect(page.getByText(c.masked)).toBeVisible();
    const stored = await query(
      'select body from public.messages where match_id = $1 and sender_id = $2',
      [withMeera, viewer],
    );
    expect(stored.rows).toEqual([{ body: 'Yes! Call me on •••' }]);
    await shot(page, 'sent');
  });

  await test.step('a reply arrives without a refresh', async () => {
    await say(withMeera, meera, 'Great, see you at the cafe');
    await expect(page.getByText('Great, see you at the cafe')).toBeVisible({ timeout: 15_000 });
  });

  await test.step('a photo: picked, sent without its metadata, shown and opened (FR-CHAT-02)', async () => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('chat-photo').click(),
    ]);
    await chooser.setFiles({
      name: 'room.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(PHOTO_JPEG, 'base64'),
    });
    // Sent: the stored message is an image with only its storage key and size; no text.
    await expect
      .poll(
        async () =>
          (
            await query(
              `select count(*)::int as n from public.messages
                where match_id = $1 and sender_id = $2 and kind = 'image' and body is null`,
              [withMeera, viewer],
            )
          ).rows[0].n,
        { timeout: 30_000 },
      )
      .toBe(1);
    const sent = (
      await query(
        `select id, metadata from public.messages where match_id = $1 and kind = 'image'`,
        [withMeera],
      )
    ).rows[0]!;
    expect(Object.keys(sent.metadata.image).sort()).toEqual(['height', 'key', 'width']);
    const photo = page.getByTestId(`photo-${sent.id}`);
    await expect(photo).toBeVisible({ timeout: 15_000 });
    await shot(page, 'photo');
    await photo.click();
    await expect(page.getByTestId('photo-viewer-close')).toBeVisible();
    await page.getByTestId('photo-viewer-close').click();
    await expect(page.getByTestId('photo-viewer-close')).toHaveCount(0);
  });

  await test.step('the other member losing verification mid-chat: the banner, not a crash', async () => {
    await query(
      `update public.profiles set is_identity_verified = false, verified_gender = null where id = $1`,
      [meera],
    );
    await page.getByTestId('chat-input').fill('Are you still there?');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-blocker')).toContainText(
      c.blocker.otherPending.replace('{name}', 'Meera'),
      { timeout: 15_000 },
    );
    // Verified again (test data has no identity record: written with triggers off, as seeded).
    await seed([
      [
        `update public.profiles set is_identity_verified = true, verified_gender = 'female' where id = $1`,
        [meera],
      ],
    ]);
  });

  await test.step('an ended chat says so (FR-CHAT-07)', async () => {
    await query(
      `update public.matches set status = 'closed', closed_at = now(), closed_reason = 'unmatched', closed_by = $2
        where id = $1`,
      [withMeera, meera],
    );
    await page.goto(`/chat/${withMeera}`);
    await expect(page.getByTestId('chat-blocker')).toContainText(c.blocker.closed);
    await expect(page.getByTestId('chat-header')).toContainText('Meera');
    await expect(page.getByText('Great, see you at the cafe')).toHaveCount(0);
  });

  await test.step('a chat with someone not verified yet waits for them', async () => {
    await page.goto(`/chat/${withKavya}`);
    await expect(page.getByTestId('chat-blocker')).toContainText(
      c.blocker.otherPending.replace('{name}', 'Kavya'),
    );
    await expect(page.getByTestId('chat-input')).toHaveCount(0);
    await shot(page, 'blocked');
  });

  await test.step('an empty chat offers icebreakers; a tap writes one (FR-CHAT-09)', async () => {
    await page.goto(`/chat/${withRiya}`);
    await expect(page.getByTestId('chat-icebreakers')).toBeVisible();
    await page.getByRole('button', { name: c.icebreakers.two }).click();
    await expect(page.getByTestId('chat-input')).toHaveValue(c.icebreakers.two);
    await shot(page, 'icebreakers');
  });

  await test.step('the house-rules quiz: Riya answered; mine first, then both side by side', async () => {
    await query(
      `insert into private.house_rules_answers (match_id, user_id, answers) values ($1, $2, $3::jsonb)`,
      [
        withRiya,
        riya,
        JSON.stringify({
          guests: 'with_notice',
          cleaning: 'rota',
          bills: 'by_use',
          quiet: 'after_10pm',
          groceries: 'shared',
        }),
      ],
    );
    const hr = messages.en.houseRules;
    await page.getByTestId('house-rules-open').click();
    await expect(page.getByText(hr.theirsHidden.replace('{name}', 'Riya'))).toBeVisible();
    await expect(page.getByTestId('house-rules-save')).toBeDisabled();
    for (const option of [
      hr.options.with_notice,
      hr.options.rota,
      hr.options.equal,
      hr.options.after_10pm,
      hr.options.separate,
    ])
      await page.getByRole('radio', { name: option }).click();
    await page.getByTestId('house-rules-save').click();
    const compare = page.getByTestId('house-rules-compare');
    await expect(compare).toContainText('You agree on 3 of 5');
    await compare.scrollIntoViewIfNeeded();
    await shot(page, 'house-rules');
    const saved = await query(
      'select answers from private.house_rules_answers where match_id = $1 and user_id = $2',
      [withRiya, viewer],
    );
    expect(saved.rows[0]!.answers).toMatchObject({ bills: 'equal', groceries: 'separate' });
  });
});

/**
 * Pehli Mulaqat (T5.5; FR-MEET-01, 03; docs/06 §8.10) on the app's web build against the real local
 * stack: planning a meet-up in a chat (the planner, the card waiting for the other member), the
 * other member accepting it, answering someone else's proposal, and the private "Still
 * interested?" after the meet-up, ending in "Rishta pakka" once both say yes; and the Rishtas tab's
 * "Upcoming Pehli Mulaqat" (docs/06 §8.9).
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
const mt = messages.en.meetup;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `meetup-${name}.png`) });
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

const phone = `+9194${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
        device: { deviceId: 'e2e-meetup-web', platform: 'web', appVersion: '0.1.0' },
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

test('pehli mulaqat: plan, accept, answer, and "still interested?"', async ({ page }) => {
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
  const riya = await member('Riya');
  const withAsha = await matchWith(viewer, asha);
  const withRiya = await matchWith(viewer, riya);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));

  let meetupId = '';
  await test.step('plan a Pehli Mulaqat: the card waits for Asha', async () => {
    await page.goto(`/chat/${withAsha}`);
    await page.getByTestId('meetup-plan').click();
    await expect(page.getByTestId('meetup-planner')).toBeVisible();
    await expect(page.getByText(mt.safety)).toBeVisible();
    await page.getByTestId('meetup-later').click();
    await page.getByTestId('meetup-place').fill('Cafe at Cyber Hub');
    await shot(page, 'planner');
    await page.getByTestId('meetup-propose').click();
    await expect(page.getByTestId('meetup-planner')).toHaveCount(0);
    meetupId = (await query('select id from public.meetups where match_id = $1', [withAsha]))
      .rows[0]!.id as string;
    const card = page.getByTestId(`meetup-${meetupId}`);
    await expect(card).toContainText('Cafe at Cyber Hub');
    await expect(card).toContainText(mt.waiting.replace('{name}', 'Asha'));
    await expect(page.getByTestId('meetup-plan')).toHaveCount(0);
    await shot(page, 'proposed');
  });

  await test.step('Asha accepts: the card says it is on', async () => {
    await query(
      `update public.meetups set status = 'accepted', responded_at = now(), responded_by = $2 where id = $1`,
      [meetupId, asha],
    );
    await query(
      `insert into public.messages (match_id, sender_id, kind, metadata, client_id)
       values ($1, $2, 'meetup', jsonb_build_object('meetupId', $3::text, 'event', 'accepted'), gen_random_uuid())`,
      [withAsha, asha, meetupId],
    );
    await expect(page.getByTestId(`meetup-${meetupId}`)).toContainText(mt.status.accepted, {
      timeout: 15_000,
    });
    await expect(page.getByText(mt.note.theyAccepted.replace('{name}', 'Asha'))).toBeVisible();
  });

  await test.step('after the meet-up: "Still interested?", private, then Rishta pakka', async () => {
    await seed([
      [
        `update public.meetups set starts_at = now() - interval '3 hours' where id = $1`,
        [meetupId],
      ],
    ]);
    await page.reload();
    await expect(page.getByTestId('decision-card')).toContainText(
      mt.decision.question.replace('{name}', 'Asha'),
    );
    await expect(page.getByText(mt.decision.private.replace('{name}', 'Asha'))).toBeVisible();
    await shot(page, 'decision');
    await page.getByTestId('decision-yes').click();
    await expect(page.getByTestId('decision-waiting')).toBeVisible();
    // Asha says yes too (as the API would: her answer, then the match moves in).
    await query(
      'insert into public.match_decisions (match_id, user_id, still_interested) values ($1, $2, true)',
      [withAsha, asha],
    );
    await query(`update public.matches set status = 'moving_in' where id = $1`, [withAsha]);
    await page.reload();
    await expect(page.getByTestId('decision-pakka')).toContainText(mt.decision.pakka);
    await shot(page, 'pakka');
  });

  await test.step("answering Riya's proposal", async () => {
    const proposed = (
      await query(
        `insert into public.meetups (match_id, proposed_by, starts_at, place_name)
         values ($1, $2, now() + interval '2 days', 'Huda City Centre metro') returning id`,
        [withRiya, riya],
      )
    ).rows[0]!.id as string;
    await query(
      `insert into public.messages (match_id, sender_id, kind, metadata, client_id)
       values ($1, $2, 'meetup', jsonb_build_object('meetupId', $3::text, 'event', 'proposed'), gen_random_uuid())`,
      [withRiya, riya, proposed],
    );
    await page.goto(`/chat/${withRiya}`);
    const card = page.getByTestId(`meetup-${proposed}`);
    await expect(card).toContainText('Huda City Centre metro');
    await card.getByTestId('meetup-accept').click();
    await expect(card).toContainText(mt.status.accepted);
    const row = await query('select status, responded_by from public.meetups where id = $1', [
      proposed,
    ]);
    expect(row.rows).toEqual([{ status: 'accepted', responded_by: viewer }]);

    // FR-SAFE-05: at the meeting (it starts in 10 minutes), "I'm here".
    await seed([
      [
        `update public.meetups set starts_at = now() + interval '10 minutes' where id = $1`,
        [proposed],
      ],
    ]);
    await page.reload();
    const at = page.getByTestId(`meetup-${proposed}`);
    await at.getByTestId('meetup-check-in').click();
    await expect(at.getByTestId('meetup-checked-in')).toHaveText(mt.checkedInYou);
    const checked = await query('select checked_in_by from public.meetups where id = $1', [
      proposed,
    ]);
    expect(checked.rows[0].checked_in_by).toEqual([viewer]);
    await shot(page, 'checked-in');
  });

  await test.step('the Rishtas tab lists the meet-ups still ahead; a tap opens the chat', async () => {
    // A proposal from Asha's room too (her first meet-up is over), five days out.
    const later = (
      await query(
        `insert into public.meetups (match_id, proposed_by, starts_at, place_name, is_flat_visit)
         values ($1, $2, now() + interval '5 days', 'The flat', true) returning id`,
        [withAsha, asha],
      )
    ).rows[0]!.id as string;
    await page.goto('/rishtas');
    const section = page.getByTestId('rishtas-upcoming');
    await expect(section).toBeVisible({ timeout: 15_000 });
    await expect(section.getByText(messages.en.rishtas.upcoming)).toBeVisible();
    const rows = section.locator('[data-testid^="rishtas-upcoming-"]');
    await expect(rows).toHaveCount(2);
    // Soonest first: Riya's (now) before Asha's flat visit.
    await expect(rows.nth(0)).toContainText('Riya');
    await expect(rows.nth(0)).toContainText('Huda City Centre metro');
    await expect(rows.nth(0)).toContainText(mt.status.accepted);
    await expect(rows.nth(1)).toContainText('Asha');
    await expect(rows.nth(1)).toContainText(mt.theFlat);
    await expect(rows.nth(1)).toContainText(mt.status.proposed);
    await shot(page, 'rishtas-upcoming');
    await page.getByTestId(`rishtas-upcoming-${later}`).click();
    await expect(page).toHaveURL(new RegExp(`/chat/${withAsha}`));
  });
});

/**
 * Notifications (T5.7; FR-NOTIF-02, 03; docs/06 §8.13) on the app's web build against the real local
 * stack: the unread count on the Profile tab and its Notifications row, the centre (newest first,
 * unread marked), opening one (read, and its chat opens), "Mark all as read", and the settings
 * (a muted category and quiet hours, saved).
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
const inbox = messages.en.inbox;
const ns = messages.en.notificationSettings;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `notifications-${name}.png`) });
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

const newPhone = () => `+9192${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const phone = newPhone();
/** The appeal test's own member. */
const appealPhone = newPhone();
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
  // Moderation actions are kept for the record: removing this run's needs the purge flag.
  await query(
    `begin; set local app.audit_purge = 'on';
     delete from private.moderation_actions where target_user = any('{${made.join(',')}}'::uuid[])
       or target_user in (select id from auth.users
                           where phone in ('${phone.slice(1)}', '${appealPhone.slice(1)}')); commit;`,
  );
  // Rooms first (their owners' rows go with the users), then every user this run made.
  await query('update public.listings set deleted_at = now() where owner_id = any($1::uuid[])', [
    made,
  ]);
  await query('delete from public.listings where owner_id = any($1::uuid[])', [made]);
  await query('delete from auth.users where id = any($1::uuid[]) or phone = any($2::text[])', [
    made,
    [phone.slice(1), appealPhone.slice(1)],
  ]);
});

/** A signed-in member looking for a room who finished onboarding; returns the Supabase session. */
async function onboardedUser(page: Page, ph = phone): Promise<{ access_token: string }> {
  const sb = supabaseConfig();
  const auth = (path: string, data: object) =>
    page.request.post(`${sb.url}/auth/v1/${path}`, { headers: { apikey: sb.anon }, data });
  expect((await auth('otp', { phone: ph })).ok()).toBe(true);
  const { otp } = (await (
    await page.request.post(`${API}/dev/sms-outbox/latest`, { data: { phone: ph } })
  ).json()) as { otp: string };
  const sessionRes = await auth('verify', { type: 'sms', phone: ph, token: otp });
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
        device: { deviceId: 'e2e-notifications-web', platform: 'web', appVersion: '0.1.0' },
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

test('notifications: badge, centre, open, mark all read, settings', async ({ page }) => {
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
  await query(
    `insert into public.notifications (user_id, type, title_key, params, deep_link, created_at) values
       ($1, 'listing.expiring', 'notifications.listing.expiring', '{}', 'flatrimony://my-flat', now() - interval '2 hours'),
       ($1, 'meetup.reminder_hour', 'notifications.meetup.reminderHour', '{}', null, now() - interval '1 hour'),
       ($1, 'match.created', 'notifications.match.created', jsonb_build_object('matchId', $2::text), 'flatrimony://matches/' || $2, now())`,
    [viewer, withAsha],
  );
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));

  await test.step('the Profile tab and its row show 3 unread', async () => {
    await page.goto('/profile');
    await expect(page.getByTestId('notifications-row')).toContainText(
      inbox.unread.replace('{count}', '3'),
    );
    await shot(page, 'profile');
  });

  await test.step('the centre: newest first, unread marked; opening one opens its chat', async () => {
    await page.getByTestId('notifications-row').click();
    const list = page.getByTestId('inbox-list');
    await expect(list.getByRole('button')).toHaveCount(3);
    await expect(list.getByRole('button').first()).toContainText(
      messages.en.notifications.match.created,
    );
    await expect(list.getByRole('button').first()).toHaveAttribute('aria-label', /Unread/);
    await shot(page, 'centre');
    await list.getByRole('button').first().click();
    await expect(page).toHaveURL(new RegExp(`/chat/${withAsha}$`));
    const read = await query(
      `select count(*)::int as n from public.notifications where user_id = $1 and read_at is null`,
      [viewer],
    );
    expect(read.rows[0]!.n).toBe(2);
  });

  await test.step('mark all as read: the count goes', async () => {
    await page.goto('/profile/notifications');
    await page.getByTestId('inbox-mark-all').click();
    await expect(page.getByTestId('inbox-mark-all')).toHaveCount(0);
    await page.goto('/profile');
    await expect(page.getByTestId('notifications-row')).toContainText(inbox.settings);
  });

  await test.step('settings: mute listings, quiet hours from 10:30 PM, saved', async () => {
    await page.goto('/profile/notification-settings');
    await expect(page.getByText(ns.safetyNote)).toBeVisible();
    await page.getByTestId('notify-listings').click();
    await page.getByTestId('quietStart-earlier').click();
    await expect(page.getByTestId('quietStart-value')).toHaveText('10:30 PM');
    await shot(page, 'settings');
    await page.getByTestId('notification-settings-save').click();
    await expect(page.getByText(ns.saved)).toBeVisible();
    const saved = await query(
      `select muted_categories, to_char(quiet_start, 'HH24:MI') as start from public.notification_settings where user_id = $1`,
      [viewer],
    );
    expect(saved.rows[0]).toEqual({ muted_categories: ['listings'], start: '22:30' });
  });
});

test('appeal: a decision on the account is appealed once from its notification (PRD §9.4)', async ({
  page,
}) => {
  const session = await onboardedUser(page, appealPhone);
  const viewer = (await query('select id from auth.users where phone = $1', [appealPhone.slice(1)]))
    .rows[0]!.id as string;
  const action = (
    await query(
      `insert into private.moderation_actions (target_user, action, reason, actor_role)
       values ($1, 'warn', 'Asked for a token payment', 'system') returning id`,
      [viewer],
    )
  ).rows[0]!.id as string;
  await query(
    `insert into public.notifications (user_id, type, title_key, params, deep_link)
     values ($1, 'account.warning', 'notifications.account.warning',
             jsonb_build_object('actionId', $2::text), 'flatrimony://notifications')`,
    [viewer, action],
  );
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  const appeal = messages.en.appeal;
  const row = page.getByTestId('inbox-list').getByRole('button', {
    name: new RegExp(messages.en.notifications.account.warning.slice(0, 30)),
  });

  await test.step('the notice offers an appeal and opens it', async () => {
    await page.goto('/profile/notifications');
    await expect(row).toContainText(appeal.action);
    await shot(page, 'appeal-notice');
    await row.click();
    await expect(page.getByRole('heading', { name: appeal.title })).toBeVisible();
  });

  await test.step('an empty appeal is refused; a written one is sent', async () => {
    await page.getByTestId('appeal-send').click();
    await expect(page.getByText(appeal.tooShort)).toBeVisible();
    await page.getByTestId('appeal-message').fill('I never asked anyone for money.');
    await shot(page, 'appeal-form');
    await page.getByTestId('appeal-send').click();
    await expect(page.getByText(appeal.sent)).toBeVisible();
    const made = await query(
      `select count(*)::int as n from public.appeals where user_id = $1 and action_id = $2`,
      [viewer, action],
    );
    expect(made.rows[0]!.n).toBe(1);
  });

  await test.step('a second appeal of the same decision says it was already made', async () => {
    await page.goto('/profile/notifications');
    await row.click();
    await page.getByTestId('appeal-message').fill('Again');
    await page.getByTestId('appeal-send').click();
    await expect(page.getByText(appeal.already)).toBeVisible();
  });
});

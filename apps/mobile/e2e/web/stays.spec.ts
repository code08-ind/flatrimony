/**
 * Stays (v1.1; FR-PASS-02; docs/05 §8.16) on the app's web build against the real local stack:
 * confirming a stay a flatmate started (Profile → Your stay), moving out (the stay ends with one
 * member left), and starting one from a Rishta pakka chat, then calling it off.
 *
 * The viewer signs in and onboards through the API and is marked DigiLocker-verified in the
 * database; the other members, the matches and Riya's stay are written straight into it. Every run
 * removes what it made.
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
const s = messages.en.stay;
const mt = messages.en.meetup;
const rv = messages.en.review;
const pp = messages.en.discover.detail.passport;
const mp = messages.en.passport;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `stay-${name}.png`) });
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
        device: { deviceId: 'e2e-stay-web', platform: 'web', appVersion: '0.1.0' },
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

async function movingInMatch(viewer: string, other: string): Promise<string> {
  const [a, b] = viewer < other ? [viewer, other] : [other, viewer];
  const res = await query(
    `insert into public.matches (user_a, user_b, kind, score, breakdown, status)
     values ($1, $2, 'person', 86, $3::jsonb, 'moving_in') returning id`,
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

/** Today in India time, moved by `days`, as YYYY-MM-DD. */
const istDay = (days: number) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

test('a stay: confirm one a flatmate started, move out, start one from a chat and call it off', async ({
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
  const asha = await member('Asha');
  const riya = await member('Riya');
  const withAsha = await movingInMatch(viewer, asha);
  const withRiya = await movingInMatch(viewer, riya);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  page.on('dialog', (d) => void d.accept());

  await test.step('Riya started a stay: confirm it from Profile → Your stay', async () => {
    const stayId = (
      await query(
        `insert into public.stays (origin_match_id, started_on, created_by)
         values ($1, $2::date, $3) returning id`,
        [withRiya, istDay(-30), riya],
      )
    ).rows[0]!.id as string;
    await query(
      `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at) values
         ($1, $2, $4::date, now()), ($1, $3, $4::date, null)`,
      [stayId, riya, viewer, istDay(-30)],
    );
    await page.goto('/profile');
    await page.getByTestId('stay-row').click();
    await expect(page.getByTestId('stay-confirm')).toContainText(
      s.confirmTitle.replace('{name}', 'Riya').split(' {date}')[0]!,
    );
    await expect(page.getByTestId('stay-status')).toHaveText(s.status.pending_confirmation);
    await shot(page, 'confirm');
    await page.getByTestId('stay-confirm-button').click();
    await expect(page.getByTestId('stay-status')).toHaveText(s.status.active);
    await expect(page.getByTestId(`stay-member-${viewer}`)).toContainText(s.confirmed);
    const row = await query('select status from public.stays where id = $1', [stayId]);
    expect(row.rows).toEqual([{ status: 'active' }]);
    await shot(page, 'active');
  });

  await test.step('move out a day early: with one member left the stay ends', async () => {
    await page.getByTestId('stay-earlier').click();
    await page.getByTestId('stay-move-out-button').click();
    await expect(page.getByTestId('stay-status')).toHaveText(s.status.ended);
    const row = await query(
      `select s.status, s.ended_on::text as ended_on from public.stays s
        where s.origin_match_id = $1`,
      [withRiya],
    );
    expect(row.rows).toEqual([{ status: 'ended', ended_on: istDay(-1) }]);
    await shot(page, 'ended');
    await page.reload();
    await expect(page.getByTestId('stay-empty')).toHaveText(s.empty);
  });

  await test.step('moving out opened a review: answer for Riya, hidden until she answers too', async () => {
    await page.getByTestId('stay-review-open').click();
    await expect(page.getByTestId(`review-member-${riya}`)).toContainText(
      rv.about.replace('{name}', 'Riya'),
    );
    const tidy = page.getByTestId(`review-${riya}-tidy`);
    await tidy.getByRole('radio', { name: rv.yes }).click();
    await page.getByTestId(`review-${riya}-night_owl`).getByRole('radio', { name: rv.no }).click();
    await page.getByTestId(`review-reference-${riya}`).fill('Short');
    await expect(page.getByText(rv.referenceShort)).toBeVisible();
    await page
      .getByTestId(`review-reference-${riya}`)
      .fill('Riya kept the kitchen spotless and always paid rent on time.');
    await shot(page, 'review');
    await page.getByTestId('review-submit').click();
    await expect(page.getByTestId('review-submitted')).toContainText('Waiting for 1 flatmate');
    const given = await query(
      `select hc.tag_id, hc.verdict from public.habit_confirmations hc
        where hc.from_user = $1 order by hc.tag_id`,
      [viewer],
    );
    expect(given.rows).toEqual([
      { tag_id: 'night_owl', verdict: 'disputed' },
      { tag_id: 'tidy', verdict: 'confirmed' },
    ]);
    await shot(page, 'review-submitted');

    // Riya answers too (as the API would): the round is revealed.
    const roundId = (
      await query(
        `select rr.id from public.review_rounds rr join public.stays s on s.id = rr.stay_id
          where s.origin_match_id = $1`,
        [withRiya],
      )
    ).rows[0]!.id as string;
    await query(`update public.review_round_members set submitted_at = now() where round_id = $1`, [
      roundId,
    ]);
    await query(`update public.review_rounds set revealed_at = now() where id = $1`, [roundId]);
  });

  await test.step("Riya's profile shows the confirmed habit and the reference (they still match)", async () => {
    await page.goto(`/profiles/${riya}`);
    await expect(page.getByTestId('detail-passport')).toContainText('Tidy · 1');
    await expect(page.getByTestId('detail-passport')).not.toContainText('Night owl');
    await expect(page.getByTestId('detail-references')).toContainText(
      'Riya kept the kitchen spotless and always paid rent on time.',
    );
    await expect(page.getByTestId('detail-references')).toContainText(pp.referencesTitle);
    await page.getByTestId('detail-references').scrollIntoViewIfNeeded();
    await shot(page, 'references');
  });

  await test.step('Riya wrote about the viewer: it shows on their own Passport, and they flag it', async () => {
    const roundId = (
      await query(
        `select rr.id from public.review_rounds rr join public.stays s on s.id = rr.stay_id
          where s.origin_match_id = $1`,
        [withRiya],
      )
    ).rows[0]!.id as string;
    const refId = (
      await query(
        `insert into public.flatmate_references (round_id, from_user, to_user, body)
         values ($1, $2, $3, 'Ritu threw loud parties every weekend and never cleaned.') returning id`,
        [roundId, riya, viewer],
      )
    ).rows[0]!.id as string;
    await page.goto('/profile');
    await page.getByTestId('passport-row').click();
    const item = page.getByTestId(`passport-item-${refId}`);
    await expect(item).toContainText('Ritu threw loud parties every weekend and never cleaned.');
    await item.getByTestId('passport-flag').click();
    await item.getByRole('radio', { name: mp.reasonAbusive }).click();
    await item.getByTestId('passport-flag-details').fill('We never had a party.');
    await shot(page, 'passport-flag');
    await item.getByTestId('passport-flag-send').click();
    await expect(item.getByTestId('passport-flagged')).toHaveText(mp.flagged);
    const report = await query(
      `select target_type::text, target_user_id, reason::text, details from public.reports
        where target_id = $1`,
      [refId],
    );
    expect(report.rows).toEqual([
      {
        target_type: 'reference',
        target_user_id: riya,
        reason: 'harassment',
        details: 'We never had a party.',
      },
    ]);
    await shot(page, 'passport-flagged');
  });

  await test.step('Rishta pakka with Asha: start a stay from the chat, then call it off', async () => {
    await page.goto(`/chat/${withAsha}`);
    await expect(page.getByTestId('decision-pakka')).toContainText(mt.decision.pakka);
    await page.getByTestId('stay-open').click();
    await expect(page.getByTestId('stay-start')).toContainText(
      s.startTitle.replace('{name}', 'Asha'),
    );
    await page.getByTestId('stay-later').click();
    await page.getByTestId('stay-later').click();
    await shot(page, 'start');
    await page.getByTestId('stay-start-button').click();
    await expect(page.getByTestId('stay-status')).toHaveText(s.status.pending_confirmation);
    await expect(page.getByTestId('stay-waiting')).toHaveText(
      s.waitingFor.replace('{name}', 'Asha'),
    );
    const row = await query(
      `select started_on::text as started_on, created_by from public.stays where origin_match_id = $1`,
      [withAsha],
    );
    expect(row.rows).toEqual([{ started_on: istDay(2), created_by: viewer }]);
    const told = await query(
      `select type, params ->> 'stayId' is not null as has_id from public.notifications
        where user_id = $1 and type like 'stay.%'`,
      [asha],
    );
    expect(told.rows).toEqual([{ type: 'stay.confirm_requested', has_id: true }]);
    await shot(page, 'waiting');
    await page.getByTestId('stay-call-off').click();
    await expect(page.getByTestId('stay-empty')).toBeHidden();
    await expect(page.getByTestId('stay-start')).toBeVisible();
    expect(
      (await query('select 1 from public.stays where origin_match_id = $1', [withAsha])).rows,
    ).toHaveLength(0);
  });
});

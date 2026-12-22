/**
 * Shared set-up for the website's member pages (Discover, Rishtas, …) against the real local
 * stack: a signed-in, onboarded member (Supabase Auth with the dev SMS outbox, the API, then the
 * session handed to this site like the sign-in page does), other members and rooms written
 * straight into the database (triggers off for that transaction, as the API's integration tests
 * do), axe, and screenshots. Every run removes what it made (`cleanUp`).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import pg from 'pg';
import { expect } from './fixtures';

export const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
export async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SCREENSHOTS;
  if (!dir) return;
  await page.waitForTimeout(300); // dialogs open
  await page.screenshot({ path: join(dir, `web-${name}.png`), fullPage: true });
}

export async function query(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

/** Statements in one transaction with triggers off (test data without photos or identity records). */
export async function seed(statements: [string, unknown[]][]) {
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

/** No serious or critical WCAG 2.1 A/AA problems on the page (docs/03 §8.1). */
export async function accessible(page: Page) {
  // After moving between pages the title arrives a moment after the content.
  await expect(page).toHaveTitle(/\S/);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)).toEqual([]);
}

/** Members made by this run (other members, and the signed-in one), removed by cleanUp. */
const made: string[] = [];
const phones: string[] = [];

export async function cleanUp() {
  // Stays first (their members' rows go with the users, the stay itself does not).
  await query(
    `delete from public.stays where id in (select stay_id from public.stay_members where user_id = any($1::uuid[])
       or user_id in (select id from auth.users where phone = any($2::text[])))`,
    [made, phones],
  );
  await query('update public.listings set deleted_at = now() where owner_id = any($1::uuid[])', [
    made,
  ]);
  await query('delete from public.listings where owner_id = any($1::uuid[])', [made]);
  await query('delete from auth.users where id = any($1::uuid[]) or phone = any($2::text[])', [
    made,
    phones,
  ]);
}

/** Another member, DigiLocker-verified (a woman), in area 1 with the viewer's budget and dates. */
export async function member(name: string, intent = 'need_room') {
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
export async function room(owner: string, gender = 'any') {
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

/** Supabase URL and anon key from the web app's local config (pnpm dev:secrets). */
function supabaseConfig() {
  const env = Object.fromEntries(
    readFileSync(join(import.meta.dirname, '../.env.local'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  );
  return {
    url: process.env.E2E_SUPABASE_URL ?? env.SUPABASE_URL!,
    anon: process.env.E2E_SUPABASE_ANON_KEY ?? env.SUPABASE_ANON_KEY!,
  };
}

/**
 * A member who finished onboarding, signed in to this site (HttpOnly cookies). Returns their id
 * and the API headers to act as them.
 */
export async function signedInMember(
  page: Page,
  baseURL: string,
  { name, intent }: { name: string; intent: 'need_room' | 'have_room' },
) {
  const phone = `+9192${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  phones.push(phone.slice(1));
  const sb = supabaseConfig();
  const auth = (path: string, data: object) =>
    page.request.post(`${sb.url}/auth/v1/${path}`, { headers: { apikey: sb.anon }, data });
  expect((await auth('otp', { phone })).ok()).toBe(true);
  let otp: string | undefined;
  await expect
    .poll(async () => {
      const res = await page.request.post(`${API}/dev/sms-outbox/latest`, { data: { phone } });
      otp = res.ok() ? ((await res.json()) as { otp?: string }).otp : undefined;
      return otp;
    })
    .toMatch(/^\d{6}$/);
  const verified = await auth('verify', { type: 'sms', phone, token: otp });
  expect(verified.ok(), `verify: ${verified.status()}`).toBe(true);
  const session = (await verified.json()) as { access_token: string; refresh_token: string };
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
        displayName: name,
        dateOfBirth: '1999-01-01',
        intent,
        category: 'professional',
        locale: 'en',
        consents: [
          { purpose: 'terms', version: 'dev-draft' },
          { purpose: 'privacy', version: 'dev-draft' },
        ],
        device: { deviceId: `e2e-web-${randomUUID()}`, platform: 'web', appVersion: '0.1.0' },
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
    expect(res.ok(), `${path}: ${res.status()}`).toBe(true);
  }
  const handed = await page.request.post('/api/session', {
    headers: { origin: new URL(baseURL).origin },
    data: { accessToken: session.access_token, refreshToken: session.refresh_token },
  });
  expect(handed.status()).toBe(204);
  const id = (await query('select id from auth.users where phone = $1', [phone.slice(1)])).rows[0]!
    .id as string;
  return { id, headers };
}

/** A person match between the viewer and another member (score 86), as the API would make it. */
export async function matchWith(viewer: string, other: string): Promise<string> {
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

/** A message in a match, written as `sender` (flagged: the scam warning for its recipient). */
export async function say(matchId: string, sender: string, body: string, flagged = false) {
  const res = await query(
    `insert into public.messages (match_id, sender_id, body, client_id, is_flagged)
     values ($1, $2, $3, $4, $5) returning id`,
    [matchId, sender, body, randomUUID(), flagged],
  );
  return res.rows[0].id as string;
}

/** Marks a member DigiLocker-verified (a woman), or not. */
export async function setVerified(userId: string, verified: boolean) {
  await seed([
    [
      verified
        ? `update public.profiles set is_identity_verified = true, verified_gender = 'female' where id = $1`
        : `update public.profiles set is_identity_verified = false, verified_gender = null where id = $1`,
      [userId],
    ],
  ]);
}

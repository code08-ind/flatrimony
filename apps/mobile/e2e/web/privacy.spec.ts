/**
 * Your data and account (T6.5; FR-PRIV-01, 02; docs/06 §8.13) on the app's web build against the
 * real local stack: asking for a copy of your data (preparing, then ready with download links once
 * the worker has built it), and deleting the account with a new code to your phone, which hides
 * it at once, queues the purge for 30 days later and signs the app out.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const pv = messages.en.privacy;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `privacy-${name}.png`) });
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

const phone = `+9183${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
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
  // The member this run signed up (their rows cascade).
  await query('delete from auth.users where phone = $1', [phone.slice(1)]);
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
        device: { deviceId: 'e2e-privacy-web', platform: 'web', appVersion: '0.1.0' },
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

test('privacy: download your data, then delete the account', async ({ page }) => {
  test.setTimeout(120_000);
  const session = await onboardedUser(page);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));

  await test.step('ask for your data: preparing, then ready with links', async () => {
    await page.goto('/profile');
    await page.getByTestId('privacy-row').click();
    await page.getByTestId('export-request').click();
    await expect(page.getByTestId('privacy-export')).toContainText(pv.export.pending);
    const id = (await query('select id from private.data_exports where user_id = $1', [viewer]))
      .rows[0]!.id as string;
    // The worker's export.build (tested on its own): files in place, ready for 7 days.
    await query(
      `update private.data_exports set status = 'ready', ready_at = now(), expires_at = now() + interval '7 days',
         files = $2::jsonb where id = $1`,
      [id, JSON.stringify([{ path: `${viewer}/${id}/data.json`, kind: 'data' }])],
    );
    // The storage API signs only objects it holds: register the file as the worker's upload does.
    await query(
      `insert into storage.objects (bucket_id, name, metadata) values ('data-exports', $1, '{"mimetype":"application/json"}'::jsonb)`,
      [`${viewer}/${id}/data.json`],
    );
    await page.reload();
    await expect(page.getByTestId('export-file-0')).toContainText(pv.export.data);
    await shot(page, 'export');
  });

  await test.step('delete the account with a new code: hidden, purge queued, signed out', async () => {
    await page.getByTestId('delete-start').click();
    // The sign-up code went out seconds ago: wait out the 30-second per-number resend interval
    // (auth.sms.max_frequency), as a member would have long since.
    await page.waitForTimeout(31_000);
    await page.getByTestId('delete-send-code').click();
    await expect(page.getByTestId('delete-code')).toBeVisible();
    const { otp } = (await (
      await page.request.post(`${API}/dev/sms-outbox/latest`, { data: { phone } })
    ).json()) as { otp: string };
    await page.getByTestId('delete-code').fill(otp);
    await shot(page, 'delete');
    await page.getByTestId('delete-confirm').click();
    await expect(page).toHaveURL(/\/welcome$/, { timeout: 15_000 });
    const gone = await query(
      'select deleted_at is not null as deleted from public.profiles where id = $1',
      [viewer],
    );
    expect(gone.rows[0]).toEqual({ deleted: true });
    const job = await query(
      `select count(*)::int as n from private.jobs where kind = 'account.purge' and payload ->> 'userId' = $1`,
      [viewer],
    );
    expect(job.rows[0]!.n).toBe(1);
    // The object row this test registered (storage guards direct deletes; viewer is a uuid).
    await query(
      `begin; set local storage.allow_delete_query = 'true';
       delete from storage.objects where bucket_id = 'data-exports' and name like '${viewer}/%'; commit;`,
    );
    await query(
      `delete from private.jobs where kind = 'account.purge' and payload ->> 'userId' = $1`,
      [viewer],
    );
  });
});

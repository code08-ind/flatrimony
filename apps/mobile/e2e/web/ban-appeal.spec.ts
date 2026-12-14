/**
 * A banned member appeals from the sign-in screen (docs/07 S5) on the app's web build against the
 * real local stack: an admin bans the member through the admin API (so the number's ban is the real
 * HMAC), the member's number is refused a sign-in code and offered an appeal, a code to the number
 * opens the appeal, and coming back later shows it is waiting for a decision.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const API = process.env.E2E_API_URL ?? 'http://localhost:8080';
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const en = messages.en;
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `ban-appeal-${name}.png`) });
};

const national = () => `97${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const adminNational = national();
const memberNational = national();
const phones = [adminNational, memberNational].map((n) => `91${n}`);

async function query(text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await client.query(text, values);
  } finally {
    await client.end();
  }
}

function supabaseConfig() {
  const env = Object.fromEntries(
    readFileSync(join(__dirname, '../../.env.local'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  );
  return { url: env.EXPO_PUBLIC_SUPABASE_URL!, anon: env.EXPO_PUBLIC_SUPABASE_ANON_KEY! };
}

/** The latest code the mock SMS provider "sent" to this number (local dev outbox). */
async function latestCode(page: Page, phone: string, not?: string): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(
      async () => {
        const res = await page.request.post(`${API}/dev/sms-outbox/latest`, { data: { phone } });
        code = res.ok() ? ((await res.json()) as { otp?: string }).otp : undefined;
        return code && code !== not ? code : undefined;
      },
      { message: 'the code reached the dev outbox', timeout: 15_000 },
    )
    .toMatch(/^\d{6}$/);
  return code!;
}

/** Signs a number in through Supabase Auth; returns the user id and access token. */
async function signIn(page: Page, n: string): Promise<{ id: string; token: string; code: string }> {
  const sb = supabaseConfig();
  const phone = `+91${n}`;
  const auth = (path: string, data: object) =>
    page.request.post(`${sb.url}/auth/v1/${path}`, { headers: { apikey: sb.anon }, data });
  expect((await auth('otp', { phone })).ok()).toBe(true);
  const code = await latestCode(page, phone);
  const res = await auth('verify', { type: 'sms', phone, token: code });
  expect(res.ok(), `verify: ${res.status()}`).toBe(true);
  const s = (await res.json()) as { access_token: string; user: { id: string } };
  return { id: s.user.id, token: s.access_token, code };
}

async function keypad(page: Page, digits: string) {
  for (const d of digits) await page.getByTestId(`key-${d}`).last().click();
}

test.afterAll(async () => {
  const users = (
    await query('select id from auth.users where phone = any($1::text[])', [phones])
  ).rows.map((r) => r.id as string);
  if (users.length === 0) return;
  await query(
    `begin; set local app.audit_purge = 'on';
     delete from private.banned_identities where action_id in
       (select id from private.moderation_actions where target_user = any('{${users.join(',')}}'::uuid[]));
     delete from private.moderation_actions where target_user = any('{${users.join(',')}}'::uuid[])
       or actor_id = any('{${users.join(',')}}'::uuid[]);
     delete from private.audit_log where actor_id = any('{${users.join(',')}}'::uuid[])
       or target_id = any('{${users.join(',')}}'::text[]);
     commit;`,
  );
  await query('delete from auth.users where id = any($1::uuid[])', [users]);
});

test('a banned member appeals from the sign-in screen, and later sees it waiting', async ({
  page,
}) => {
  const memberPhone = `+91${memberNational}`;
  // The outbox keeps the latest code per number: the sign-in code until the appeal's arrives.
  let signInCode = '';

  await test.step('an admin bans the member', async () => {
    const admin = await signIn(page, adminNational);
    await query(`insert into private.staff_roles (user_id, role) values ($1, 'admin')`, [admin.id]);
    const member = await signIn(page, memberNational);
    signInCode = member.code;
    await query(
      `insert into public.profiles (id, display_name, intent) values ($1, 'Ravi', 'need_room')`,
      [member.id],
    );
    const ban = await page.request.post(`${API}/v1/admin/users/${member.id}/ban`, {
      headers: { authorization: `Bearer ${admin.token}` },
      data: { reason: 'Asked members for token money' },
    });
    expect(ban.ok(), `ban: ${ban.status()} ${(await ban.text()).slice(0, 200)}`).toBe(true);
  });

  await test.step('the number is refused a code and offered an appeal', async () => {
    await page.goto('/');
    await page.getByTestId('continue-en').click();
    await keypad(page, memberNational);
    await page.getByTestId('send-code').click();
    await expect(page.getByText(en.auth.errors.banned)).toBeVisible();
    await shot(page, 'refused');
    await page.getByTestId('ban-appeal').click();
    await expect(page.getByRole('heading', { name: en.banAppeal.title })).toBeVisible();
  });

  let first = '';
  await test.step('a code to the number opens the appeal; a wrong code does not', async () => {
    await page.getByTestId('ban-appeal-send-code').click();
    first = await latestCode(page, memberPhone, signInCode);
    await page.getByTestId('ban-appeal-code').fill(first === '000000' ? '111111' : '000000');
    await page.getByTestId('ban-appeal-verify').click();
    await expect(page.getByText(en.banAppeal.codeInvalid)).toBeVisible();
    await page.getByTestId('ban-appeal-code').fill(first);
    await page.getByTestId('ban-appeal-verify').click();
    await expect(page.getByTestId('ban-appeal-message')).toBeVisible();
  });

  await test.step('the appeal is sent', async () => {
    await page.getByTestId('ban-appeal-message').fill('I never asked anyone for money.');
    await shot(page, 'write');
    await page.getByTestId('ban-appeal-submit').click();
    await expect(page.getByText(en.banAppeal.sent)).toBeVisible();
    const made = await query(
      `select a.status::text as status, m.action::text as action
         from public.appeals a join private.moderation_actions m on m.id = a.action_id
        where a.user_id = (select id from auth.users where phone = $1)`,
      [memberPhone.slice(1)],
    );
    expect(made.rows).toEqual([{ status: 'open', action: 'ban' }]);
  });

  await test.step('later: the appeal is waiting for a decision', async () => {
    // The minute between codes is the API's; let the next one go now.
    await query(
      `update private.ban_appeal_codes set last_sent_at = now() - interval '2 minutes'
        where user_id = (select id from auth.users where phone = $1)`,
      [memberPhone.slice(1)],
    );
    await page.goto('/');
    await page.getByTestId('continue-en').click();
    await keypad(page, memberNational);
    await page.getByTestId('send-code').click();
    await page.getByTestId('ban-appeal').click();
    await page.getByTestId('ban-appeal-send-code').click();
    await page.getByTestId('ban-appeal-code').fill(await latestCode(page, memberPhone, first));
    await page.getByTestId('ban-appeal-verify').click();
    await expect(page.getByText(en.banAppeal.statusOpen)).toBeVisible();
    await shot(page, 'status');
  });
});

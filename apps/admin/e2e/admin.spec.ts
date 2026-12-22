/**
 * The admin app end to end (T6.2; FR-ADM-01..04): an admin signs in with a code to their phone
 * (never a new account), sees the dashboard, works a report from the queue to a decision, and opens
 * the member, whose phone number is masked until revealed with a reason, which is audited.
 * Every page is checked for Content Security Policy violations (./fixtures) and the queue with axe.
 */
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import pg from 'pg';
import { expect, test } from './fixtures';

const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const API = process.env.E2E_API_URL ?? 'http://localhost:8080';

const tel = () => `9190${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const adminPhone = tel();
const ids = { admin: randomUUID(), asha: randomUUID(), rohan: randomUUID(), match: randomUUID() };
const rohanPhone = tel();
let reportId = '';

async function sql(text: string, values: unknown[] = []) {
  const c = new pg.Client({ connectionString: DATABASE_URL });
  await c.connect();
  try {
    return await c.query(text, values);
  } finally {
    await c.end();
  }
}

test.beforeAll(async () => {
  // An admin (the founder's SQL), two members, their chat and a report about one of them.
  await sql(
    `insert into auth.users (instance_id, id, aud, role, phone, phone_confirmed_at, created_at, updated_at,
       raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change_token_new,
       email_change, phone_change, phone_change_token, email_change_token_current, reauthentication_token)
     values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2, now(), now(), now(),
       '{"provider":"phone","providers":["phone"]}', '{}', '', '', '', '', '', '', '', '')`,
    [ids.admin, adminPhone],
  );
  await sql(`insert into private.staff_roles (user_id, role) values ($1, 'admin')`, [ids.admin]);
  const c = new pg.Client({ connectionString: DATABASE_URL });
  await c.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    await c.query(
      `insert into auth.users (id, aud, role, phone) values ($1, 'authenticated', 'authenticated', $3),
         ($2, 'authenticated', 'authenticated', $4)`,
      [ids.asha, ids.rohan, tel(), rohanPhone],
    );
    await c.query(
      `insert into public.profiles (id, display_name, intent) values ($1, 'Asha', 'need_room'), ($2, 'Rohan', 'have_room')`,
      [ids.asha, ids.rohan],
    );
    const [a, b] = ids.asha < ids.rohan ? [ids.asha, ids.rohan] : [ids.rohan, ids.asha];
    await c.query(
      `insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
       values ($1, $2, $3, 'person', 80, '{}', 'chatting')`,
      [ids.match, a, b],
    );
    await c.query('commit');
  } finally {
    await c.end();
  }
  const msg = await sql(
    `insert into public.messages (match_id, sender_id, body, client_id) values ($1, $2, 'Pay a token first', gen_random_uuid())
     returning id`,
    [ids.match, ids.rohan],
  );
  const r = await sql(
    `insert into public.reports (reporter_id, target_type, target_id, target_user_id, match_id, reason, details, priority)
     values ($1, 'message', $2, $3, $4, 'scam_payment', 'Asked for money before a visit', 2) returning id`,
    [ids.asha, msg.rows[0].id, ids.rohan, ids.match],
  );
  reportId = r.rows[0].id as string;
});

/** The scenario question this run adds (FR-ADM-07), removed afterwards. */
const scenarioId = `e2e_scenario_${Date.now()}`;

test.afterAll(async () => {
  const people = Object.values(ids);
  // Moderation actions are kept for the record: removing test ones needs the purge flag (uuids only).
  const list = `'{${people.join(',')}}'::uuid[]`;
  await sql(
    `begin; set local app.audit_purge = 'on';
     delete from private.moderation_actions where target_user = any(${list}) or actor_id = any(${list}); commit;`,
  );
  // The audit lines this run wrote (staff decisions, the reveal), also kept for the record.
  await sql(
    `begin; set local app.audit_purge = 'on';
     delete from private.audit_log where actor_id = any(${list}) or target_id = any(${list}::text[]); commit;`,
  );
  await sql('delete from ref.scenario_questions where id = $1', [scenarioId]);
  await sql('delete from public.reports where reporter_id = any($1::uuid[])', [people]);
  await sql('delete from auth.users where id = any($1::uuid[])', [people]);
});

test('an admin signs in, decides a report, reveals a number with a reason and changes a lost one', async ({
  page,
}) => {
  await test.step('sign in with a code to the phone', async () => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.getByTestId('phone').fill(adminPhone.slice(2));
    await page.getByTestId('send-code').click();
    await expect(page.getByTestId('code')).toBeVisible();
    let otp: string | undefined;
    await expect
      .poll(
        async () => {
          const res = await page.request.post(`${API}/dev/sms-outbox/latest`, {
            data: { phone: adminPhone },
          });
          otp = res.ok() ? ((await res.json()) as { otp?: string }).otp : undefined;
          return otp;
        },
        { message: 'OTP reached the dev outbox', timeout: 15_000 },
      )
      .toMatch(/^\d{6}$/);
    await page.getByTestId('code').fill(otp!);
    await page.getByTestId('verify').click();
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  });

  await test.step('the report queue, accessible, and the report with its chat', async () => {
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    await expect(page.getByTestId('report-queue')).toBeVisible();
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    await page.goto(`/reports/${reportId}`);
    await expect(page.getByTestId('report-chat')).toContainText('Pay a token first');
  });

  await test.step('warn the member, with a reason', async () => {
    await page.getByTestId('decide-action').selectOption('warn');
    await page.getByTestId('decide-reason').fill('Asked for a token payment before a visit');
    await page.getByRole('button', { name: 'Record the decision' }).click();
    await expect(page.getByTestId('report-status')).toHaveText('actioned');
    const warned = await sql(
      `select count(*)::int as n from private.moderation_actions where target_user = $1 and action = 'warn'`,
      [ids.rohan],
    );
    expect(warned.rows[0].n).toBe(1);
  });

  await test.step('A decides the highlighted report from the queue, then the next is focused', async () => {
    // One open report per reporter and member: Asha reports Rohan, and Rohan Asha.
    const quick = async (reason: string, reporter: string, about: string) =>
      (
        await sql(
          `insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason, details, priority)
           values ($1, 'user', $2, $2, $3, 'From the queue', 3) returning id`,
          [reporter, about, reason],
        )
      ).rows[0].id as string;
    const first = await quick('spam', ids.asha, ids.rohan);
    await quick('other', ids.rohan, ids.asha);
    await page.getByRole('link', { name: 'Reports', exact: true }).click();
    const row = page.getByTestId(`report-row-${first}`);
    await row.focus();
    await expect(row).toHaveAttribute('aria-selected', 'true');

    // Escape closes the dialog without deciding.
    await page.keyboard.press('a');
    await expect(page.getByTestId('decide-dialog')).toBeVisible();
    const axe = await new AxeBuilder({ page }).include('dialog').analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('decide-dialog')).toBeHidden();
    await expect(row).toBeFocused();

    // A reason is required, then the report is decided and leaves the queue.
    await page.keyboard.press('a');
    await page.getByTestId('quick-decide-action').selectOption('dismiss');
    await page.getByRole('button', { name: 'Record the decision' }).click();
    await expect(page.getByTestId('decide-dialog').getByRole('alert')).toContainText('reason');
    await page.getByTestId('quick-decide-reason').fill('Not spam: an ordinary first message');
    await page.getByRole('button', { name: 'Record the decision' }).click();
    await expect(page.getByTestId('decide-dialog')).toBeHidden();
    await expect(row).toHaveCount(0);
    await expect(
      page.locator('[data-testid="report-queue"] tr[aria-selected="true"]'),
    ).toBeFocused();
    const decided = await sql(`select status::text from public.reports where id = $1`, [first]);
    expect(decided.rows[0].status).toBe('dismissed');
  });

  await test.step('a flagged Passport reference is shown and removed (FR-PASS-06)', async () => {
    const stay = (
      await sql(
        `insert into public.stays (status, started_on, ended_on, activated_at)
         values ('ended', current_date - 60, current_date - 5, now()) returning id`,
      )
    ).rows[0].id as string;
    await sql(
      `insert into public.stay_members (stay_id, user_id, joined_on, left_on, confirmed_at) values
         ($1, $2, current_date - 60, current_date - 5, now()), ($1, $3, current_date - 60, current_date - 5, now())`,
      [stay, ids.asha, ids.rohan],
    );
    const round = (
      await sql(
        `insert into public.review_rounds (stay_id, trigger, due_on, opened_at, reveal_at, revealed_at)
         values ($1, 'move_out', current_date - 5, now() - interval '5 days', now() + interval '9 days', now())
         returning id`,
        [stay],
      )
    ).rows[0].id as string;
    await sql(
      `insert into public.review_round_members (round_id, user_id) values ($1, $2), ($1, $3)`,
      [round, ids.asha, ids.rohan],
    );
    const ref = (
      await sql(
        `insert into public.flatmate_references (round_id, from_user, to_user, body)
         values ($1, $2, $3, 'Asha is the worst person I have ever met.') returning id`,
        [round, ids.rohan, ids.asha],
      )
    ).rows[0].id as string;
    const flagged = (
      await sql(
        `insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason, priority)
         values ($1, 'reference', $2, $3, 'harassment', 1) returning id`,
        [ids.asha, ref, ids.rohan],
      )
    ).rows[0].id as string;
    await page.goto(`/reports/${flagged}`);
    await expect(page.getByTestId('report-passport-item')).toContainText(
      'Asha is the worst person I have ever met.',
    );
    await page.getByTestId('decide-action').selectOption('remove_content');
    await page.getByTestId('decide-reason').fill('Abusive, not about living together');
    await page.getByRole('button', { name: 'Record the decision' }).click();
    await expect(page.getByTestId('report-status')).toHaveText('actioned');
    await expect(page.getByTestId('report-passport-item')).toContainText(
      'Removed from the Passport.',
    );
    const row = await sql(
      'select moderation_status::text as s from public.flatmate_references where id = $1',
      [ref],
    );
    expect(row.rows).toEqual([{ s: 'rejected' }]);
    await sql('delete from public.stays where id = $1', [stay]);
  });

  await test.step('the member: phone masked until revealed with a reason, which is audited', async () => {
    await page.goto(`/users/${ids.rohan}`);
    await expect(page.getByTestId('phone-masked')).toHaveText(`•••••••${rohanPhone.slice(-2)}`);
    await page.getByTestId('reveal-reason').fill('Safety follow-up on a scam report');
    await page.getByRole('button', { name: 'Reveal' }).click();
    await expect(page.getByTestId('revealed')).toHaveText(`+${rohanPhone}`);
    const audit = await sql(
      `select metadata ->> 'reason' as reason from private.audit_log where action = 'admin.pii.phone' and target_id = $1`,
      [ids.rohan],
    );
    expect(audit.rows).toEqual([{ reason: 'Safety follow-up on a scam report' }]);
  });

  await test.step('a new profile photo waits for a decision: rejected with a reason (FR-PROF-03)', async () => {
    const photo = (
      await sql(
        `insert into public.profile_photos (user_id, storage_path, position, created_at)
         values ($1::uuid, $1::text || '/' || gen_random_uuid() || '.webp', 0, now() - interval '9 years')
         returning id`,
        [ids.rohan],
      )
    ).rows[0].id as string;
    await page.getByRole('link', { name: 'Photos', exact: true }).click();
    const card = page.getByTestId(`photo-${photo}`);
    await expect(card).toContainText('Rohan');
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
    await card.getByRole('button', { name: "Reject Rohan's photo" }).click();
    await page.getByTestId(`reject-photo-${photo}-reason`).fill('Shows a phone number');
    await card.getByRole('button', { name: 'Reject the photo' }).click();
    await expect(card).toHaveCount(0);
    const row = await sql(
      'select moderation_status::text as s from public.profile_photos where id = $1',
      [photo],
    );
    expect(row.rows).toEqual([{ s: 'rejected' }]);
  });

  await test.step('an admin moves a member out of the home they live in', async () => {
    const stay = (
      await sql(
        `insert into public.stays (status, started_on, activated_at)
         values ('active', current_date - 30, now()) returning id`,
      )
    ).rows[0].id as string;
    await sql(
      `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at) values
         ($1, $2, current_date - 30, now()), ($1, $3, current_date - 30, now())`,
      [stay, ids.asha, ids.rohan],
    );
    await page.goto(`/users/${ids.rohan}`);
    const card = page.getByTestId('member-stay');
    await expect(card).toContainText('Lives with Asha');
    await page.getByTestId('remove-from-stay-reason').fill('Housemate asked for help; no answer');
    await card.getByRole('button', { name: 'Remove from this home' }).click();
    await expect(card).toHaveCount(0);
    const row = await sql('select status::text as s from public.stays where id = $1', [stay]);
    expect(row.rows).toEqual([{ s: 'ended' }]);
    await sql('delete from public.stays where id = $1', [stay]);
  });

  await test.step('a member who lost their number gets a new one; audited without it (FR-AUTH-03)', async () => {
    const digits = `97${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    await page.getByTestId('phone-change-number').fill(digits);
    await page.getByTestId('phone-change-reason').fill('Lost phone; identity checked on a call');
    await page.getByRole('button', { name: 'Change number' }).click();
    await expect(page.getByTestId('phone-change-done')).toContainText('Changed.');
    await expect(page.getByTestId('phone-masked')).toHaveText(`•••••••${digits.slice(-2)}`);
    const user = await sql('select phone from auth.users where id = $1', [ids.rohan]);
    expect(user.rows[0].phone).toBe(`91${digits}`);
    const audit = await sql(
      `select metadata from private.audit_log where action = 'admin.phone.change' and target_id = $1`,
      [ids.rohan],
    );
    expect(audit.rows[0].metadata.reason).toBe('Lost phone; identity checked on a call');
    expect(JSON.stringify(audit.rows)).not.toContain(digits);
  });

  await test.step('an admin prices Move Pass with a reason (FR-PAY-01)', async () => {
    const before =
      await sql(`select code::text, name_en, name_hi, price_paise::text, duration_days, is_active
      from ref.products where code = 'move_pass_30d'`);
    try {
      await page.goto('/config');
      const card = page.getByTestId('product-move_pass_30d');
      await card.getByTestId('product-move_pass_30d-price').fill('149');
      await card
        .getByTestId('product-move_pass_30d-form-reason')
        .fill('Launch price, founder approved');
      await card.getByRole('button', { name: 'Save price' }).click();
      await expect(card).toContainText('₹149');
      const row = await sql(
        `select price_paise::int as p from ref.products where code = 'move_pass_30d'`,
      );
      expect(row.rows).toEqual([{ p: 14900 }]);
    } finally {
      await sql(`delete from ref.products where code = 'move_pass_30d'`);
      for (const r of before.rows)
        await sql(
          `insert into ref.products (code, name_en, name_hi, price_paise, duration_days, is_active)
           values ($1::public.product_code, $2, $3, $4::bigint, $5, $6)`,
          [r.code, r.name_en, r.name_hi, r.price_paise, r.duration_days, r.is_active],
        );
    }
  });

  await test.step('an admin adds a scenario question in English and Hindi, with a reason (FR-ADM-07)', async () => {
    await page.goto('/config');
    const scenarios = page.getByTestId('scenarios');
    await expect(scenarios).toBeVisible();
    await scenarios.getByTestId('scenario-add').click();
    await page.getByTestId('scenario-new-id').fill(scenarioId);
    await page
      .getByTestId('scenario-new-prompt-en')
      .fill('Guests are over at midnight. What happens?');
    await page.getByTestId('scenario-new-prompt-hi').fill('आधी रात को मेहमान आए हैं। क्या होगा?');
    for (const [i, [id, en, hi]] of [
      ['fine', 'That is fine', 'ठीक है'],
      ['not_late', 'Not that late', 'इतनी देर से नहीं'],
    ].entries()) {
      const row = page.getByTestId(`scenario-new-option-${i}`);
      await row.getByLabel(`Option ${i + 1} id`).fill(id!);
      await row.getByLabel(`Option ${i + 1} in English`).fill(en!);
      await row.getByLabel(`Option ${i + 1} in Hindi`).fill(hi!);
    }
    await page.getByTestId('scenario-new-reason').fill('Founder-approved scenario');
    await page.getByRole('button', { name: 'Add question' }).click();
    await expect(page.getByTestId(`scenario-${scenarioId}`)).toContainText(
      'Guests are over at midnight. What happens?',
    );
    const row = await sql('select options from ref.scenario_questions where id = $1', [scenarioId]);
    expect(row.rows[0].options.map((o: { id: string }) => o.id)).toEqual(['fine', 'not_late']);
    const audit = await sql(
      `select metadata ->> 'reason' as reason from private.audit_log where action = 'admin.scenario.create' and target_id = $1`,
      [scenarioId],
    );
    expect(audit.rows).toEqual([{ reason: 'Founder-approved scenario' }]);
  });
});

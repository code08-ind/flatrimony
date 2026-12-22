/**
 * Ghar and the move-in log (v1.1; FR-MOVE-01, 02; docs/06 §8.14) on the app's web build against
 * the real local stack: the Ghar tab during an active stay, starting the log, a photo from the
 * camera (a file on the web) with a room and a note, and signing last so the log locks with its
 * fingerprint. Then the deposits, the house agreement (FR-HOME-04) with the deposits in it, and
 * the chore rota (FR-HOME-01), bills with UPI IDs (FR-HOME-02) and anonymous nudges (FR-HOME-03).
 *
 * The viewer signs in and onboards through the API; the flatmate, the stay and her signature are
 * written straight into the database. Every run removes what it made.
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
const g = messages.en.ghar;
const mi = messages.en.moveIn;
const dp = messages.en.deposits;
const ag = messages.en.agreement;
const hr = messages.en.houseRules;
const ch = messages.en.chores;
const bl = messages.en.bills;
const nd = messages.en.nudges;
/** Set E2E_SCREENSHOTS to a folder to keep screenshots of each screen (for review). */
const shots = process.env.E2E_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // sheets fade in
  await page.screenshot({ path: join(shots, `move-in-${name}.png`) });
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

/** A fresh phone number per test, so each test's member has their own rate-limit window. */
const newPhone = () => `+9189${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const phones: string[] = [];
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
  await query('delete from auth.users where id = any($1::uuid[]) or phone = any($2::text[])', [
    made,
    phones.map((p) => p.slice(1)),
  ]);
});

/** A signed-in member looking for a room who finished onboarding; returns the Supabase session. */
async function onboardedUser(page: Page, phone: string): Promise<{ access_token: string }> {
  phones.push(phone);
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
        device: { deviceId: 'e2e-move-in-web', platform: 'web', appVersion: '0.1.0' },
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

/** An active stay the viewer and `other` both confirmed, started 3 days ago. */
async function activeStay(viewer: string, other: string): Promise<string> {
  const id = (
    await query(
      `insert into public.stays (status, started_on, activated_at)
       values ('active', current_date - 3, now()) returning id`,
    )
  ).rows[0]!.id as string;
  await query(
    `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at) values
       ($1, $2, current_date - 3, now()), ($1, $3, current_date - 3, now())`,
    [id, viewer, other],
  );
  return id;
}

/** A small JPEG made on the page (a red rectangle), as the camera would give. */
async function jpeg(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 480;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#b33';
    ctx.fillRect(0, 0, 640, 480);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1]!;
  });
  return Buffer.from(b64, 'base64');
}

/** The viewer, verified, living with Asha in an active stay, signed in on the page. */
async function livingWithAsha(page: Page) {
  const phone = newPhone();
  const session = await onboardedUser(page, phone);
  const viewer = (await query('select id from auth.users where phone = $1', [phone.slice(1)]))
    .rows[0]!.id as string;
  await seed([
    [
      `update public.profiles set is_identity_verified = true, verified_gender = 'female' where id = $1`,
      [viewer],
    ],
  ]);
  const asha = await member('Asha');
  const stayId = await activeStay(viewer, asha);
  await page.addInitScript((value) => {
    localStorage.setItem('flatrimony.auth', value);
  }, JSON.stringify(session));
  page.on('dialog', (d) => void d.accept());
  return { viewer, asha, stayId };
}

test('ghar: the move-in log, photographed, signed by everyone and locked', async ({ page }) => {
  const { viewer, asha, stayId } = await livingWithAsha(page);

  await test.step('the Ghar tab shows during an active stay', async () => {
    await page.goto('/');
    await page.getByRole('tab', { name: g.title }).click();
    await expect(page.getByTestId('ghar-members')).toContainText('Asha');
    await expect(page.getByTestId('ghar-move-in-status')).toHaveText(g.moveInNone);
    await shot(page, 'ghar');
  });

  await test.step('start the log and photograph the kitchen', async () => {
    await page.getByTestId('ghar-move-in').click();
    await page.getByTestId('move-in-start').click();
    await page.getByTestId('move-in-room').fill('Kitchen');
    await page.getByTestId('move-in-note').fill('Crack in the left tile');
    const photo = await jpeg(page);
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('move-in-take').click();
    await (await chooser).setFiles({ name: 'kitchen.jpg', mimeType: 'image/jpeg', buffer: photo });
    await expect(page.getByText('Crack in the left tile')).toBeVisible({ timeout: 20_000 });
    const items = await query(
      `select i.room_label, octet_length(i.sha256) as hash_bytes from public.move_in_log_items i
         join public.move_in_logs l on l.id = i.log_id where l.stay_id = $1`,
      [stayId],
    );
    expect(items.rows).toEqual([{ room_label: 'Kitchen', hash_bytes: 32 }]);
    await shot(page, 'photo');
  });

  await test.step('Asha signed; the viewer signs last and the log locks', async () => {
    await query(
      `insert into public.move_in_log_signatures (log_id, user_id)
       select id, $2 from public.move_in_logs where stay_id = $1`,
      [stayId, asha],
    );
    await page.reload();
    await page.getByTestId('move-in-sign').click();
    await expect(page.getByTestId('move-in-locked')).toContainText(mi.locked.split(' {date}')[0]!);
    await expect(page.getByTestId('move-in-take')).toBeHidden();
    const row = await query(
      `select locked_at is not null as locked, octet_length(content_hash) as bytes
         from public.move_in_logs where stay_id = $1`,
      [stayId],
    );
    expect(row.rows).toEqual([{ locked: true, bytes: 32 }]);
    await shot(page, 'locked');
  });

  await test.step('export the signed log as a PDF (the print page carries the fingerprint)', async () => {
    await page.evaluate(() => {
      const w = window as unknown as { __pdf?: string; open: unknown };
      w.open = () => ({
        document: {
          write: (h: string) => {
            w.__pdf = h;
          },
          close: () => {},
        },
        focus: () => {},
        print: () => {},
      });
    });
    await page.getByTestId('move-in-export').click();
    const html = await page.waitForFunction(() => (window as unknown as { __pdf?: string }).__pdf);
    const text = (await html.jsonValue()) as string;
    const hash = (
      await query(
        `select encode(content_hash, 'hex') as h from public.move_in_logs where stay_id = $1`,
        [stayId],
      )
    ).rows[0]!.h as string;
    expect(text).toContain(hash);
    expect(text).toContain('Kitchen');
    expect(text).toContain('Crack in the left tile');
    expect(text).toContain('data:image/');
  });

  await test.step('deposits: record both shares; Asha confirms hers later', async () => {
    await page.goto('/ghar');
    await expect(page.getByTestId('ghar-deposits-status')).toHaveText(dp.tileNone);
    await page.getByTestId('ghar-deposits').click();
    await page.getByTestId('deposit-edit').click();
    await page.getByTestId(`deposit-amount-${viewer}`).fill('25000');
    await page.getByTestId(`deposit-paid-to-${viewer}`).fill('The owner, Mr Sharma');
    await page.getByTestId(`deposit-amount-${asha}`).fill('25000');
    await page.getByTestId(`deposit-paid-to-${asha}`).fill('The owner, Mr Sharma');
    await page.getByTestId('deposit-save').click();
    await expect(page.getByTestId(`deposit-${viewer}`)).toContainText(dp.confirmed);
    await expect(page.getByTestId(`deposit-${asha}`)).toContainText(dp.notConfirmed);
    await shot(page, 'deposits');
    const rows = await query(
      `select amount_inr, acknowledged_at is not null as ack from public.deposit_shares
        where stay_id = $1 order by user_id = $2 desc`,
      [stayId, viewer],
    );
    expect(rows.rows).toEqual([
      { amount_inr: 25000, ack: true },
      { amount_inr: 25000, ack: false },
    ]);
    await query(
      'update public.deposit_shares set acknowledged_at = now() where stay_id = $1 and user_id = $2',
      [stayId, asha],
    );
    await page.goto('/ghar');
    await expect(page.getByTestId('ghar-deposits-status')).toHaveText(dp.tileDone);
  });
});

test('ghar v1.2: the house agreement, chores, bills and nudges (FR-HOME-01..04)', async ({
  page,
}) => {
  const { viewer, asha, stayId } = await livingWithAsha(page);
  // The deposits are recorded and confirmed (the first test covers recording them).
  await query(
    `insert into public.deposit_shares (stay_id, user_id, amount_inr, paid_to, acknowledged_at)
     values ($1, $2, 25000, 'Owner', now()), ($1, $3, 25000, 'Owner', now())`,
    [stayId, viewer, asha],
  );
  await page.goto('/ghar');
  await test.step('house agreement: write it with the deposits in it; Asha signs', async () => {
    await expect(page.getByTestId('ghar-agreement-status')).toHaveText(ag.tileNone);
    await page.getByTestId('ghar-agreement').click();
    await expect(page.getByTestId('agreement-none')).toBeVisible();
    await page.getByTestId('agreement-edit').click();
    for (const option of [
      hr.options.with_notice,
      hr.options.rota,
      hr.options.equal,
      hr.options.after_10pm,
      hr.options.separate,
    ])
      await page.getByRole('radio', { name: option }).click();
    await page.getByTestId('agreement-notice').fill('45');
    await page.getByTestId('agreement-notes').fill('No smoking inside. Call 9876543210 first.');
    await page.getByTestId('agreement-save').click();
    const latest = page.getByTestId('agreement-latest');
    await expect(latest).toContainText(ag.version.replace('{version}', '1'));
    await expect(latest).toContainText('45 days');
    await expect(latest).toContainText(hr.options.with_notice);
    await expect(latest).toContainText('Asha: ₹25,000');
    await expect(latest).not.toContainText('9876543210');
    await expect(page.getByTestId('agreement-status')).toHaveText(
      ag.waitingFor.replace('{names}', 'Asha'),
    );
    await expect(page.getByTestId('agreement-sign')).toHaveCount(0);
    await shot(page, 'agreement');
    const rows = await query(
      `select a.id, a.terms->>'noticeDays' as notice, count(s.*)::int as signed
         from public.house_agreements a left join public.agreement_signatures s on s.agreement_id = a.id
        where a.stay_id = $1 group by a.id`,
      [stayId],
    );
    expect(rows.rows).toMatchObject([{ notice: '45', signed: 1 }]);
    await query('insert into public.agreement_signatures (agreement_id, user_id) values ($1, $2)', [
      rows.rows[0]!.id,
      asha,
    ]);
    await page.goto('/ghar');
    await expect(page.getByTestId('ghar-agreement-status')).toHaveText(ag.tileDone);
  });

  await test.step('chores: add the dishes, the viewer goes first, done passes it to Asha', async () => {
    await expect(page.getByTestId('ghar-chores-status')).toHaveText(ch.tileNone);
    await page.getByTestId('ghar-chores').click();
    await expect(page.getByTestId('chores-none')).toBeVisible();
    await page.getByTestId('chore-add').click();
    await page.getByTestId('chore-title').fill('Dishes');
    // Asha out and back in: her turn comes after the viewer's.
    await page.getByRole('checkbox', { name: 'Asha' }).click();
    await page.getByRole('checkbox', { name: 'Asha' }).click();
    await page.getByTestId('chore-save').click();
    const card = page.getByTestId('chore-Dishes');
    await expect(card.getByTestId('chore-turn')).toHaveText(`${ch.yourTurn} · ${ch.dueToday}`);
    await expect(card).toContainText(ch.then.replace('{names}', 'Asha'));
    await shot(page, 'chores');
    await card.getByTestId('chore-done').click();
    await expect(card.getByTestId('chore-turn')).toContainText(ch.upNext.replace('{name}', 'Asha'));
    await expect(card.getByTestId('chore-done')).toHaveCount(0);
    const told = await query(
      `select count(*)::int as n from public.notifications where user_id = $1 and type = 'stay.chore_turn'`,
      [asha],
    );
    expect(told.rows[0]!.n).toBe(1);
    await page.goto('/ghar');
    await expect(page.getByTestId('ghar-chores-status')).toHaveText('1 chore, none yours now');
  });

  await test.step('bills: the viewer pays Wi-Fi, Asha pays gas; settle both ways', async () => {
    await expect(page.getByTestId('ghar-bills-status')).toHaveText(bl.tileNone);
    await page.getByTestId('ghar-bills').click();
    await expect(page.getByTestId('bills-none')).toBeVisible();

    // The viewer's UPI ID, saved encrypted.
    await page.getByTestId('upi-input').fill('ritu.s@okaxis');
    await page.getByTestId('upi-save').click();
    await expect(page.getByText(bl.upiSaved)).toBeVisible();
    const enc = await query('select upi_vpa_enc from public.payment_handles where user_id = $1', [
      viewer,
    ]);
    expect((enc.rows[0]!.upi_vpa_enc as Buffer).toString('utf8')).not.toContain('okaxis');

    // ₹999 paid by the viewer, split equally: Asha owes ₹499.50.
    await page.getByTestId('bill-add').click();
    await page.getByTestId('bill-title').fill('Wi-Fi December');
    await page.getByTestId('bill-amount').fill('999');
    await page.getByTestId('bill-save').click();
    const wifi = page.getByTestId('bill-Wi-Fi December');
    await expect(wifi.getByTestId('share-Asha')).toContainText('₹499.50');
    await expect(wifi.getByTestId('share-Asha').getByTestId('share-status')).toHaveText(bl.pending);
    await expect(page.getByTestId('bills-owed')).toHaveText('₹499.50');
    await shot(page, 'bills');
    await wifi.getByTestId('share-received').click();
    await expect(wifi.getByTestId('share-Asha').getByTestId('share-status')).toHaveText(bl.settled);
    await expect(page.getByTestId('bills-owed')).toHaveText('₹0');

    // ₹600 of gas paid by Asha: the viewer owes ₹300; Asha has no UPI ID, so the app says so.
    await page.getByTestId('bill-add').click();
    await page.getByTestId('bill-title').fill('Gas');
    await page.getByTestId('bill-amount').fill('600');
    await page.getByRole('radio', { name: 'Asha' }).click();
    await page.getByTestId('bill-save').click();
    await expect(page.getByTestId('bills-owe')).toHaveText('₹300');
    const gas = page.getByTestId('bill-Gas');
    await gas.getByTestId('share-pay').click();
    await expect(page.getByText(bl.noUpi.replace('{name}', 'Asha'))).toBeVisible();
    await gas.getByTestId('share-paid').click();
    await expect(page.getByTestId('bills-owe')).toHaveText('₹0');
    const settled = await query(
      `select count(*)::int as n from public.notifications where user_id = $1 and type = 'stay.bill_settled'`,
      [asha],
    );
    // Told twice: her Wi-Fi share was marked received, and the viewer paid her for the gas.
    expect(settled.rows[0]!.n).toBe(2);
    await page.goto('/ghar');
    await expect(page.getByTestId('ghar-bills-status')).toHaveText(bl.tileSettled);
  });

  await test.step('nudges: one to Asha, anonymous, two left today', async () => {
    await expect(page.getByTestId('ghar-nudge-status')).toHaveText('Anonymous. 3 left today');
    await page.getByTestId('ghar-nudge').click();
    // Only two of them: the copy says she will likely guess.
    await expect(page.getByTestId('nudge-two')).toHaveText(nd.twoOfYou);
    await page.getByTestId('nudge-dishes_pending').click();
    await expect(page.getByText(nd.sent)).toBeVisible();
    await expect(page.getByTestId('nudge-left')).toHaveText('2 nudges left today');
    await expect(page.getByTestId('nudge-recent')).toContainText(nd.templates.dishes_pending);
    await shot(page, 'nudge');
    const toAsha = await query(
      `select title_key from public.notifications where user_id = $1 and type = 'stay.nudge'`,
      [asha],
    );
    expect(toAsha.rows).toEqual([{ title_key: 'notifications.nudge.dishesPending' }]);
    const toViewer = await query(
      `select count(*)::int as n from public.notifications where user_id = $1 and type = 'stay.nudge'`,
      [viewer],
    );
    expect(toViewer.rows[0]!.n).toBe(0);
  });
});

// Its own member, as the next one: one member doing all of this would pass the limit of 120
// requests a minute.
test('the home chat: a message, a reply and a report (FR-CHAT-10, FR-CHAT-06)', async ({
  page,
}) => {
  const { viewer, asha, stayId } = await livingWithAsha(page);
  await test.step('home chat: the viewer writes, Asha is told, her reply arrives (FR-CHAT-10)', async () => {
    await page.goto('/ghar');
    await page.getByTestId('ghar-chat').click();
    await expect(page.getByText(messages.en.homeChat.empty)).toBeVisible();
    await page.getByTestId('home-chat-input').fill('Dinner at 9 tonight?');
    await page.getByTestId('home-chat-send').click();
    await expect(page.getByText('Dinner at 9 tonight?')).toBeVisible();
    const told = await query(
      `select count(*)::int as n from public.notifications where user_id = $1 and type = 'stay.message'`,
      [asha],
    );
    expect(told.rows[0]!.n).toBe(1);
    // Asha replies (as her app would); it arrives without a refresh, with her name.
    await query(
      `insert into public.stay_messages (stay_id, sender_id, body, client_id)
       values ($1, $2, 'Yes! I will bring dessert', gen_random_uuid())`,
      [stayId, asha],
    );
    await expect(page.getByText('Yes! I will bring dessert')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('home-chat-list')).toContainText('Asha');
    await shot(page, 'home-chat');
  });

  await test.step('her message is reported; blocking stays off, they still share a home', async () => {
    await page.locator('[data-testid^="home-report-"]').first().click();
    await expect(page.getByTestId('report-sheet')).toContainText(
      messages.en.moderation.reportMessageTitle.replace('{name}', 'Asha'),
    );
    await expect(
      page.getByRole('switch', {
        name: messages.en.moderation.alsoBlock.replace('{name}', 'Asha'),
      }),
    ).not.toBeChecked();
    await page.getByTestId('reason-harassment').click();
    await shot(page, 'home-chat-report');
    await page.getByTestId('report-send').click();
    await expect(page.getByText(messages.en.moderation.sent)).toBeVisible();
    const report = await query(
      `select target_type::text, target_user_id,
              (select count(*)::int from public.blocks where blocker_id = $1) as blocks
         from public.reports where reporter_id = $1`,
      [viewer],
    );
    expect(report.rows).toEqual([{ target_type: 'message', target_user_id: asha, blocks: 0 }]);
    await query('delete from public.reports where reporter_id = $1', [viewer]);
  });
});

test('moving out later is a plan, which can be taken back; a third housemate is voted out (FR-PASS-02)', async ({
  page,
}) => {
  const { viewer, asha, stayId } = await livingWithAsha(page);
  const riya = await member('Riya');
  await query(
    `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
     values ($1, $2, current_date, now())`,
    [stayId, riya],
  );
  await page.goto('/profile/stay');
  await page.getByTestId('stay-later').click();
  await page.getByTestId('stay-move-out-button').click();
  await expect(page.getByTestId('stay-leaving')).toBeVisible();
  await expect(page.getByTestId(`stay-member-${viewer}`)).toContainText('Moving out on');
  await shot(page, 'leaving');
  await page.getByTestId('stay-take-back').click();
  await expect(page.getByTestId('stay-leaving')).toHaveCount(0);

  await page.getByTestId(`stay-remove-${riya}`).click();
  await expect(page.getByTestId(`stay-removal-${riya}`)).toContainText('1 of 2');
  await shot(page, 'removal');
  // Asha agrees too (as her app would): the next vote settles it.
  await page.getByTestId(`stay-remove-${riya}`).click();
  await expect(page.getByTestId(`stay-removal-${riya}`)).toHaveCount(0);
  await query(
    'insert into public.stay_removal_votes (stay_id, target_id, voter_id) values ($1, $2, $3)',
    [stayId, riya, asha],
  );
  await page.reload();
  await page.getByTestId(`stay-remove-${riya}`).click();
  await expect(page.getByTestId(`stay-member-${riya}`)).toContainText('Moved out');
});

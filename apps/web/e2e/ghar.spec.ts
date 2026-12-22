/**
 * Your stay and Ghar on the website (v1.1, v1.2; FR-PASS-02..04, FR-HOME-01..04, FR-MOVE-01..04,
 * FR-REPL-01, FR-CHAT-10) against the real local stack: starting a stay from a Rishta pakka chat
 * and calling it off; then, living with Asha, the Ghar link and page, chores (done, then skip to
 * Asha), bills (one Asha owes, marked received; one Asha paid, paid by UPI QR code, marked paid),
 * deposits, the house agreement, a nudge, the home chat both ways, the move-in log (a photo, signed,
 * the printable page), a replacement request called off, moving out and the review. Axe on each page.
 *
 * Asha signs in through the API in a second browser, so her bills, UPI ID and messages go through
 * the API as on her phone. The stays are written straight into the database.
 */
import { randomUUID } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import {
  API,
  accessible,
  cleanUp,
  member,
  query,
  room,
  setVerified,
  shot,
  signedInMember,
} from './members';

const en = messages.en;

test.afterAll(cleanUp);

/**
 * Ritu (signed in on this page) and Asha (her own phone, a second browser), living together for
 * 3 days. Asha's calls go through the API with her session.
 */
async function livingTogether(page: Page, browser: Browser, baseURL: string, name: string) {
  const viewer = await signedInMember(page, baseURL, { name, intent: 'need_room' });
  await setVerified(viewer.id, true);
  const ashaPage = await (await browser.newContext()).newPage();
  const asha = await signedInMember(ashaPage, baseURL, { name: 'Asha', intent: 'need_room' });
  await setVerified(asha.id, true);
  const stayId = (
    await query(
      `insert into public.stays (status, started_on, activated_at) values ('active', current_date - 3, now()) returning id`,
    )
  ).rows[0]!.id as string;
  await query(
    `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at) values
       ($1, $2, current_date - 3, now()), ($1, $3, current_date - 3, now())`,
    [stayId, viewer.id, asha.id],
  );
  const asAsha = (method: 'post' | 'put', path: string, data: object, key?: string) =>
    ashaPage.request[method](`${API}/v1${path}`, {
      headers: { ...asha.headers, ...(key ? { 'idempotency-key': key } : {}) },
      data,
    });

  return { viewer, asha, stayId, asAsha };
}

test('a stay started and called off, then ghar: chores, bills and deposits', async ({
  page,
  baseURL,
  browser,
}) => {
  test.setTimeout(180_000);
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  await setVerified(viewer.id, true);

  await test.step('start a stay from a Rishta pakka chat, then call it off', async () => {
    const riya = await member('Riya');
    const [a, b] = viewer.id < riya ? [viewer.id, riya] : [riya, viewer.id];
    const matchId = (
      await query(
        `insert into public.matches (user_a, user_b, kind, score, breakdown, status)
         values ($1, $2, 'person', 86, '{"score":86,"agreements":[],"perAttribute":{}}'::jsonb, 'moving_in') returning id`,
        [a, b],
      )
    ).rows[0]!.id as string;
    await page.goto(`/en/chat/${matchId}`);
    await page.getByTestId('stay-open').click();
    await expect(page).toHaveURL((url) => url.pathname === '/en/profile/stay');
    await expect(page.getByTestId('stay-start')).toContainText(
      en.stay.startTitle.replace('{name}', 'Riya'),
    );
    await accessible(page);
    await shot(page, 'stay-start');
    await page.getByTestId('stay-start-button').click();
    await expect(page.getByTestId('stay-status')).toHaveText(en.stay.status.pending_confirmation);
    await expect(page.getByTestId('stay-waiting')).toContainText('Riya');
    await page.getByTestId('stay-call-off').click();
    await page.getByTestId('confirm-yes').click();
    // Gone for both; opened from the chat, the page offers starting it again.
    await expect(page.getByTestId('stay-card')).toHaveCount(0);
    await expect(page.getByTestId('stay-start')).toBeVisible();
    await page.goto('/en/profile/stay');
    await expect(page.getByTestId('stay-empty')).toBeVisible();
  });

  // A second member for the rest (each member has 120 API calls a minute).
  const {
    viewer: ritu,
    asha,
    stayId,
    asAsha,
  } = await livingTogether(page, browser, baseURL!, 'Ritu');

  await test.step('Ghar in the navigation, with each part and how it stands', async () => {
    await page.goto('/en/discover');
    await page.getByTestId('nav-ghar').click();
    await expect(page.getByRole('heading', { level: 1, name: en.ghar.title })).toBeVisible();
    await expect(page.getByTestId('ghar-members-status')).toContainText('Asha');
    await expect(page.getByTestId('ghar-chores-status')).toHaveText(en.chores.tileNone);
    await expect(page.getByTestId('ghar-agreement-status')).toHaveText(en.agreement.tileNone);
    await accessible(page);
    await shot(page, 'ghar');
  });

  await test.step('chores: mine alone, done; then Asha added back and my turn skipped', async () => {
    await page.getByTestId('ghar-chores').click();
    await page.getByTestId('chore-add').click();
    await page.getByTestId('chore-title').fill('Dishes');
    // Asha out of the rotation for now.
    await page.getByTestId('chore-form').getByText('Asha', { exact: true }).click();
    await accessible(page);
    await page.getByTestId('chore-save').click();
    const card = page.getByTestId('chore-Dishes');
    await expect(card.getByTestId('chore-turn')).toContainText(en.chores.yourTurn);
    await expect(card.getByTestId('chore-skip')).toHaveCount(0);
    await card.getByTestId('chore-done').click();
    await expect(card).toContainText(en.chores.lastDone.split(' ')[1]!);
    await card.getByTestId('chore-edit').click();
    await page.getByTestId('chore-form').getByText('Asha', { exact: true }).click();
    await page.getByTestId('chore-save').click();
    await card.getByTestId('chore-skip').click();
    await expect(card.getByTestId('chore-turn')).toContainText(
      en.chores.upNext.replace('{name}', 'Asha'),
    );
    await accessible(page);
    await shot(page, 'chores');
  });

  await test.step('bills: one Asha owes me, received; one I owe her, paid by UPI', async () => {
    await page.goto('/en/ghar/bills');
    await page.getByTestId('bill-add').click();
    await page.getByTestId('bill-title').fill('Wifi');
    await page.getByTestId('bill-amount').fill('1,000');
    await accessible(page);
    await page.getByTestId('bill-save').click();
    await expect(page.getByTestId('bills-owed')).toContainText('500');
    const wifi = page.getByTestId('bill-Wifi');
    await wifi.getByTestId('share-received').click();
    await expect(wifi.getByTestId('share-Asha').getByTestId('share-status')).toHaveText(
      en.bills.settled,
    );

    // Asha paid the milk and saved her UPI ID, on her phone.
    expect((await asAsha('put', '/me/payment-handle', { upiVpa: 'asha@okaxis' })).ok()).toBe(true);
    const milk = await asAsha('post', `/stays/${stayId}/bills`, {
      title: 'Milk',
      amountPaise: 40_000,
      paidBy: asha.id,
      dueOn: null,
      split: 'equal',
    });
    expect(milk.ok(), `bill: ${milk.status()}`).toBe(true);
    await page.reload();
    await expect(page.getByTestId('bills-owe')).toContainText('200');
    const bill = page.getByTestId('bill-Milk');
    await bill.getByTestId('share-pay').click();
    const pay = page.getByTestId('upi-pay');
    await expect(pay.getByTestId('upi-qr')).toBeVisible();
    await expect(pay.getByTestId('upi-open')).toHaveAttribute('href', /^upi:\/\/pay\?/);
    await expect(pay).toContainText('Asha');
    await accessible(page);
    await shot(page, 'bills-upi');
    await pay.getByRole('button', { name: en.web.member.close }).click();
    await bill.getByTestId('share-paid').click();
    await expect(bill.getByTestId('share-Ritu').getByTestId('share-status')).toHaveText(
      en.bills.settled,
    );
    await expect(page.getByTestId('bills-owe')).toHaveText(/^₹0(\.00)?$/);

    // My own UPI ID, saved and kept encrypted.
    await page.getByTestId('upi-input').fill('ritu@okicici');
    await page.getByTestId('upi-save').click();
    await expect(page.getByText(en.bills.upiSaved)).toBeVisible();
    await shot(page, 'bills');
  });

  await test.step('deposits: recorded for both, then confirmed by Asha', async () => {
    await page.goto('/en/ghar/deposits');
    await page.getByTestId('deposit-edit').click();
    await page.getByTestId(`deposit-amount-${ritu.id}`).fill('20000');
    await page.getByTestId(`deposit-paid-to-${ritu.id}`).fill('The owner');
    await page.getByTestId(`deposit-amount-${asha.id}`).fill('20000');
    await page.getByTestId(`deposit-paid-to-${asha.id}`).fill('The owner');
    await accessible(page);
    await page.getByTestId('deposit-save').click();
    await expect(page.getByText(en.deposits.saved)).toBeVisible();
    // Mine counts as confirmed (I recorded it); Asha confirms hers on her phone.
    await expect(page.getByTestId(`deposit-${ritu.id}`)).toContainText(en.deposits.confirmed);
    await expect(page.getByTestId(`deposit-${asha.id}`)).toContainText(en.deposits.notConfirmed);
    await expect(page.getByTestId('deposit-confirm')).toHaveCount(0);
    expect((await asAsha('post', `/stays/${stayId}/deposit-shares/acknowledge`, {})).ok()).toBe(
      true,
    );
    await page.reload();
    await expect(page.getByTestId(`deposit-${asha.id}`)).toContainText(en.deposits.confirmed);
    await shot(page, 'deposits');
  });
});

test('ghar: agreement, nudge, home chat, move-in log, replacement, moving out', async ({
  page,
  baseURL,
  browser,
}) => {
  test.setTimeout(180_000);
  // The print dialog would wait for a person: record that it was asked for instead.
  await page.addInitScript(() => {
    window.print = () => {
      (window as unknown as { printed: boolean }).printed = true;
    };
  });
  const { viewer, asha, stayId, asAsha } = await livingTogether(page, browser, baseURL!, 'Ritu');

  await test.step('the house agreement: written and signed, waiting for Asha', async () => {
    await page.goto('/en/ghar/agreement');
    await expect(page.getByTestId('agreement-none')).toBeVisible();
    await page.getByTestId('agreement-edit').click();
    const form = page.getByTestId('agreement-form');
    const groups = form.locator('fieldset');
    for (let i = 0; i < (await groups.count()); i++)
      await groups.nth(i).locator('label.chip').first().click();
    await page.getByTestId('agreement-notes').fill('No smoking inside.');
    await accessible(page);
    await page.getByTestId('agreement-save').click();
    await expect(page.getByTestId('agreement-latest')).toContainText('No smoking inside.');
    await expect(page.getByTestId('agreement-status')).toContainText('Asha');
    await expect(page.getByTestId('agreement-signed-by')).toContainText('Ritu');
    await accessible(page);
    await shot(page, 'agreement');
  });

  await test.step('a nudge, sent without my name', async () => {
    await page.goto('/en/ghar/nudge');
    await expect(page.getByTestId('nudge-two')).toBeVisible();
    await page.getByTestId('nudge-dishes_pending').click();
    await expect(page.getByText(en.nudges.sent)).toBeVisible();
    await expect(page.getByTestId('nudge-left')).toHaveText('2 nudges left today');
    await expect(page.getByTestId('nudge-recent')).toContainText(
      en.nudges.templates.dishes_pending,
    );
    await accessible(page);
    await shot(page, 'nudge');
  });

  await test.step('the home chat: mine sent, Asha’s arrives', async () => {
    await page.goto('/en/ghar/chat');
    await page.getByTestId('home-chat-input').fill('Groceries tonight?');
    await page.getByTestId('home-chat-send').click();
    await expect(page.getByTestId('home-chat-list')).toContainText('Groceries tonight?');
    const sent = await asAsha(
      'post',
      `/stays/${stayId}/chat`,
      { clientId: randomUUID(), body: 'Yes, I will get milk' },
      randomUUID(),
    );
    expect(sent.ok(), `chat: ${sent.status()}`).toBe(true);
    // The page asks for new messages every few seconds.
    await expect(page.getByTestId('home-chat-list')).toContainText('Yes, I will get milk', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('home-chat-list')).toContainText('Asha');
    await accessible(page);
    await shot(page, 'home-chat');
  });

  await test.step('her message is reported; blocking stays off, they still share a home', async () => {
    await page.locator('[data-testid^="home-report-"]').first().click();
    await expect(page.getByTestId('report-sheet')).toContainText(
      en.moderation.reportMessageTitle.replace('{name}', 'Asha'),
    );
    await expect(page.getByTestId('report-also-block')).not.toBeChecked();
    await page.getByTestId('reason-harassment').check();
    await accessible(page);
    await shot(page, 'home-chat-report');
    await page.getByTestId('report-send').click();
    await expect(page.getByText(en.moderation.sent)).toBeVisible();
    const report = await query(
      `select target_type::text, target_user_id,
              (select count(*)::int from public.blocks where blocker_id = $1) as blocks
         from public.reports where reporter_id = $1`,
      [viewer.id],
    );
    expect(report.rows).toEqual([{ target_type: 'message', target_user_id: asha.id, blocks: 0 }]);
    await query('delete from public.reports where reporter_id = $1', [viewer.id]);
  });

  await test.step('the move-in log: a photo, signed, and the printable page', async () => {
    await page.goto('/en/ghar/move-in');
    await page.getByTestId('move-in-start').click();
    await page.getByTestId('move-in-room').fill('Kitchen');
    await page.getByTestId('move-in-note').fill('Crack in the left tile');
    const jpeg = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 480;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = 'red';
      ctx.fillRect(0, 0, 640, 480);
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
      return [...new Uint8Array(await blob.arrayBuffer())];
    });
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('move-in-take').click();
    await (
      await chooser
    ).setFiles({ name: 'kitchen.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpeg) });
    const item = page.locator('[data-testid^="move-in-item-"]');
    await expect(item).toContainText('Kitchen');
    await expect(item).toContainText('Crack in the left tile');
    await expect(item.locator('img')).toHaveJSProperty('complete', true);
    await accessible(page);
    await page.getByTestId('move-in-sign').click();
    await page.getByTestId('confirm-yes').click();
    await expect(page.getByTestId('move-in-signed')).toBeVisible();
    await expect(page.getByTestId('move-in-waiting')).toContainText('Asha');
    await shot(page, 'move-in');
    await expect(page.getByTestId('move-in-export')).toHaveAttribute(
      'href',
      '/en/ghar/move-in/print',
    );
    await page.goto('/en/ghar/move-in/print');
    await expect(page.getByTestId('move-in-print')).toContainText('Kitchen');
    await expect(page.getByTestId('move-in-print')).toContainText(en.moveIn.pdf.notLocked);
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { printed?: boolean }).printed))
      .toBe(true);
    await accessible(page);
    await shot(page, 'move-in-print');
  });

  await test.step('a replacement asked for, then called off', async () => {
    await page.goto('/en/profile/stay');
    await expect(page.getByTestId('stay-status')).toHaveText(en.stay.status.active);
    await page.getByTestId('stay-replacement').click();
    await expect(page.getByRole('heading', { level: 1, name: en.replacement.title })).toBeVisible();
    await page.getByTestId('replacement-start-button').click();
    await expect(page.getByTestId('replacement-listing')).toBeVisible();
    await accessible(page);
    await shot(page, 'replacement');
    await page.getByTestId('replacement-cancel').click();
    await page.getByTestId('confirm-yes').click();
    await expect(page.getByTestId('replacement-start')).toBeVisible();
  });

  await test.step('moving out later is a plan, which can be taken back; a housemate is voted out', async () => {
    const riya = await member('Riya');
    await query(
      `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
       values ($1, $2, current_date, now())`,
      [stayId, riya],
    );
    await page.goto('/en/profile/stay');
    await page.getByTestId('stay-move-out').getByRole('button', { name: en.stay.later }).click();
    await page.getByTestId('stay-move-out-button').click();
    await page.getByTestId('confirm-yes').click();
    await expect(page.getByTestId('stay-leaving')).toBeVisible();
    await expect(page.getByTestId('stay-card')).toContainText('Moving out on');
    await accessible(page);
    await shot(page, 'stay-leaving');
    await page.getByTestId('stay-take-back').click();
    await page.getByTestId('confirm-yes').click();
    await expect(page.getByTestId('stay-leaving')).toHaveCount(0);

    await page.getByTestId(`stay-remove-${riya}`).click();
    await page.getByTestId('confirm-yes').click();
    await expect(page.getByTestId(`stay-removal-${riya}`)).toContainText('1 of 2');
    await shot(page, 'stay-removal');
    // Asha agrees on her phone: Riya is out, and only then told.
    const agreed = await asAsha('put', `/stays/${stayId}/members/${riya}/removal-vote`, {});
    expect(agreed.ok(), `vote: ${agreed.status()}`).toBe(true);
    await page.reload();
    await expect(page.getByTestId('stay-card')).toContainText('Moved out');
    await expect(page.getByTestId(`stay-removal-${riya}`)).toHaveCount(0);
  });

  await test.step('moving out ends the stay and opens the review', async () => {
    await page.goto('/en/profile/stay');
    await accessible(page);
    await shot(page, 'stay');
    await page.getByTestId('stay-move-out-button').click();
    await page.getByTestId('confirm-yes').click();
    // Moved out: no current stay, and the review of Asha is open.
    await expect(page.getByTestId('stay-empty')).toBeVisible();
    await expect(page.getByTestId('stay-review')).toBeVisible();
    await page.getByTestId('stay-review-open').click();
    await expect(page.getByRole('heading', { level: 1, name: en.review.title })).toBeVisible();
    const first = page.locator(`[data-testid^="review-${asha.id}-"]`).first();
    await first.getByText(en.review.yes, { exact: true }).click();
    await page
      .getByTestId(`review-reference-${asha.id}`)
      .fill('Asha kept the kitchen spotless and paid every bill on time.');
    await accessible(page);
    await page.getByTestId('review-submit').click();
    await expect(page.getByTestId('review-sent')).toBeVisible();
    await shot(page, 'review');
    // No stay now: Ghar leaves the navigation.
    await page.goto('/en/discover');
    await expect(page.getByTestId('nav-discover')).toBeVisible();
    await expect(page.getByTestId('nav-ghar')).toHaveCount(0);
  });
});

test('a home that chose me: verify first, then say yes and move in', async ({ page, baseURL }) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  const dev = await member('Dev', 'have_room');
  const esha = await member('Esha', 'have_room');
  const listing = await room(esha);
  const stayId = (
    await query(
      `insert into public.stays (status, started_on, activated_at, listing_id)
       values ('active', current_date - 100, now(), $1) returning id`,
      [listing],
    )
  ).rows[0]!.id as string;
  await query(
    `insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at) values
       ($1, $2, current_date - 100, now()), ($1, $3, current_date - 100, now())`,
    [stayId, dev, esha],
  );
  const request = (
    await query(
      `insert into public.replacement_requests (stay_id, leaving_user, listing_id, move_out_on)
       values ($1, $2, $3, current_date + 20) returning id`,
      [stayId, esha, listing],
    )
  ).rows[0]!.id as string;
  await query(
    `insert into public.swipes (swiper_id, target_id, listing_id, action) values ($1, $2, $3, 'like')`,
    [viewer.id, esha, listing],
  );
  await query(
    `insert into public.replacement_approvals (request_id, candidate_id, approver_id, verdict)
     values ($1, $2, $3, 'approved')`,
    [request, viewer.id, dev],
  );

  await page.goto('/en/profile/stay');
  await expect(page.getByTestId('stay-offer')).toContainText('Sunny room near Cyber Hub');
  await expect(page.getByTestId('stay-offer')).toContainText('Dev');
  await accessible(page);
  await shot(page, 'stay-offer');
  await page.getByTestId('offer-accept').click();
  await page.getByTestId('confirm-yes').click();
  await expect(page.getByTestId('offer-verify')).toHaveAttribute('href', '/en/verify');
  await expect(page.getByTestId('stay-offer')).toBeVisible();

  await setVerified(viewer.id, true);
  await page.getByTestId('offer-accept').click();
  await page.getByTestId('confirm-yes').click();
  await expect(page.getByTestId('offer-done')).toBeVisible();
  await expect(page.getByTestId('stay-offer')).toHaveCount(0);
  await expect(page.getByTestId('stay-card')).toContainText('Dev');
  await expect(page.getByTestId('stay-card')).toContainText('Moving out on');
  await accessible(page);
});

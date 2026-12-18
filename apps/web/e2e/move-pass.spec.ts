/**
 * Move Pass, who liked you and listing boosts on the website (v1.1; FR-PAY-01..04) against the
 * real local stack with the mock payment provider: without Move Pass, Rishtas says how many liked
 * you and opens Move Pass; bought through the test checkout (a failed payment first), Move Pass
 * turns on once the signed webhook confirms it; then Rishtas opens who liked you, with the super
 * like's note, and their profile. A member with a live room boosts it from My Flat. Axe on each
 * page. The prices are written straight into the database and put back afterwards.
 */
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import { accessible, cleanUp, member, query, room, shot, signedInMember } from './members';

const en = messages.en;
const mp = en.movePass;

type Price = {
  code: string;
  name_en: string;
  name_hi: string;
  price_paise: string;
  duration_days: number;
  is_active: boolean;
};
let saved: Price[] = [];

test.beforeAll(async () => {
  saved = (
    await query(
      `select code, name_en, name_hi, price_paise, duration_days, is_active from ref.products
        where code in ('move_pass_30d', 'listing_boost_7d')`,
    )
  ).rows as Price[];
  await query(`delete from ref.products where code in ('move_pass_30d', 'listing_boost_7d')`);
  await query(
    `insert into ref.products (code, name_en, name_hi, price_paise, duration_days) values
       ('move_pass_30d', 'Move Pass', 'मूव पास', 9900, 30),
       ('listing_boost_7d', 'Listing boost', 'लिस्टिंग बूस्ट', 4900, 7)`,
  );
});

test.afterAll(async () => {
  await cleanUp();
  await query(`delete from ref.products where code in ('move_pass_30d', 'listing_boost_7d')`);
  for (const p of saved)
    await query(
      `insert into ref.products (code, name_en, name_hi, price_paise, duration_days, is_active)
       values ($1, $2, $3, $4, $5, $6)`,
      [p.code, p.name_en, p.name_hi, p.price_paise, p.duration_days, p.is_active],
    );
});

test('move pass and who liked you on the web', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  const asha = await member('Asha');
  await query(
    `insert into public.swipes (swiper_id, target_id, action, note) values ($1, $2, 'super_like', 'Love your habits!')`,
    [asha, viewer.id],
  );

  await test.step('without Move Pass: how many, and Move Pass to see who', async () => {
    await page.goto('/en/rishtas');
    const likes = page.getByTestId('rishtas-likes');
    await expect(likes).toContainText('1 person liked you');
    await expect(likes).toContainText(en.rishtas.likes.movePass);
    await accessible(page);
    await shot(page, 'rishtas-likes');
    await likes.click();
    await expect(page).toHaveURL((url) => url.pathname === '/en/profile/move-pass');
  });

  await test.step('a failed test payment charges nothing', async () => {
    await expect(page.getByTestId('move-pass-offer')).toContainText('₹99');
    await expect(page.getByTestId('move-pass-offer')).toContainText(mp.refund);
    await accessible(page);
    await shot(page, 'move-pass');
    await page.getByTestId('move-pass-buy').click();
    await expect(page.getByTestId('test-checkout')).toBeVisible();
    await page.getByTestId('test-checkout-fail').click();
    await expect(page.getByText(mp.failed)).toBeVisible();
  });

  await test.step('paid in the test checkout: active once confirmed', async () => {
    await page.getByTestId('move-pass-buy').click();
    await accessible(page);
    await shot(page, 'test-checkout');
    await page.getByTestId('test-checkout-pay').click();
    await expect(page.getByTestId('move-pass-active')).toContainText('Move Pass is active until', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('move-pass-history')).toContainText(mp.status.paid);
    await expect(page.getByTestId('move-pass-history')).toContainText(mp.status.failed);
  });

  await test.step('who liked you: the super like and its note, then their profile', async () => {
    await page.goto('/en/home');
    await expect(page.getByTestId('account-move-pass')).toContainText('active until');
    await page.goto('/en/rishtas');
    await expect(page.getByTestId('rishtas-likes')).toContainText(en.rishtas.likes.see);
    await page.getByTestId('rishtas-likes').click();
    await expect(page).toHaveURL((url) => url.pathname === '/en/likes');
    const like = page.getByTestId(`like-${asha}`);
    await expect(like).toContainText('Asha');
    await expect(like).toContainText('Love your habits!');
    await accessible(page);
    await shot(page, 'likes');
    await like.click();
    await expect(page).toHaveURL((url) => url.pathname === `/en/profiles/${asha}`);
  });
});

test('a listing boost from my flat', async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const owner = await signedInMember(page, baseURL!, { name: 'Kabir', intent: 'have_room' });
  await room(owner.id);
  await page.goto('/en/my-flat');
  await page.getByTestId('listing-boost').click();
  await expect(page.getByRole('heading', { level: 1, name: mp.boostTitle })).toBeVisible();
  await expect(page.getByTestId('move-pass-offer')).toContainText('₹49');
  await accessible(page);
  await page.getByTestId('move-pass-buy').click();
  await page.getByTestId('test-checkout-pay').click();
  await expect(page.getByTestId('move-pass-active')).toContainText('Boosted until', {
    timeout: 15_000,
  });
  await shot(page, 'boost');
});

/**
 * Discover on the website (T4.6; FR-DISC-01, 04, 05, 06, 11, 12; designs W02, W03) against the
 * real local stack: a finished profile lands on Discover; the rooms deck (match %, all-in cost,
 * shared habits; a locked women-only room), the list, passing with the keyboard and the button,
 * the empty deck with its hints, the people deck, a profile with its Rishta report and Passport,
 * a mutual like ending in "It's a Rishta!", and axe on each screen.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import { accessible, cleanUp, member, query, room, seed, shot, signedInMember } from './members';

const en = messages.en;
const d = en.discover;

test.afterAll(cleanUp);

test('discover on the web: deck, list, a locked room, hints, a profile and a match', async ({
  page,
  baseURL,
}) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  const owner = await member('Meera', 'have_room');
  await room(owner);
  const lockedOwner = await member('Neha', 'have_room');
  await room(lockedOwner, 'female_only');
  const asha = await member('Asha');
  // Asha speaks Hindi and English and confirmed a work email (her Passport badge, FR-PASS-01).
  const workEmail = randomUUID();
  await seed([
    [
      `insert into public.verifications (id, user_id, type, provider, status, started_at, completed_at)
       values ($1, $2, 'work_email', 'internal_email', 'verified', now(), now())`,
      [workEmail, asha],
    ],
    [
      `insert into private.email_verifications
         (verification_id, user_id, type, email_domain, token_hash, address_hash, expires_at, consumed_at)
       values ($1, $2, 'work_email', 'example.com', $3, $4, now() + interval '1 day', now())`,
      [workEmail, asha, randomBytes(32), randomBytes(32)],
    ],
    [
      `update public.profiles set languages = '{hi,en}', has_work_badge = true where id = $1`,
      [asha],
    ],
  ]);
  // Asha already liked the viewer: liking her back makes a match.
  await query(`insert into public.swipes (swiper_id, target_id, action) values ($1, $2, 'like')`, [
    asha,
    viewer.id,
  ]);

  await test.step('a finished profile lands on Discover: the rooms deck', async () => {
    await page.goto('/en/onboarding');
    await expect(page).toHaveURL(/\/en\/discover$/);
    await expect(page.getByRole('heading', { level: 1, name: en.tabs.discover })).toBeVisible();
    await expect(page.getByTestId('nav-discover')).toHaveAttribute('aria-current', 'page');
    const card = page
      .getByTestId(`deck-card-${owner}`)
      .or(page.getByTestId(`deck-card-${lockedOwner}`));
    await expect(card.first()).toBeVisible();
    await expect(card.first()).toContainText('% match');
    await expect(card.first()).toContainText('all-in');
    await accessible(page);
    await shot(page, 'discover-deck');
  });

  await test.step('the list view shows the same cards', async () => {
    await page.getByRole('radio', { name: d.views.list }).check();
    const list = page.getByTestId('discover-list');
    await expect(list.getByTestId(`deck-card-${owner}`)).toBeVisible();
    await expect(list.getByTestId(`deck-card-${lockedOwner}`)).toBeVisible();
    await accessible(page);
    await shot(page, 'discover-list');
    await page.getByRole('radio', { name: d.views.deck }).check();
  });

  await test.step('a women-only room is locked for an unverified viewer (FR-DISC-12)', async () => {
    if (!(await page.getByTestId('deck-card-locked').isVisible()))
      await page.getByTestId('deck-pass').click();
    await expect(page.getByText(d.locked.title)).toBeVisible();
    await shot(page, 'discover-locked');
    // Liking it opens DigiLocker verification instead.
    await page.getByTestId('deck-like').click();
    await expect(page).toHaveURL(/\/en\/verify$/);
    await expect(
      page.getByRole('heading', { level: 1, name: en.verification.gate.title }),
    ).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('deck-card-locked')).toBeVisible();
  });

  await test.step('passing the last rooms (keyboard ←, then the button): the empty deck', async () => {
    await page.locator('body').click({ position: { x: 5, y: 300 } });
    await page.keyboard.press('ArrowLeft');
    while (await page.getByTestId('deck-pass').isVisible()) {
      await page.getByTestId('deck-pass').click();
      await page.waitForTimeout(300);
    }
    await expect(page.getByTestId('deck-empty')).toBeVisible();
    await expect(page.getByRole('heading', { name: d.empty.title })).toBeVisible();
    const passes = await query(
      `select count(*)::int as n from public.swipes where swiper_id = $1 and action = 'pass'`,
      [viewer.id],
    );
    expect(passes.rows[0]!.n).toBeGreaterThanOrEqual(2);
    await accessible(page);
    await shot(page, 'discover-empty');
  });

  await test.step('people: Asha’s profile with its Rishta report, languages and Passport', async () => {
    await page.getByRole('radio', { name: d.views.people }).check();
    await page.getByRole('radio', { name: d.views.list }).check();
    await page.getByTestId(`deck-card-${asha}`).getByRole('link').click();
    await expect(page).toHaveURL((url) => url.pathname === `/en/profiles/${asha}`);
    await expect(page.getByTestId('detail-name')).toContainText('Asha');
    await expect(page.getByTestId('detail-rishta')).toContainText(d.detail.agreements);
    await expect(page.getByTestId('detail-languages')).toContainText('Hindi · English');
    const passport = page.getByTestId('detail-passport');
    await expect(passport).toContainText(d.detail.passport.identityVerified);
    await expect(passport).toContainText(en.verification.email.verified.work);
    await expect(passport).toContainText(d.detail.passport.femaleVerified);
    await expect(passport).toContainText(d.detail.passport.noneYet);
    await accessible(page);
    await shot(page, 'profile');
  });

  await test.step('liking Asha back on her profile: It’s a Rishta! on Discover', async () => {
    await page.getByTestId('detail-like').click();
    await expect(page).toHaveURL(/\/en\/discover$/);
    await page.getByRole('radio', { name: d.views.deck }).check();
    const dialog = page.getByRole('dialog', { name: d.match.title });
    await expect(dialog).toBeVisible();
    // The viewer has not verified yet: verify first, then say hi (docs/06 §8.7).
    await expect(page.getByTestId('match-verify')).toBeVisible();
    await accessible(page);
    await shot(page, 'match');
    await page.getByTestId('match-keep-swiping').click();
    await expect(dialog).toBeHidden();
    const match = await query(
      'select kind from public.matches where user_a = least($1::uuid, $2::uuid) and user_b = greatest($1::uuid, $2::uuid)',
      [viewer.id, asha],
    );
    expect(match.rows).toEqual([{ kind: 'person' }]);
  });

  await test.step('a profile the viewer may not see is “not available”', async () => {
    await page.goto(`/en/profiles/${randomUUID()}`);
    await expect(page.getByRole('heading', { level: 1, name: d.detail.notFound })).toBeVisible();
  });

  await test.step('Hindi: the deck in Hindi', async () => {
    await page.goto('/hi/discover');
    await expect(
      page.getByRole('heading', { level: 1, name: messages.hi.tabs.discover }),
    ).toBeVisible();
    await accessible(page);
  });
});

test('a room opened by link: every photo and the walkthrough video, and it can be liked', async ({
  page,
  baseURL,
}) => {
  await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  const owner = await member('Meera', 'have_room');
  const listing = await room(owner);
  await page.goto('/en/discover');
  // A second of video, made here: the local stack has no R2 to keep one in.
  const clip = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    const ctx = c.getContext('2d')!;
    const rec = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm' });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    rec.start();
    for (let i = 0; i < 10; i++) {
      ctx.fillStyle = `hsl(${i * 36} 60% 60%)`;
      ctx.fillRect(0, 0, 320, 240);
      await new Promise((r) => setTimeout(r, 80));
    }
    rec.stop();
    await stopped;
    return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
  });
  const videoUrl = 'https://e2e.r2.cloudflarestorage.com/walkthroughs/room.webm';
  await page.route(videoUrl, (r) =>
    r.fulfill({ contentType: 'video/webm', body: Buffer.from(clip) }),
  );
  const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  // The API's own answer, with the media a real room has.
  await page.route(`**/api/v1/profiles/${owner}?listing=${listing}`, async (r) => {
    const res = await r.fetch();
    const body = await res.json();
    body.room.photoUrls = [pixel, `${pixel}#2`, `${pixel}#3`];
    body.room.videoUrl = videoUrl;
    await r.fulfill({ response: res, json: body });
  });
  await page.goto(`/en/profiles/${owner}?listing=${listing}`);
  await expect(page.getByTestId('detail-room')).toContainText('Sunny room near Cyber Hub');
  await expect(page.locator('.gallery img')).toHaveCount(3);
  const video = page.getByTestId('detail-video');
  // Readable under the page's own Content Security Policy.
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThanOrEqual(1);
  await accessible(page);
  await shot(page, 'room-video');
  await page.getByTestId('detail-like').click();
  await expect(page).toHaveURL(/\/en\/discover$/);
  const liked = await query(
    'select action::text from public.swipes where target_id = $1 and listing_id = $2',
    [owner, listing],
  );
  expect(liked.rows).toEqual([{ action: 'like' }]);

  await query(`update public.listings set status = 'paused' where id = $1`, [listing]);
  await page.unroute(`**/api/v1/profiles/${owner}?listing=${listing}`);
  await page.goto(`/en/profiles/${owner}?listing=${listing}`);
  await expect(page.getByText(d.detail.roomGone)).toBeVisible();
});

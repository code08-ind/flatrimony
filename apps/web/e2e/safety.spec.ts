/**
 * Safety on the website (T5.6; FR-SAFE-01..03; docs/06 §8.11) against the real local stack: no
 * trusted contact yet (sharing opens the contacts page), adding one (shown as a hint),
 * sharing live location for a meet-up from the browser (asks first; the banner; the contact's email;
 * the location on their page), "I'm safe" (ended, points gone), and SOS (who was alerted, Call 112).
 */
import { randomUUID } from 'node:crypto';
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import {
  accessible,
  API,
  cleanUp,
  matchWith,
  member,
  query,
  seed,
  setVerified,
  shot,
  signedInMember,
} from './members';

const st = messages.en.safety;

test.afterAll(cleanUp);

test('safety on the web: contacts, live location for a meet-up, I’m safe, SOS', async ({
  page,
  context,
  baseURL,
}) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  await setVerified(viewer.id, true);
  const asha = await member('Asha');
  const withAsha = await matchWith(viewer.id, asha);
  const meetupId = randomUUID();
  await seed([
    [
      `insert into public.meetups (id, match_id, proposed_by, starts_at, place_name, status, responded_by, responded_at)
       values ($1, $2, $3, now() + interval '2 hours', 'Cafe at Cyber Hub', 'accepted', $4, now())`,
      [meetupId, withAsha, asha, viewer.id],
    ],
    [
      `insert into public.messages (match_id, sender_id, kind, metadata, client_id)
       values ($1, $2, 'meetup', jsonb_build_object('meetupId', $3::text, 'event', 'proposed'), gen_random_uuid())`,
      [withAsha, asha, meetupId],
    ],
  ]);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 28.4951, longitude: 77.0891, accuracy: 15 });
  const contactEmail = `priya-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

  await test.step('no trusted contact yet: sharing opens the safety page', async () => {
    await page.goto(`/en/chat/${withAsha}`);
    await page.getByTestId('meetup-share-location').click();
    await expect(page).toHaveURL(/\/en\/profile\/safety$/);
    await expect(page.getByText(st.contacts.empty)).toBeVisible();
    await accessible(page);
  });

  await test.step('add Priya: shown as a hint only', async () => {
    await page.getByTestId('contact-add').click();
    await expect(page.getByText(st.contacts.invalidName)).toBeVisible();
    await page.getByTestId('contact-name').fill('Priya');
    await page.getByTestId('contact-email').fill(contactEmail);
    await page.getByTestId('contact-add').click();
    const list = page.getByTestId('trusted-contacts');
    await expect(list).toContainText('Priya');
    await expect(list).toContainText('p…@example.com');
    await expect(list).not.toContainText(contactEmail);
    await shot(page, 'safety');
  });

  let token = '';
  await test.step('share live location for the meet-up: asks, banner, email, location', async () => {
    await page.goto(`/en/chat/${withAsha}`);
    await page.getByTestId('meetup-share-location').click();
    const ask = page.getByRole('dialog', { name: st.share.confirmTitle });
    await expect(ask).toContainText('Priya');
    await ask.getByTestId('confirm-yes').click();
    await expect(page.getByTestId('safety-banner')).toBeVisible();
    await expect(page.getByTestId('safety-send-link')).toBeVisible();
    await accessible(page);
    await shot(page, 'sharing');
    const text = (await (
      await page.request.post(`${API}/dev/email-outbox/latest`, {
        data: { email: contactEmail },
      })
    ).json()) as { text: string };
    expect(text.text).toContain('Ritu');
    expect(text.text).toContain('112');
    token = /\/en\/s#([A-Za-z0-9_-]{43})/.exec(text.text)![1]!;
    await expect
      .poll(
        async () => {
          const res = await page.request.post(`${API}/v1/public/safety`, { data: { token } });
          return ((await res.json()) as { lastLocation: { lat: number } | null }).lastLocation?.lat;
        },
        { timeout: 20_000 },
      )
      .toBeCloseTo(28.4951, 3);
  });

  await test.step('the banner stays on other member pages', async () => {
    await page.goto('/en/discover');
    await expect(page.getByTestId('safety-banner')).toBeVisible();
  });

  await test.step("I'm safe: sharing ends and the points go", async () => {
    await page.getByTestId('safety-safe').click();
    await expect(page.getByTestId('safety-banner')).toHaveCount(0);
    expect((await page.request.post(`${API}/v1/public/safety`, { data: { token } })).status()).toBe(
      410,
    );
    const left = await query(
      `select count(*)::int as n from private.safety_location_points p
         join public.safety_sessions s on s.id = p.session_id where s.user_id = $1`,
      [viewer.id],
    );
    expect(left.rows[0]!.n).toBe(0);
  });

  await test.step('SOS (held for 2 seconds): Priya is alerted, and 112 is one click away', async () => {
    await page.goto('/en/profile/safety');
    const sos = page.getByTestId('sos-hold');
    await sos.hover();
    await page.mouse.down();
    await page.waitForTimeout(2_300);
    await page.mouse.up();
    const result = page.getByRole('dialog').filter({ hasText: st.sos.call });
    await expect(result).toContainText(st.sos.sentTo.replace('{names}', 'Priya'));
    await expect(page.getByTestId('sos-call')).toHaveAttribute('href', 'tel:112');
    await accessible(page);
    await shot(page, 'sos');
    await page.getByTestId('sos-done').click();
    await expect(page.getByTestId('safety-banner')).toBeVisible();
    await page.getByTestId('safety-safe').click();
    await expect(page.getByTestId('safety-banner')).toHaveCount(0);
  });
});

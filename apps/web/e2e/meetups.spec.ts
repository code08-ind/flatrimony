/**
 * Pehli Mulaqat and the house-rules quiz on the website (FR-MEET-01, 03; FR-SAFE-05; FR-CHAT-09;
 * docs/06 §8.10) against the real local stack: planning a meet-up in the chat, the other member
 * accepting, "Still interested?" after it (private) and Rishta pakka, answering a proposal and
 * checking in, the Rishtas page listing what is ahead, and the quiz side by side. Axe on each.
 */
import { messages } from '@flatrimony/i18n';
import { expect, test } from './fixtures';
import {
  accessible,
  cleanUp,
  matchWith,
  member,
  query,
  seed,
  setVerified,
  shot,
  signedInMember,
} from './members';

const mt = messages.en.meetup;
const hr = messages.en.houseRules;

test.afterAll(cleanUp);

const proposalNote = (matchId: string, sender: string, meetupId: string, event: string) =>
  query(
    `insert into public.messages (match_id, sender_id, kind, metadata, client_id)
     values ($1, $2, 'meetup', jsonb_build_object('meetupId', $3::text, 'event', $4::text), gen_random_uuid())`,
    [matchId, sender, meetupId, event],
  );

test('meet-ups and the house-rules quiz on the web', async ({ page, baseURL }) => {
  const viewer = await signedInMember(page, baseURL!, { name: 'Ritu', intent: 'need_room' });
  await setVerified(viewer.id, true);
  const asha = await member('Asha');
  const riya = await member('Riya');
  const withAsha = await matchWith(viewer.id, asha);
  const withRiya = await matchWith(viewer.id, riya);

  let meetupId = '';
  await test.step('plan a Pehli Mulaqat: the card waits for Asha', async () => {
    await page.goto(`/en/chat/${withAsha}`);
    await page.getByTestId('meetup-plan').click();
    const planner = page.getByRole('dialog', { name: mt.planTitle });
    await expect(planner).toBeVisible();
    await expect(planner.getByText(mt.safety)).toBeVisible();
    await planner.getByTestId('meetup-later').click();
    await planner.getByTestId('meetup-place').fill('Cafe at Cyber Hub');
    await accessible(page);
    await shot(page, 'planner');
    await planner.getByTestId('meetup-propose').click();
    await expect(planner).toBeHidden();
    await expect
      .poll(
        async () =>
          (await query('select id from public.meetups where match_id = $1', [withAsha])).rows
            .length,
      )
      .toBe(1);
    meetupId = (await query('select id from public.meetups where match_id = $1', [withAsha]))
      .rows[0]!.id as string;
    const card = page.getByTestId(`meetup-${meetupId}`);
    await expect(card).toContainText('Cafe at Cyber Hub');
    await expect(card).toContainText(mt.waiting.replace('{name}', 'Asha'));
    await expect(page.getByTestId('meetup-plan')).toHaveCount(0);
  });

  await test.step('Asha accepts: the card says it is on, without a reload', async () => {
    await query(
      `update public.meetups set status = 'accepted', responded_at = now(), responded_by = $2 where id = $1`,
      [meetupId, asha],
    );
    await proposalNote(withAsha, asha, meetupId, 'accepted');
    await expect(page.getByTestId(`meetup-${meetupId}`)).toContainText(mt.status.accepted, {
      timeout: 15_000,
    });
    await expect(page.getByText(mt.note.theyAccepted.replace('{name}', 'Asha'))).toBeVisible();
  });

  await test.step('after it: "Still interested?", private, then Rishta pakka', async () => {
    await seed([
      [
        `update public.meetups set starts_at = now() - interval '3 hours' where id = $1`,
        [meetupId],
      ],
    ]);
    await page.reload();
    await expect(page.getByTestId('decision-card')).toContainText(
      mt.decision.question.replace('{name}', 'Asha'),
    );
    await accessible(page);
    await shot(page, 'decision');
    await page.getByTestId('decision-yes').click();
    await expect(page.getByTestId('decision-waiting')).toBeVisible();
    await query(
      'insert into public.match_decisions (match_id, user_id, still_interested) values ($1, $2, true)',
      [withAsha, asha],
    );
    await query(`update public.matches set status = 'moving_in' where id = $1`, [withAsha]);
    await page.reload();
    await expect(page.getByTestId('decision-pakka')).toContainText(mt.decision.pakka);
  });

  await test.step("answering Riya's proposal, then checking in at it", async () => {
    const proposed = (
      await query(
        `insert into public.meetups (match_id, proposed_by, starts_at, place_name)
         values ($1, $2, now() + interval '2 days', 'Huda City Centre metro') returning id`,
        [withRiya, riya],
      )
    ).rows[0]!.id as string;
    await proposalNote(withRiya, riya, proposed, 'proposed');
    await page.goto(`/en/chat/${withRiya}`);
    const card = page.getByTestId(`meetup-${proposed}`);
    await expect(card).toContainText('Huda City Centre metro');
    await accessible(page);
    await card.getByTestId('meetup-accept').click();
    await expect(card).toContainText(mt.status.accepted);
    const row = await query('select status, responded_by from public.meetups where id = $1', [
      proposed,
    ]);
    expect(row.rows).toEqual([{ status: 'accepted', responded_by: viewer.id }]);
    await seed([
      [
        `update public.meetups set starts_at = now() + interval '10 minutes' where id = $1`,
        [proposed],
      ],
    ]);
    await page.reload();
    await page.getByTestId(`meetup-${proposed}`).getByTestId('meetup-check-in').click();
    await expect(page.getByTestId('meetup-checked-in')).toHaveText(mt.checkedInYou);
    await shot(page, 'checked-in');
  });

  await test.step('the Rishtas page lists the meet-ups still ahead', async () => {
    await page.goto('/en/rishtas');
    const section = page.getByTestId('rishtas-upcoming');
    await expect(section).toContainText('Huda City Centre metro');
    await accessible(page);
  });

  await test.step('the house-rules quiz: Riya answered; mine first, then both side by side', async () => {
    await query(
      `insert into private.house_rules_answers (match_id, user_id, answers) values ($1, $2, $3::jsonb)`,
      [
        withRiya,
        riya,
        JSON.stringify({
          guests: 'with_notice',
          cleaning: 'rota',
          bills: 'by_use',
          quiet: 'after_10pm',
          groceries: 'shared',
        }),
      ],
    );
    await page.goto(`/en/chat/${withRiya}`);
    await page.getByTestId('house-rules-open').click();
    await expect(page.getByRole('heading', { level: 1, name: hr.title })).toBeVisible();
    await expect(page.getByText(hr.theirsHidden.replace('{name}', 'Riya'))).toBeVisible();
    await expect(page.getByTestId('house-rules-save')).toBeDisabled();
    const answer = async (q: keyof typeof hr.questions, option: keyof typeof hr.options) =>
      page
        .getByRole('group', { name: hr.questions[q] })
        .getByRole('radio', { name: hr.options[option] })
        .check();
    await answer('guests', 'with_notice');
    await answer('cleaning', 'rota');
    await answer('bills', 'equal');
    await answer('quiet', 'after_10pm');
    await answer('groceries', 'separate');
    await accessible(page);
    await page.getByTestId('house-rules-save').click();
    const compare = page.getByTestId('house-rules-compare');
    await expect(compare).toContainText('You agree on 3 of 5');
    const saved = await query(
      'select answers from private.house_rules_answers where match_id = $1 and user_id = $2',
      [withRiya, viewer.id],
    );
    expect(saved.rows[0]!.answers).toMatchObject({ bills: 'equal', groceries: 'separate' });
    await shot(page, 'house-rules');
  });
});

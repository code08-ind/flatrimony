/**
 * Pehli Mulaqat tasks on Postgres (T5.5; FR-MEET-02, 03): reminders a day and an hour before (each
 * once, both members), unanswered proposals cancelled with a note, and accepted meet-ups completed
 * 2 hours after they start with the match moved to `met` and both asked "Still interested?". Rows
 * are written with triggers off (times in the past). Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { meetupCompletion, meetupReminders, staleProposals } from '../../src/tasks/meetups.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('meet-up reminders and completion (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  async function pair(status = 'chatting'): Promise<{ match: string; a: string; b: string }> {
    const ids = [randomUUID(), randomUUID()].sort();
    users.push(...ids);
    const match = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      for (const id of ids) {
        await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
          ${`9192${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
        await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
          values (${id}, 'Member', 'need_room', true, 'female')`.execute(tx);
      }
      await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status, closed_at, closed_reason, closed_by)
        values (${match}, ${ids[0]}, ${ids[1]}, 'person', 80, '{}'::jsonb, ${status}::public.match_status,
          ${status === 'closed' ? sql`now()` : null}, ${status === 'closed' ? 'unmatched' : null}::public.match_close_reason,
          ${status === 'closed' ? ids[0] : null})`.execute(tx);
    });
    return { match, a: ids[0]!, b: ids[1]! };
  }

  /** A meet-up starting `hours` from now (negative: in the past), with its status. */
  async function meetup(
    match: string,
    by: string,
    other: string,
    hours: number,
    status = 'accepted',
  ) {
    const id = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.meetups (id, match_id, proposed_by, starts_at, place_name, status, responded_at, responded_by, created_at)
        values (${id}, ${match}, ${by}, now() + (${hours} * interval '1 hour'), 'Cafe at Cyber Hub',
          ${status}::public.meetup_status,
          ${status === 'proposed' ? null : sql`now() - interval '2 days'`},
          ${status === 'proposed' ? null : other}, now() - interval '3 days')`.execute(tx);
    });
    return id;
  }

  const notes = async (userId: string, type: string) =>
    Number(
      (
        await sql<{ n: string }>`select count(*) as n from public.notifications
          where user_id = ${userId} and type = ${type}`.execute(db)
      ).rows[0]!.n,
    );

  beforeAll(() => {
    db = createDatabase(URL!);
  });
  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await db?.destroy();
  });

  it('reminds both members a day and an hour before, once each (FR-MEET-02)', async () => {
    const { match, a, b } = await pair();
    const id = await meetup(match, a, b, 20);
    await meetupReminders().run(ctx());
    expect([await notes(a, 'meetup.reminder_day'), await notes(b, 'meetup.reminder_day')]).toEqual([
      1, 1,
    ]);
    await meetupReminders().run(ctx());
    expect(await notes(a, 'meetup.reminder_day')).toBe(1);
    expect(await notes(a, 'meetup.reminder_hour')).toBe(0);
    await sql`update public.meetups set starts_at = now() + interval '30 minutes' where id = ${id}`.execute(
      db,
    );
    await meetupReminders().run(ctx());
    expect([
      await notes(a, 'meetup.reminder_hour'),
      await notes(b, 'meetup.reminder_hour'),
    ]).toEqual([1, 1]);
  });

  it("a meet-up planned within the hour gets only the hour's reminder", async () => {
    const { match, a, b } = await pair();
    await meetup(match, a, b, 0.5);
    await meetupReminders().run(ctx());
    expect(await notes(a, 'meetup.reminder_hour')).toBe(1);
    expect(await notes(a, 'meetup.reminder_day')).toBe(0);
  });

  it('accepted only hours ahead: no "tomorrow" reminder, just the hour\'s', async () => {
    const { match, a, b } = await pair();
    const id = await meetup(match, a, b, 5);
    // Accepted 5 hours before it starts (the helper's answer was 2 days ago).
    await sql`update public.meetups set responded_at = starts_at - interval '5 hours' where id = ${id}`.execute(
      db,
    );
    await meetupReminders().run(ctx());
    expect(await notes(a, 'meetup.reminder_day')).toBe(0);
  });

  it('nobody is reminded of a meet-up with someone blocked', async () => {
    const { match, a, b } = await pair();
    await meetup(match, a, b, 0.5);
    await sql`insert into public.blocks (blocker_id, blocked_id) values (${b}, ${a})`.execute(db);
    await meetupReminders().run(ctx());
    expect([
      await notes(a, 'meetup.reminder_hour'),
      await notes(b, 'meetup.reminder_hour'),
    ]).toEqual([0, 0]);
  });

  it('a later meet-up does not ask "Still interested?" again', async () => {
    const { match, a, b } = await pair();
    await meetup(match, a, b, -5);
    await meetupCompletion().run(ctx());
    await meetup(match, a, b, -3);
    await meetupCompletion().run(ctx());
    expect(await notes(a, 'match.decision_open')).toBe(1);
  });

  it('a proposal nobody answered in time is cancelled, with a note', async () => {
    const { match, a, b } = await pair();
    const id = await meetup(match, a, b, -1, 'proposed');
    await staleProposals().run(ctx());
    const row = await sql<{
      status: string;
    }>`select status from public.meetups where id = ${id}`.execute(db);
    expect(row.rows[0]!.status).toBe('cancelled');
    const note = await sql<{
      event: string;
    }>`select metadata ->> 'event' as event from public.messages
      where match_id = ${match} and kind = 'system'`.execute(db);
    expect(note.rows).toEqual([{ event: 'meetup_unanswered' }]);
  });

  it('2 hours after an accepted meet-up: completed, met, and "Still interested?" (FR-MEET-03)', async () => {
    const { match, a, b } = await pair();
    const id = await meetup(match, a, b, -3);
    const soon = await meetup((await pair()).match, a, b, -1);
    await meetupCompletion().run(ctx());
    const done = await sql<{ status: string; completed: boolean }>`
      select status, completed_at is not null as completed from public.meetups where id = ${id}`.execute(
      db,
    );
    expect(done.rows[0]).toEqual({ status: 'completed', completed: true });
    const notYet = await sql<{
      status: string;
    }>`select status from public.meetups where id = ${soon}`.execute(db);
    expect(notYet.rows[0]!.status).toBe('accepted');
    const m = await sql<{
      status: string;
    }>`select status from public.matches where id = ${match}`.execute(db);
    expect(m.rows[0]!.status).toBe('met');
    expect([await notes(a, 'match.decision_open'), await notes(b, 'match.decision_open')]).toEqual([
      1, 1,
    ]);
    // Run again: nothing more.
    await meetupCompletion().run(ctx());
    expect(await notes(a, 'match.decision_open')).toBe(1);
  });

  it('a closed match is never asked', async () => {
    const { match, a, b } = await pair('closed');
    await meetup(match, a, b, -3);
    await meetupCompletion().run(ctx());
    expect(await notes(a, 'match.decision_open')).toBe(0);
  });
});

/**
 * Usage events on Postgres (PRD §11): only members who allowed analytics, before it happened and
 * still; each once; nothing personal; a failed send is tried again. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { usageAnalytics, type UsageEvent } from '../../src/tasks/analytics.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('usage events (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  const stays: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });
  const ago = (minutes: number) => sql`now() - make_interval(mins => ${minutes}::int)`;

  async function member(consent: 'yes' | 'no' | 'withdrawn' | 'later'): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent) values (${id}, 'Secretname', 'need_room')`.execute(
        tx,
      );
      if (consent !== 'no')
        await sql`insert into public.consents (user_id, purpose, version, granted_at, withdrawn_at)
          values (${id}, 'analytics', 'test', ${consent === 'later' ? ago(5) : ago(60 * 24)},
                  ${consent === 'withdrawn' ? sql`now()` : sql`null`})`.execute(tx);
    });
    return id;
  }

  const cursorAt = (minutes: number) =>
    sql`insert into private.analytics_cursor (sent_until) values (${ago(minutes)})
      on conflict (id) do update set sent_until = excluded.sent_until`.execute(db);

  beforeAll(() => {
    db = createDatabase(URL!);
  });
  afterAll(async () => {
    await sql`delete from private.analytics_cursor`.execute(db);
    await sql`delete from public.stays where id = any(${stays}::uuid[])`.execute(db);
    await sql`delete from public.purchases where user_id = any(${users}::uuid[])`.execute(db);
    await sql`delete from public.matches where user_a = any(${users}::uuid[])`.execute(db);
    await sql`delete from auth.users where id = any(${users}::uuid[])`.execute(db);
    await db.destroy();
  });

  it('starts from now: nothing from before it was switched on', async () => {
    await sql`delete from private.analytics_cursor`.execute(db);
    const sent: UsageEvent[] = [];
    const task = usageAnalytics(async (e) => {
      sent.push(...e);
      return { stored: e.length, dropped: 0 };
    });
    expect(await task.run(ctx())).toEqual({ events: 0, dropped: 0 });
    expect(sent).toHaveLength(0);
  });

  it('sends what consenting members did, once, with no text and no other member', async () => {
    const [yes, no, gone, later] = [
      await member('yes'),
      await member('no'),
      await member('withdrawn'),
      await member('later'),
    ];
    const [a, b] = [yes, no].sort();
    const match = randomUUID();
    const stay = randomUUID();
    stays.push(stay);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      for (const [who, to] of [
        [yes, no],
        [no, yes],
        [gone, yes],
        [later, yes],
      ])
        await sql`insert into public.swipes (swiper_id, target_id, action, created_at)
          values (${who}, ${to}, 'like', ${ago(30)})`.execute(tx);
      await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status, created_at)
        values (${match}, ${a}, ${b}, 'person', 100, '{}', 'chatting', ${ago(29)})`.execute(tx);
      for (const [who, minutes] of [
        [yes, 28],
        [no, 27],
        [yes, 26],
      ] as const)
        await sql`insert into public.messages (match_id, sender_id, kind, body, client_id, created_at)
          values (${match}, ${who}, 'text', 'Secretwords', ${randomUUID()}, ${ago(minutes)})`.execute(
          tx,
        );
      await sql`insert into public.meetups (match_id, proposed_by, starts_at, place_name, status, created_at,
          responded_at, responded_by, completed_at)
        values (${match}, ${no}, ${ago(24)}, 'Secretplace', 'completed', ${ago(25)}, ${ago(24)}, ${yes}, ${ago(20)})`.execute(
        tx,
      );
      await sql`insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason, details, created_at)
        values (${yes}, 'user', ${no}, ${no}, 'spam', 'Secretwords', ${ago(19)})`.execute(tx);
      await sql`insert into public.stays (id, status, started_on, origin_match_id, activated_at)
        values (${stay}, 'active', current_date, ${match}, ${ago(18)})`.execute(tx);
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
        values (${stay}, ${yes}, current_date, ${ago(18)})`.execute(tx);
    });
    // Paid through the real trigger, which stamps paid_at.
    await sql`insert into public.purchases (user_id, product, amount_paise, provider, provider_order_id,
        provider_payment_id, idempotency_key, status, valid_from, valid_until)
      values (${yes}, 'move_pass_30d', 29900, 'mock', ${randomUUID()}, ${randomUUID()}, ${randomUUID()},
              'paid', now() + interval '3 days', now() + interval '33 days')`.execute(db);
    const paid = await sql<{
      ok: boolean;
    }>`select paid_at between now() - interval '1 minute' and now() as ok
      from public.purchases where user_id = ${yes}`.execute(db);
    expect(paid.rows).toEqual([{ ok: true }]);
    await sql`update public.purchases set paid_at = ${ago(17)} where user_id = ${yes}`.execute(db);

    await cursorAt(60 * 13); // three windows back
    await expect(
      usageAnalytics(async () => {
        throw new Error('PostHog answered 503');
      }).run(ctx()),
    ).rejects.toThrow('503');

    const sent: UsageEvent[] = [];
    const task = usageAnalytics(async (e) => {
      sent.push(...e);
      return { stored: e.length, dropped: 0 };
    });
    await task.run(ctx());
    const mine = sent.filter((e) => users.includes(e.userId));
    expect(new Set(mine.map((e) => e.userId))).toEqual(new Set([yes]));
    expect(mine.map((e) => [e.event, e.properties])).toEqual([
      ['swipe', { action: 'like', has_listing: false }],
      ['match_created', { kind: 'person', score_bucket: '80-100' }],
      ['message_sent', { is_first_message: true }],
      ['message_sent', { is_first_message: false }],
      ['meetup_accepted', {}],
      ['meetup_completed', {}],
      ['report_submitted', { reason: 'spam', target_type: 'user' }],
      ['moving_in_confirmed', { days_since_match: 0 }],
      ['purchase_completed', { product: 'move_pass_30d', amount_bucket: '200_499' }],
    ]);
    const all = JSON.stringify(mine);
    expect(all).not.toContain('Secret');
    expect(all).not.toContain(no);

    // Once: the next run has nothing new.
    sent.length = 0;
    await task.run(ctx());
    expect(sent.filter((e) => users.includes(e.userId))).toHaveLength(0);
  });
});

/**
 * The broker risk pipeline on Postgres (T6.4; PRD §9.3): duplicate-photo findings become signals
 * once; a member's score is the sum of their signals since staff last decided; at the threshold the
 * account is paused pending review (a system action, never a ban), once; a moderator's restore lifts
 * the hold and restarts the score. The threshold is the founder's: null by default (nobody paused).
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { brokerRisk, pauseThreshold } from '../../src/tasks/broker-risk.js';

const URL = process.env.DATABASE_URL;
// High enough that nothing else in a shared local database reaches it.
const THRESHOLD = 5000;

describe.skipIf(!URL)('broker risk and the automatic pause (Postgres)', () => {
  let db: Database;
  const broker = randomUUID();
  const member = randomUUID();
  const selfPaused = randomUUID();
  const moderator = randomUUID();
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });
  const task = () => brokerRisk({ threshold: async () => THRESHOLD });

  const state = async (id: string) =>
    (
      await sql<{
        score: number | null;
        paused: boolean;
        held: boolean;
        pauses: number;
        dup: number;
      }>`
        select (select score from private.broker_risk where user_id = ${id}) as score,
               p.is_paused as paused, p.review_hold_at is not null as held,
               (select count(*)::int from private.moderation_actions
                 where target_user = ${id} and action = 'pause') as pauses,
               (select count(*)::int from private.broker_signals
                 where user_id = ${id} and signal = 'dup_photo') as dup
          from public.profiles p where p.id = ${id}`.execute(db)
    ).rows[0]!;

  beforeAll(async () => {
    db = createDatabase(URL!);
    await db.transaction().execute(async (tx) => {
      for (const id of [broker, member, selfPaused, moderator])
        await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
          tx,
        );
      await sql`insert into public.profiles (id, display_name, intent) values
        (${broker}, 'Broker', 'have_room'), (${member}, 'Member', 'need_room'),
        (${selfPaused}, 'Away', 'need_room')`.execute(tx);
      await sql`insert into private.staff_roles (user_id, role) values (${moderator}, 'moderator')`.execute(
        tx,
      );
    });
    // A listing of the broker's with a photo another owner used first (T3.8's finding).
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      const listing = randomUUID();
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk,
          room_type, furnishing, available_from, total_flatmates, current_flatmates,
          rent_per_person_inr, deposit_per_person_inr)
        values (${listing}, ${broker}, 'pending_review', 'Room near metro', (select min(id) from ref.areas),
          extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
          '2026-12-15', 3, 2, 18000, 36000)`.execute(tx);
      await sql`insert into private.listing_flags (listing_id, kind, weight, details)
        values (${listing}, 'duplicate_photo', 60, ${JSON.stringify({ otherListings: randomUUID(), count: 1 })}::jsonb)`.execute(
        tx,
      );
      // A finding a moderator already cleared is no signal.
      await sql`insert into private.listing_flags (listing_id, kind, weight, details, resolved_at)
        values (${listing}, 'duplicate_photo', 60, ${JSON.stringify({ otherListings: randomUUID(), count: 1 })}::jsonb, now())`.execute(
        tx,
      );
    });
  });

  afterAll(async () => {
    const ids = [broker, member, selfPaused, moderator];
    await db.transaction().execute(async (tx) => {
      await sql`set local app.audit_purge = 'on'`.execute(tx);
      await sql`delete from private.moderation_actions where target_user in (${sql.join(ids)})`.execute(
        tx,
      );
      await sql`delete from private.audit_log where target_id in (${sql.join(ids)})`.execute(tx);
      await sql`delete from auth.users where id in (${sql.join(ids)})`.execute(tx);
    });
    await db?.destroy();
  });

  it('nobody is paused until the founder sets a threshold', async () => {
    expect(await pauseThreshold(db)).toBeNull();
  });

  it('scores signals, pauses once at the threshold, and a restore lifts the hold', async () => {
    // 50 chat signals of weight 100 for the broker (5000), one small one for the member.
    await sql`insert into private.broker_signals (user_id, signal, weight, details)
      select ${broker}, 'keyword', 100, '{}'::jsonb from generate_series(1, 50)`.execute(db);
    await sql`insert into private.broker_signals (user_id, signal, weight, details)
      values (${member}, 'payment_ask', 15, '{}'::jsonb)`.execute(db);

    const out = await task().run(ctx());
    expect(out).toMatchObject({ paused: expect.any(Number), thresholdSet: 1 });
    expect(await state(broker)).toEqual({
      score: 5060,
      paused: true,
      held: true,
      pauses: 1,
      dup: 1,
    });
    expect(await state(member)).toEqual({
      score: 15,
      paused: false,
      held: false,
      pauses: 0,
      dup: 0,
    });
    const action = (
      await sql<{
        id: string;
        actor_role: string;
        actor_id: string | null;
        details: Record<string, unknown>;
      }>`
        select id, actor_role, actor_id, details from private.moderation_actions
         where target_user = ${broker} and action = 'pause'`.execute(db)
    ).rows[0]!;
    expect(action).toMatchObject({
      actor_role: 'system',
      actor_id: null,
      details: { rule: 'broker_risk', score: 5060, threshold: THRESHOLD },
    });
    // The member is told, with the action to appeal; never the score or the signals.
    const told = await sql<{ type: string; params: Record<string, unknown> }>`
      select type, params from public.notifications where user_id = ${broker}`.execute(db);
    expect(told.rows).toEqual([{ type: 'account.paused', params: { actionId: action.id } }]);

    // Running again adds no signal and no second pause; the member cannot unpause themselves.
    await task().run(ctx());
    expect(await state(broker)).toMatchObject({ dup: 1, pauses: 1, held: true });
    await expect(
      sql`update public.profiles set is_paused = false where id = ${broker}`.execute(db),
    ).rejects.toThrow(/profiles_review_hold_chk/);

    // Restoring a removed photo is no verdict on the account: the hold stays.
    await sql`insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role, content_type, content_id)
      values (${broker}, 'restore', 'Photo was fine', ${moderator}, 'moderator', 'photo', ${randomUUID()})`.execute(
      db,
    );
    await task().run(ctx());
    expect(await state(broker)).toMatchObject({ score: 5060, held: true, pauses: 1 });

    // Overturning an old warning on appeal (T6.2) is no verdict on the account either.
    const warn = (
      await sql<{
        id: string;
      }>`insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
        values (${broker}, 'warn', 'Spammy messages', ${moderator}, 'moderator') returning id`.execute(
        db,
      )
    ).rows[0]!.id;
    await sql`insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role, details)
      values (${broker}, 'restore', 'Warning overturned', ${moderator}, 'moderator',
              ${JSON.stringify({ appealOf: warn })}::jsonb)`.execute(db);
    await task().run(ctx());
    expect(await state(broker)).toMatchObject({ score: 5060, held: true, pauses: 1 });

    // A moderator restores the account: the hold goes, and only later signals count.
    await sql`insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
      values (${broker}, 'restore', 'Reviewed: a genuine flatmate', ${moderator}, 'moderator')`.execute(
      db,
    );
    expect(await state(broker)).toMatchObject({ paused: false, held: false });
    await task().run(ctx());
    expect(await state(broker)).toMatchObject({ score: 0, paused: false, pauses: 1 });

    // New signals right after the decision are scored, but nobody is paused straight after staff
    // decided; the next run (a day later) would.
    await sql`insert into private.broker_signals (user_id, signal, weight, details)
      select ${broker}, 'keyword', 100, '{}'::jsonb from generate_series(1, 50)`.execute(db);
    await task().run(ctx());
    expect(await state(broker)).toMatchObject({ score: 5000, paused: false, pauses: 1 });
  });

  it('a member who had paused themselves stays paused after the restore', async () => {
    await sql`update public.profiles set is_paused = true where id = ${selfPaused}`.execute(db);
    await sql`insert into private.broker_signals (user_id, signal, weight, details)
      select ${selfPaused}, 'payment_ask', 100, '{}'::jsonb from generate_series(1, 50)`.execute(
      db,
    );
    await task().run(ctx());
    expect(await state(selfPaused)).toMatchObject({ paused: true, held: true, pauses: 1 });
    await sql`insert into private.moderation_actions (target_user, action, reason, actor_id, actor_role)
      values (${selfPaused}, 'restore', 'Reviewed', ${moderator}, 'moderator')`.execute(db);
    expect(await state(selfPaused)).toMatchObject({ paused: true, held: false });
  });
});

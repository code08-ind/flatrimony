/**
 * Review-round tasks on Postgres (v1.1; FR-PASS-03, 04): a round opens 30 days after an active stay
 * started and every 6 months, for the members living there (once each, everyone told); a stay not
 * yet confirmed or with one member gets none; a round whose 14 days passed is revealed and its
 * members told. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { reviewRoundsOpen, reviewRoundsReveal } from '../../src/tasks/reviews.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('review rounds (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  const stays: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  async function members(n: number): Promise<string[]> {
    const ids = Array.from({ length: n }, () => randomUUID());
    users.push(...ids);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      for (const id of ids) {
        await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
          ${`9191${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
        await sql`insert into public.profiles (id, display_name, intent) values (${id}, 'Member', 'need_room')`.execute(
          tx,
        );
      }
    });
    return ids;
  }

  /** A stay that started `daysAgo` days ago (IST), with these members still living there. */
  async function stay(daysAgo: number, who: string[], status = 'active'): Promise<string> {
    const id = randomUUID();
    stays.push(id);
    const started = sql`(now() at time zone 'Asia/Kolkata')::date - ${daysAgo}::int`;
    await sql`insert into public.stays (id, status, started_on, activated_at)
      values (${id}, ${status}::public.stay_status, ${started},
              ${status === 'active' ? sql`now()` : null})`.execute(db);
    for (const u of who)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
        values (${id}, ${u}, ${started}, now())`.execute(db);
    return id;
  }

  const rounds = async (stayId: string) =>
    (
      await sql<{ trigger: string; members: number }>`
        select rr.trigger, (select count(*)::int from public.review_round_members rm
                             where rm.round_id = rr.id) as members
          from public.review_rounds rr where rr.stay_id = ${stayId} order by rr.due_on`.execute(db)
    ).rows;

  beforeAll(() => {
    db = createDatabase(URL!);
  });

  afterAll(async () => {
    if (stays.length)
      await sql`delete from public.stays where id in (${sql.join(stays)})`.execute(db);
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await db?.destroy();
  });

  it('opens the day-30 round once, for the members living there, and tells each', async () => {
    const [a, b, c] = await members(3);
    const due = await stay(31, [a!, b!, c!]);
    const early = await stay(10, await members(2));
    const alone = await stay(40, await members(1));
    const pending = await stay(40, await members(2), 'pending_confirmation');
    await reviewRoundsOpen().run(ctx());
    await reviewRoundsOpen().run(ctx());
    expect(await rounds(due)).toEqual([{ trigger: 'day_30', members: 3 }]);
    expect(await rounds(early)).toEqual([]);
    expect(await rounds(alone)).toEqual([]);
    expect(await rounds(pending)).toEqual([]);
    const told = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where type = 'stay.review_open' and user_id in (${a}, ${b}, ${c})`.execute(db);
    expect(told.rows[0]!.n).toBe(3);
  });

  it('every 6 months after the start too', async () => {
    const pair = await members(2);
    const old = await stay(200, pair);
    await reviewRoundsOpen().run(ctx());
    expect((await rounds(old)).map((r) => r.trigger)).toEqual(['day_30', 'six_months']);
  });

  it('reveals a round whose 14 days passed, telling its members', async () => {
    const [a, b] = await members(2);
    const s = await stay(31, [a!, b!]);
    await reviewRoundsOpen().run(ctx());
    await sql`update public.review_rounds set opened_at = now() - interval '15 days',
              reveal_at = now() - interval '1 day' where stay_id = ${s}`.execute(db);
    await reviewRoundsReveal().run(ctx());
    const row = await sql<{ revealed: boolean }>`select revealed_at is not null as revealed
      from public.review_rounds where stay_id = ${s}`.execute(db);
    expect(row.rows).toEqual([{ revealed: true }]);
    const told = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where type = 'stay.review_revealed' and user_id in (${a}, ${b})`.execute(db);
    expect(told.rows[0]!.n).toBe(2);
  });
});

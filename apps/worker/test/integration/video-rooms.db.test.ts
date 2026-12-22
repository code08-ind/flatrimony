/**
 * The sweep that closes 100ms rooms of ended or expired video tours (T16.4). Skipped without
 * DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { videoRoomSweep } from '../../src/tasks/video-rooms.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('video room sweep (Postgres)', () => {
  let db: Database;
  const a = randomUUID();
  const users: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  async function member(id: string): Promise<string> {
    users.push(id);
    const phone = `9198${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
    await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated', ${phone})`.execute(
      db,
    );
    await sql`insert into public.profiles (id, display_name, intent) values (${id}, 'T', 'need_room')`.execute(
      db,
    );
    return id;
  }

  /** Each tour is with someone new: two members have at most one match (matches_person_pair_key). */
  async function tour(
    provider: string,
    room: string,
    state: 'expired' | 'ended' | 'live',
  ): Promise<string> {
    const match = randomUUID();
    const b = await member(randomUUID());
    const [x, y] = a < b ? [a, b] : [b, a];
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown)
      values (${match}, ${x}, ${y}, 'person', 80, '{}'::jsonb)`.execute(db);
    const r = await sql<{ id: string }>`insert into public.video_tours
        (match_id, started_by, provider, room_ref, started_at, expires_at, ended_at)
      values (${match}, ${a}, ${provider}, ${room},
        ${state === 'live' ? sql`now() - interval '5 minutes'` : sql`now() - interval '40 minutes'`},
        ${state === 'live' ? sql`now() + interval '25 minutes'` : sql`now() - interval '10 minutes'`},
        ${state === 'ended' ? sql`now() - interval '20 minutes'` : null})
      returning id`.execute(db);
    return r.rows[0]!.id;
  }
  const closedAt = async (id: string) =>
    (
      await sql<{ room_closed_at: Date | null }>`select room_closed_at from public.video_tours
        where id = ${id}`.execute(db)
    ).rows[0]!.room_closed_at;

  beforeAll(async () => {
    db = createDatabase(URL!);
    await member(a);
  });
  afterAll(async () => {
    await sql`delete from auth.users where id = any(${users})`.execute(db);
    await db.destroy();
  });

  it('closes expired and ended rooms once, retries failures, and leaves live and other tours', async () => {
    const expired = await tour('hms', 'expiredroom1', 'expired');
    const ended = await tour('hms', 'endedroom123', 'ended');
    const live = await tour('hms', 'liveroom1234', 'live');
    const mock = await tour('mock_video', 'mock_room_x', 'ended');
    const seen: string[] = [];
    let fail = true;
    const task = videoRoomSweep({
      closeRoom: async (r) => {
        if (fail && r === 'endedroom123') throw Object.assign(new Error('x'), { status: 500 });
        seen.push(r);
      },
    });
    expect(await task.run(ctx())).toEqual({ closed: 1, failed: 1 });
    expect(await closedAt(expired)).not.toBeNull();
    expect(await closedAt(ended)).toBeNull(); // failed: retried next tick
    fail = false;
    expect(await task.run(ctx())).toEqual({ closed: 1, failed: 0 });
    expect(await closedAt(ended)).not.toBeNull();
    expect(await closedAt(live)).toBeNull();
    expect(await closedAt(mock)).toBeNull();
    expect(seen).toEqual(['expiredroom1', 'endedroom123']);
    // The expired one was marked ended too.
    const row = await sql<{
      ended_at: Date | null;
    }>`select ended_at from public.video_tours where id = ${expired}`.execute(db);
    expect(row.rows[0]!.ended_at).not.toBeNull();
  });
});

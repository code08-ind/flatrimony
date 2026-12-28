/**
 * Safety tasks on Postgres (T5.6; FR-SAFE-02, 03; docs/04 §12): sessions past their end are
 * ended at that time and every ended session's points, tokens and pending emails are cleared; emails
 * that failed are retried with backoff while the session is live, and given up after 5 tries or
 * when the contact is gone. Rows are written with triggers off (times in the past). Skipped
 * without DATABASE_URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFieldCipher } from '@flatrimony/field-crypto';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import { MAX_ATTEMPTS, safetyAlertRetries, safetyPurge } from '../../src/tasks/safety.js';
import type { EmailMessage, EmailProvider } from '@flatrimony/texting';

const URL = process.env.DATABASE_URL;
const cipher = createFieldCipher(randomBytes(32));
const WEB = 'https://web.flatrimony.test';

describe.skipIf(!URL)('safety purge and email retries (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  function sender(fail = false): EmailProvider & { sent: EmailMessage[] } {
    const sent: EmailMessage[] = [];
    return {
      name: 'test',
      sent,
      async send(m) {
        if (fail) throw Object.assign(new Error('down'), { name: 'EmailUnavailable' });
        sent.push(m);
      },
    };
  }

  async function member(name: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
        values (${id}, ${name}, 'need_room', true, 'female')`.execute(tx);
    });
    return id;
  }

  async function contact(userId: string, name: string, email: string): Promise<string> {
    const r = await sql<{
      id: string;
    }>`insert into public.trusted_contacts (user_id, name, email_enc, email_hint)
      values (${userId}, ${name}, ${cipher.encrypt(email, userId)}, ${email}) returning id`.execute(
      db,
    );
    return r.rows[0]!.id;
  }

  /** A session started `startedMinAgo` minutes ago, ending `endsInMin` from now (negative: past). */
  async function session(userId: string, startedMinAgo: number, endsInMin: number, type = 'visit') {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await sql`insert into public.safety_sessions (id, user_id, type, share_token_hash, started_at, expires_at)
      values (${id}, ${userId}, ${type}::public.safety_session_type, ${randomBytes(32)},
        now() - (${startedMinAgo} * interval '1 minute'), now() + (${endsInMin} * interval '1 minute'))`.execute(
      db,
    );
    return { id, token };
  }

  async function alert(
    s: { id: string; token: string },
    contactId: string | null,
    name: string,
    attempts: number,
    lastAttemptMinAgo: number,
  ) {
    const r = await sql<{ id: string }>`insert into private.safety_alerts
        (session_id, contact_id, contact_name, locale, token_enc, attempts, last_attempt_at)
      values (${s.id}, ${contactId}, ${name}, 'en', ${cipher.encrypt(s.token, s.id)}, ${attempts},
        now() - (${lastAttemptMinAgo} * interval '1 minute')) returning id`.execute(db);
    return r.rows[0]!.id;
  }

  const alertRow = async (id: string) =>
    (
      await sql<{ status: string; attempts: number; token: boolean }>`select status, attempts,
        token_enc is not null as token from private.safety_alerts where id = ${id}`.execute(db)
    ).rows[0]!;

  beforeAll(() => {
    db = createDatabase(URL!);
  });

  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await db?.destroy();
  });

  it('ends sessions past their end, at that time, and clears every ended session', async () => {
    const asha = await member('Asha');
    const priya = await contact(asha, 'Priya', '+919811111111');
    const old = await session(asha, 200, -20);
    const live = await session(asha, 10, 60);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      for (const s of [old, live])
        await sql`insert into private.safety_location_points (session_id, recorded_at, location)
          values (${s.id}, now() - interval '5 minutes', extensions.st_point(77.09, 28.49)::extensions.geography)`.execute(
          tx,
        );
    });
    const oldAlert = await alert(old, priya, 'Priya', 1, 30);
    const liveAlert = await alert(live, priya, 'Priya', 1, 30);

    const out = await safetyPurge().run(ctx());
    expect(out).toMatchObject({ ended: expect.any(Number) });
    const ended = await sql<{
      same: boolean;
    }>`select ended_at = expires_at as same from public.safety_sessions
      where id = ${old.id}`.execute(db);
    expect(ended.rows[0]!.same).toBe(true);
    const pts = await sql<{
      session_id: string;
    }>`select session_id from private.safety_location_points
      where session_id in (${old.id}, ${live.id})`.execute(db);
    expect(pts.rows.map((r) => r.session_id)).toEqual([live.id]);
    expect(await alertRow(oldAlert)).toEqual({ status: 'failed', attempts: 1, token: false });
    expect(await alertRow(liveAlert)).toEqual({ status: 'pending', attempts: 1, token: true });

    // Running again changes nothing more.
    await safetyPurge().run(ctx());
    expect(await alertRow(liveAlert)).toEqual({ status: 'pending', attempts: 1, token: true });
  });

  it('retries a failed text with the link, backing off, and gives up after 5 tries or without a contact', async () => {
    const meera = await member('Meera');
    const priya = await contact(meera, 'Priya', 'priya@example.com');
    const rahul = await contact(meera, 'Rahul', 'rahul@example.com');
    const s = await session(meera, 10, 120);
    const due = await alert(s, priya, 'Priya', 1, 2);
    // Two tries made, the last a minute ago: it waits 2 minutes.
    const waiting = await alert(s, rahul, 'Rahul', 2, 1);
    const ended = await session(meera, 10, 120, 'sos');
    const removed = await alert(ended, null, 'Dev', 1, 5);

    // Just made by the API, which is still sending it: left alone for a minute.
    const fresh = (
      await sql<{
        id: string;
      }>`insert into private.safety_alerts (session_id, contact_id, contact_name, locale, token_enc)
        values (${ended.id}, ${await contact(meera, 'Maa', 'maa@example.com')}, 'Maa', 'en',
          ${cipher.encrypt(ended.token, ended.id)}) returning id`.execute(db)
    ).rows[0]!.id;
    const ok = sender();
    // Other tests' pending alerts may be sent too: look at this test's addresses only.
    await safetyAlertRetries({ cipher, email: ok, webAppUrl: WEB }).run(ctx());
    const mine = ok.sent.filter((x) => ['priya@example.com', 'rahul@example.com'].includes(x.to));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.to).toBe('priya@example.com');
    expect(mine[0]!.text).toContain(`${WEB}/en/s#${s.token}`);
    expect(mine[0]!.text).toContain('Meera');
    // The API's own first try used the same key, so one that arrived is not delivered twice.
    expect(mine[0]!.idempotencyKey).toBe(`safety-${due}`);
    expect(await alertRow(due)).toMatchObject({ status: 'sent', attempts: 2 });
    expect(await alertRow(waiting)).toMatchObject({ status: 'pending', attempts: 2 });
    expect(await alertRow(removed)).toMatchObject({ status: 'failed' });
    expect(await alertRow(fresh)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(ok.sent.some((x) => x.to === 'maa@example.com')).toBe(false);

    // The vendor down: one more try is counted; the fifth gives up.
    const down = sender(true);
    const lastTry = await alert(
      await session(meera, 10, 120),
      rahul,
      'Rahul',
      MAX_ATTEMPTS - 1,
      60,
    );
    await sql`update private.safety_alerts set last_attempt_at = now() - interval '1 hour' where id = ${waiting}`.execute(
      db,
    );
    await safetyAlertRetries({ cipher, email: down, webAppUrl: WEB }).run(ctx());
    expect(await alertRow(waiting)).toMatchObject({ status: 'pending', attempts: 3 });
    expect(await alertRow(lastTry)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
  });
});

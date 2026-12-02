/**
 * Push on Postgres (T5.7; FR-NOTIF-01, 03, 04): each new notification pushed once to the member's
 * devices in their language; muted categories, no device, read before it went and too old are not
 * pushed; quiet hours hold it, except safety; failures retried, then given up; dead tokens dropped.
 * Rows are written with triggers off. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/db.js';
import { createLogger } from '../../src/log.js';
import type { PushMessage, PushOutcome, PushSender } from '../../src/push.js';
import { MAX_PUSH_ATTEMPTS, notificationPush } from '../../src/tasks/notifications.js';

const URL = process.env.DATABASE_URL;
// 12:00 in India: outside the default quiet hours.
const NOON_IST = Date.parse('2026-12-02T06:30:00Z');

describe.skipIf(!URL)('push delivery (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  const ctx = () => ({
    db,
    log: createLogger('error', () => {}),
    signal: new AbortController().signal,
  });

  function sender(answer: (m: PushMessage) => PushOutcome = () => 'ok') {
    const sent: PushMessage[] = [];
    const s: PushSender = {
      name: 'test',
      async send(messages) {
        sent.push(...messages);
        return messages.map(answer);
      },
    };
    return { s, sent };
  }

  async function member(name: string, opts: { token?: string; locale?: 'en' | 'hi' } = {}) {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role) values (${id}, 'authenticated', 'authenticated')`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent, locale)
        values (${id}, ${name}, 'need_room', ${opts.locale ?? 'en'}::public.app_locale)`.execute(
        tx,
      );
      if (opts.token)
        await sql`insert into public.devices (user_id, device_hash, platform, app_version, push_token)
          values (${id}, ${Buffer.alloc(32, users.length)}, 'android', '0.1.0', ${opts.token})`.execute(
          tx,
        );
    });
    return id;
  }

  async function notify(
    userId: string,
    type: string,
    titleKey: string,
    params: object = {},
    ageHours = 0,
  ) {
    const r = await sql<{
      id: string;
    }>`insert into public.notifications (user_id, type, title_key, params, deep_link, created_at)
      values (${userId}, ${type}, ${titleKey}, ${JSON.stringify(params)}::jsonb, 'flatrimony://safety',
        now() - (${ageHours} * interval '1 hour')) returning id`.execute(db);
    return r.rows[0]!.id;
  }

  const state = async (id: string) =>
    (
      await sql<{
        push_state: string | null;
        push_attempts: number;
      }>`select push_state, push_attempts
        from public.notifications where id = ${id}`.execute(db)
    ).rows[0]!;

  beforeAll(() => {
    db = createDatabase(URL!);
  });
  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await db?.destroy();
  });

  it("pushes once, in the member's language; muted, no device, read and too old are not pushed", async () => {
    const token = `ExponentPushToken[${randomUUID()}]`;
    const asha = await member('Asha', { token });
    const meera = await member('Meera', {
      token: `ExponentPushToken[${randomUUID()}]`,
      locale: 'hi',
    });
    const nobody = await member('Nobody');
    const [a, b] = asha < meera ? [asha, meera] : [meera, asha];
    const matchId = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown)
      values (${matchId}, ${a}, ${b}, 'person', 80, '{}'::jsonb)`.execute(db);
    await sql`insert into public.notification_settings (user_id, muted_categories) values (${meera}, '{listings}')`.execute(
      db,
    );

    const matched = await notify(asha, 'match.created', 'notifications.match.created', { matchId });
    const message = await notify(meera, 'message.received', 'notifications.message.received', {
      matchId,
    });
    const listing = await notify(meera, 'listing.expiring', 'notifications.listing.expiring');
    const noDevice = await notify(nobody, 'match.created', 'notifications.match.created');
    const old = await notify(asha, 'meetup.accepted', 'notifications.meetup.accepted', {}, 25);
    const read = await notify(asha, 'meetup.proposed', 'notifications.meetup.proposed');
    await sql`update public.notifications set read_at = now() where id = ${read}`.execute(db);

    const { s, sent } = sender();
    await notificationPush({ sender: s, now: () => NOON_IST }).run(ctx());
    const toAsha = sent.filter((m) => m.to === token);
    expect(toAsha).toHaveLength(1);
    expect(toAsha[0]).toMatchObject({
      title: "It's a Rishta! You have a new match.",
      channelId: 'matches',
      data: { type: 'match.created', notificationId: matched },
    });
    // Hindi, naming the sender only (never the message: FR-NOTIF-04).
    const toMeera = sent.filter((m) => m.data.notificationId === message);
    expect(toMeera).toHaveLength(1);
    expect(toMeera[0]).toMatchObject({
      title: 'Asha का नया संदेश',
      channelId: 'messages',
      priority: 'high',
    });
    expect(await state(matched)).toMatchObject({ push_state: 'sent' });
    expect(await state(listing)).toMatchObject({ push_state: 'muted' });
    expect(await state(noDevice)).toMatchObject({ push_state: 'no_device' });
    expect(await state(old)).toMatchObject({ push_state: 'expired' });
    expect(await state(read)).toMatchObject({ push_state: 'read' });

    // Once only.
    const again = sender();
    await notificationPush({ sender: again.s, now: () => NOON_IST }).run(ctx());
    expect(again.sent.filter((m) => m.to === token)).toHaveLength(0);
  });

  it('quiet hours hold a push until they end; safety goes at once', async () => {
    const token = `ExponentPushToken[${randomUUID()}]`;
    const ria = await member('Ria', { token });
    const match = await notify(ria, 'match.created', 'notifications.match.created');
    const safety = await notify(
      ria,
      'safety.session_started',
      'notifications.safety.sessionStarted',
    );
    // 23:30 in India.
    const night = Date.parse('2026-12-02T18:00:00Z');
    const { s, sent } = sender();
    await notificationPush({ sender: s, now: () => night }).run(ctx());
    expect(sent.filter((m) => m.to === token).map((m) => m.channelId)).toEqual(['safety']);
    expect(await state(match)).toMatchObject({ push_state: null });
    expect(await state(safety)).toMatchObject({ push_state: 'sent' });
    await notificationPush({ sender: s, now: () => NOON_IST }).run(ctx());
    expect(await state(match)).toMatchObject({ push_state: 'sent' });
  });

  it('a failed push is tried again, then given up; a dead token is forgotten', async () => {
    const token = `ExponentPushToken[${randomUUID()}]`;
    const dead = `ExponentPushToken[${randomUUID()}]`;
    const kavya = await member('Kavya', { token });
    const gone = await member('Gone', { token: dead });
    const n = await notify(kavya, 'meetup.accepted', 'notifications.meetup.accepted');
    const m = await notify(gone, 'meetup.accepted', 'notifications.meetup.accepted');
    const down = sender((msg) => (msg.to === dead ? 'unregistered' : 'error'));
    for (let i = 0; i < MAX_PUSH_ATTEMPTS; i += 1) {
      await notificationPush({ sender: down.s, now: () => NOON_IST }).run(ctx());
      if (i < MAX_PUSH_ATTEMPTS - 1)
        expect(await state(n)).toMatchObject({ push_state: null, push_attempts: i + 1 });
    }
    expect(await state(n)).toMatchObject({
      push_state: 'failed',
      push_attempts: MAX_PUSH_ATTEMPTS,
    });
    const tokens = await sql<{
      n: number;
    }>`select count(*)::int as n from public.devices where push_token = ${dead}`.execute(db);
    expect(tokens.rows[0]!.n).toBe(0);
    expect(['failed', 'no_device']).toContain((await state(m)).push_state ?? 'pending');
  });

  it("a row out of tries is given up; a closed chat's push names nobody", async () => {
    const token = `ExponentPushToken[${randomUUID()}]`;
    const neha = await member('Neha', { token });
    const ravi = await member('Ravi');
    const [a, b] = neha < ravi ? [neha, ravi] : [ravi, neha];
    const matchId = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status, closed_at, closed_reason, closed_by)
      values (${matchId}, ${a}, ${b}, 'person', 80, '{}'::jsonb, 'closed', now(), 'unmatched', ${ravi})`.execute(
      db,
    );
    const spent = await notify(neha, 'meetup.accepted', 'notifications.meetup.accepted');
    await sql`update public.notifications set push_attempts = ${MAX_PUSH_ATTEMPTS} where id = ${spent}`.execute(
      db,
    );
    const chat = await notify(neha, 'message.received', 'notifications.message.received', {
      matchId,
    });
    const { s, sent } = sender();
    await notificationPush({ sender: s, now: () => NOON_IST }).run(ctx());
    expect(await state(spent)).toMatchObject({ push_state: 'failed' });
    const toNeha = sent.filter((m) => m.to === token);
    expect(toNeha.map((m) => m.title)).toEqual(['You have a new message.']);
    expect(await state(chat)).toMatchObject({ push_state: 'sent' });
  });
});

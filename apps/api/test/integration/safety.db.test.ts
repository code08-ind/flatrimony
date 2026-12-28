/**
 * Safety on Postgres through HTTP (T5.6; FR-SAFE-01..03; docs/05 §8.12): trusted contacts (at most
 * 3, addresses only as a hint), safety sessions with emails to the contacts, location batches,
 * "I'm safe" purging the points, SOS (never refused, always 112) and the contacts' page by token.
 * Skipped without DATABASE_URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PublicSafetyView,
  SafetySession,
  SosResponse,
  TrustedContactList,
} from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { mockEmailProvider } from '@flatrimony/texting';
import { pgSafetyRepository } from '../../src/modules/safety/repository.js';

const url = process.env.DATABASE_URL;
const KEY = randomBytes(32);
const WEB = 'https://web.flatrimony.test';

describe.skipIf(!url)('safety (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  const mail = mockEmailProvider();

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

  /** An accepted meet-up tomorrow in a new match of `a` and `b`. */
  async function meetup(a: string, b: string, place = 'Cafe at Cyber Hub'): Promise<string> {
    const [x, y] = a < b ? [a, b] : [b, a];
    const matchId = randomUUID();
    const id = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown)
        values (${matchId}, ${x}, ${y}, 'person', 80, '{}'::jsonb)`.execute(tx);
      await sql`insert into public.meetups (id, match_id, proposed_by, starts_at, place_name, status, responded_by, responded_at)
        values (${id}, ${matchId}, ${a}, now() + interval '1 day', ${place}, 'accepted', ${b}, now())`.execute(
        tx,
      );
    });
    return id;
  }

  const address = () => `c-${randomUUID()}@example.com`;
  const as = (user: string, extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${user}.t.t`,
    ...extra,
  });
  const addContact = (user: string, name: string, email = address()) =>
    app.inject({
      method: 'POST',
      url: '/v1/me/trusted-contacts',
      headers: as(user),
      payload: { name, email },
    });
  const start = (user: string, body: Record<string, unknown> = { type: 'visit' }) =>
    app.inject({ method: 'POST', url: '/v1/safety/sessions', headers: as(user), payload: body });
  const sos = (user: string, body: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST',
      url: '/v1/safety/sos',
      headers: as(user, { 'idempotency-key': randomUUID() }),
      payload: body,
    });
  const points = (user: string, sessionId: string, list: unknown[]) =>
    app.inject({
      method: 'POST',
      url: `/v1/safety/sessions/${sessionId}/locations`,
      headers: as(user),
      payload: { points: list },
    });
  const end = (user: string, sessionId: string) =>
    app.inject({ method: 'POST', url: `/v1/safety/sessions/${sessionId}/end`, headers: as(user) });
  const page = (token: string) =>
    app.inject({ method: 'POST', url: '/v1/public/safety', payload: { token } });
  const tokenOf = (shareUrl: string) => shareUrl.slice(`${WEB}/en/s#`.length);

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({
        ...process.env,
        NODE_ENV: 'test',
        APP_ENV: 'local',
        FIELD_ENCRYPTION_KEY: `v1:${KEY.toString('base64')}`,
        WEB_APP_URL: WEB,
      }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      safetyRepo: (deps) => pgSafetyRepository(db, deps),
      emailProvider: mail,
    });
  });

  afterAll(async () => {
    if (users.length) {
      await sql`delete from public.matches where user_a in (${sql.join(users)}) or user_b in (${sql.join(users)})`.execute(
        db,
      );
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('trusted contacts: at most 3, addresses only as a hint, only the member removes them', async () => {
    const asha = await member('Asha');
    const other = await member('Rohan');
    const first = await addContact(asha, 'Priya', 'priya.sharma@example.com');
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({ name: 'Priya', emailHint: 'p…@example.com' });
    expect(JSON.stringify(first.json())).not.toContain('sharma');
    await addContact(asha, 'Rahul');
    await addContact(asha, 'Maa');
    const fourth = await addContact(asha, 'Dev');
    expect(fourth.statusCode).toBe(409);
    expect(fourth.json().code).toBe('safety.contacts_full');

    const list = TrustedContactList.parse(
      (
        await app.inject({ method: 'GET', url: '/v1/me/trusted-contacts', headers: as(asha) })
      ).json(),
    );
    expect(list.data.map((c) => c.name)).toEqual(['Priya', 'Rahul', 'Maa']);
    const stored = await sql<{ email_enc: Buffer }>`select email_enc from public.trusted_contacts
      where id = ${list.data[0]!.id}`.execute(db);
    expect(stored.rows[0]!.email_enc.toString('latin1')).not.toContain('sharma');

    const del = (user: string) =>
      app.inject({
        method: 'DELETE',
        url: `/v1/me/trusted-contacts/${list.data[0]!.id}`,
        headers: as(user),
      });
    expect((await del(other)).statusCode).toBe(404);
    expect((await del(asha)).statusCode).toBe(204);
    expect((await del(asha)).statusCode).toBe(404);

    expect((await addContact(asha, 'Priya', '+911234567890')).statusCode).toBe(422);
    expect((await addContact(asha, 'Line\nbreak')).statusCode).toBe(422);
  });

  it('sharing needs a contact; it emails each contact the link, once; a second start returns the live one', async () => {
    const meera = await member('Meera');
    const none = await start(meera);
    expect(none.statusCode).toBe(409);
    expect(none.json().code).toBe('safety.contacts_required');

    const priya = address();
    const rahul = address();
    await addContact(meera, 'Priya', priya);
    await addContact(meera, 'Rahul', rahul);
    mail.failFor(rahul);
    const res = await start(meera, { type: 'visit', durationMin: 120 });
    expect(res.statusCode).toBe(201);
    const s = SafetySession.parse(res.json());
    expect(s.shareUrl).toMatch(new RegExp(`^${WEB}/en/s#[A-Za-z0-9_-]{43}$`));
    expect(new Date(s.expiresAt).getTime() - new Date(s.startedAt).getTime()).toBeCloseTo(
      120 * 60_000,
      -4,
    );
    expect(s.alerts).toEqual([
      { name: 'Priya', status: 'sent' },
      { name: 'Rahul', status: 'pending' },
    ]);
    const text = mail.latest(priya)!.text;
    expect(text).toContain('Meera');
    expect(text).toContain(s.shareUrl);
    expect(text).toContain('112');
    expect(mail.latest(rahul)).toBeUndefined();

    // The token itself is stored nowhere in clear: only its hash, and encrypted on each alert.
    const token = tokenOf(s.shareUrl!);
    const row = await sql<{ n: number }>`select count(*)::int as n from public.safety_sessions
      where id = ${s.id} and encode(share_token_hash, 'escape') like ${`%${token}%`}`.execute(db);
    expect(row.rows[0]!.n).toBe(0);

    const again = await start(meera);
    expect(again.statusCode).toBe(200);
    expect(SafetySession.parse(again.json())).toMatchObject({ id: s.id });
    expect(again.json().shareUrl).toBeUndefined();

    const current = await app.inject({
      method: 'GET',
      url: '/v1/safety/sessions/current',
      headers: as(meera),
    });
    expect(current.json().session).toMatchObject({ id: s.id, type: 'visit' });
    const notes = await sql<{ n: number }>`select count(*)::int as n from public.notifications
      where user_id = ${meera} and type = 'safety.session_started'`.execute(db);
    expect(notes.rows[0]!.n).toBe(1);
  });

  it('points while live; the page shows the latest; "I\'m safe" deletes them and ends the link', async () => {
    const kavya = await member('Kavya');
    const stranger = await member('Stranger');
    await addContact(kavya, 'Priya');
    const s = SafetySession.parse((await start(kavya)).json());
    const token = tokenOf(s.shareUrl!);

    const now = Date.now();
    const at = (msAgo: number) => new Date(now - msAgo).toISOString();
    const added = await points(kavya, s.id, [
      { recordedAt: at(60_000), lat: 28.4951, lng: 77.0891, accuracyM: 12 },
      { recordedAt: at(1_000), lat: 28.4961, lng: 77.0901, accuracyM: 8 },
      // Long before the session: dropped, not the whole batch.
      { recordedAt: at(60 * 60_000), lat: 28.5, lng: 77.1 },
    ]);
    expect(added.statusCode).toBe(200);
    expect(added.json()).toEqual({ accepted: 2 });
    expect(
      (await points(stranger, s.id, [{ recordedAt: at(0), lat: 28.5, lng: 77.1 }])).statusCode,
    ).toBe(404);
    expect(
      (await points(kavya, s.id, new Array(21).fill({ recordedAt: at(0), lat: 1, lng: 1 })))
        .statusCode,
    ).toBe(422);

    const view = PublicSafetyView.parse((await page(token)).json());
    expect(view).toMatchObject({
      firstName: 'Kavya',
      type: 'visit',
      meetup: null,
      emergencyNumber: '112',
    });
    expect(view.lastLocation).toMatchObject({ lat: 28.4961, lng: 77.0901, accuracyM: 8 });
    expect((await page(token)).headers['cache-control']).toBe('no-store');

    expect((await end(stranger, s.id)).statusCode).toBe(404);
    const ended = await end(kavya, s.id);
    expect(ended.statusCode).toBe(200);
    expect(ended.json().endedAt).not.toBeNull();
    const left = await sql<{
      n: number;
    }>`select count(*)::int as n from private.safety_location_points
      where session_id = ${s.id}`.execute(db);
    expect(left.rows[0]!.n).toBe(0);
    const tokens = await sql<{ n: number }>`select count(*)::int as n from private.safety_alerts
      where session_id = ${s.id} and token_enc is not null`.execute(db);
    expect(tokens.rows[0]!.n).toBe(0);

    const gone = await page(token);
    expect(gone.statusCode).toBe(410);
    expect(gone.json().code).toBe('safety.session_over');
    expect(
      (await points(kavya, s.id, [{ recordedAt: at(0), lat: 28.5, lng: 77.1 }])).statusCode,
    ).toBe(410);
    expect((await end(kavya, s.id)).statusCode).toBe(200);
    expect(
      (
        await app.inject({ method: 'GET', url: '/v1/safety/sessions/current', headers: as(kavya) })
      ).json(),
    ).toEqual({
      session: null,
    });
  });

  it("a visit names only an accepted meet-up of the member's own open match; the page shows it", async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const outsider = await member('Outsider');
    await addContact(asha, 'Priya');
    await addContact(outsider, 'Ravi');
    const mu = await meetup(asha, meera, 'Cafe at Cyber Hub');
    expect((await start(outsider, { type: 'visit', meetupId: mu })).statusCode).toBe(404);
    const s = SafetySession.parse((await start(asha, { type: 'visit', meetupId: mu })).json());
    expect(s.meetupId).toBe(mu);
    const view = PublicSafetyView.parse((await page(tokenOf(s.shareUrl!))).json());
    expect(view.meetup?.placeName).toBe('Cafe at Cyber Hub');
    expect(view.lastLocation).toBeNull();
  });

  it('SOS: never refused, always 112, texts every contact and puts the location on the page', async () => {
    const lone = await member('Lone');
    const alone = await sos(lone);
    expect(alone.statusCode).toBe(201);
    expect(SosResponse.parse(alone.json())).toMatchObject({
      emergencyNumber: '112',
      session: { type: 'sos', alerts: [] },
    });

    const ria = await member('Ria');
    const priya = address();
    await addContact(ria, 'Priya', priya);
    // Someone else's meet-up is left out, never a reason to refuse.
    const a = await member('A');
    const b = await member('B');
    const notHers = await meetup(a, b);
    const res = await sos(ria, {
      location: { lat: 28.6139, lng: 77.209, accuracyM: 20 },
      meetupId: notHers,
    });
    expect(res.statusCode).toBe(201);
    const out = SosResponse.parse(res.json());
    expect(out.session.meetupId).toBeNull();
    expect(out.session.alerts).toEqual([{ name: 'Priya', status: 'sent' }]);
    expect(mail.latest(priya)!.subject).toContain('SOS');
    const view = PublicSafetyView.parse((await page(tokenOf(out.session.shareUrl!))).json());
    expect(view).toMatchObject({
      type: 'sos',
      firstName: 'Ria',
      lastLocation: { lat: 28.6139, lng: 77.209 },
    });

    // The same key again is a replay (no second email); no key at all still goes through.
    const key = randomUUID();
    const once = (k?: string) =>
      app.inject({
        method: 'POST',
        url: '/v1/safety/sos',
        headers: as(ria, k ? { 'idempotency-key': k } : {}),
        payload: {},
      });
    const sentBefore = mail.sentCount;
    const firstTry = await once(key);
    const replay = await once(key);
    expect(replay.json().session.id).toBe(firstTry.json().session.id);
    expect(mail.sentCount).toBe(sentBefore + 1);
    expect((await once()).statusCode).toBe(201);
  });

  it('an SOS during a visit takes it over: one live session, its meet-up kept, the old link ended', async () => {
    const neha = await member('Neha');
    const other = await member('Other');
    await addContact(neha, 'Priya');
    const mu = await meetup(neha, other);
    const visit = SafetySession.parse((await start(neha, { type: 'visit', meetupId: mu })).json());
    const out = SosResponse.parse((await sos(neha)).json());
    expect(out.session.meetupId).toBe(mu);
    expect((await page(tokenOf(visit.shareUrl!))).statusCode).toBe(410);
    const live = await sql<{ n: number }>`select count(*)::int as n from public.safety_sessions
      where user_id = ${neha} and ended_at is null`.execute(db);
    expect(live.rows[0]!.n).toBe(1);
    expect((await end(neha, out.session.id)).statusCode).toBe(200);
    expect(
      (
        await app.inject({ method: 'GET', url: '/v1/safety/sessions/current', headers: as(neha) })
      ).json(),
    ).toEqual({ session: null });
  });

  it('no mailbox twice, not your own; sharing for a meet-up opens a day before it', async () => {
    const tara = await member('Tara');
    const friend = await member('Friend');
    const mine = `tara.${randomUUID()}@gmail.com`;
    await sql`update auth.users set email = ${mine} where id = ${tara}`.execute(db);
    const own = await addContact(tara, 'Me', mine.replace('tara.', 'Tara'));
    expect(own.statusCode).toBe(422);
    expect(own.json().code).toBe('safety.contacts_own');
    expect((await addContact(tara, 'Maa', 'maa@example.com')).statusCode).toBe(201);
    const twice = await addContact(tara, 'Mom', 'Maa+1@example.com');
    expect(twice.statusCode).toBe(409);
    expect(twice.json().code).toBe('safety.contacts_duplicate');

    const later = await meetup(tara, friend);
    await sql`update public.meetups set starts_at = now() + interval '5 days' where id = ${later}`.execute(
      db,
    );
    const early = await start(tara, { type: 'visit', meetupId: later });
    expect(early.statusCode).toBe(409);
    expect(early.json().code).toBe('conflict');
  });

  it('SOS drops a bad location or unknown fields instead of refusing; a visit during an SOS is that SOS', async () => {
    const isha = await member('Isha');
    await addContact(isha, 'Priya');
    const bad = await sos(isha, { location: { lat: 200, lng: 77 }, extra: true, meetupId: 'nope' });
    expect(bad.statusCode).toBe(201);
    const out = SosResponse.parse(bad.json());
    expect(out.session.meetupId).toBeNull();
    const visit = await start(isha);
    expect(visit.statusCode).toBe(200);
    expect(visit.json()).toMatchObject({ id: out.session.id, type: 'sos' });
    const noBody = await app.inject({ method: 'POST', url: '/v1/safety/sos', headers: as(isha) });
    expect(noBody.statusCode).toBe(201);
  });

  it('the page answers 410 for a malformed or unknown token', async () => {
    expect((await page('short')).statusCode).toBe(410);
    expect((await page(randomBytes(32).toString('base64url'))).statusCode).toBe(410);
  });
});

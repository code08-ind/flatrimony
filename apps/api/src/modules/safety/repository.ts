/**
 * Safety in Postgres (T5.6; FR-SAFE-01..03; docs/05 §8.12, docs/04 §15.20).
 *
 *   * Trusted contacts: at most 3 a member (the table's trigger counts under the member's lock);
 *     the address is AES-GCM encrypted (context: the member's id), shown back as a hint.
 *   * Sessions: a visit ("share my live location") or an SOS. The link's token is 32 random bytes;
 *     the session keeps its SHA-256 only, and each alert keeps it encrypted (context: the session
 *     id) while the session is live, so the worker can retry an email that failed.
 *   * Points: accepted only while the session is live (the table's trigger), deleted when it ends.
 *
 * Nothing here logs or returns a contact's address, a token or a location to anyone but the member
 * (and, by token, their trusted contacts' page).
 */
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { FieldCipher } from '@flatrimony/field-crypto';
import {
  accountMailbox,
  emailHint,
  SAFETY_LIMITS,
  type SafetyAlert,
  type SafetyPoint,
} from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

export interface ContactRow {
  id: string;
  name: string;
  emailHint: string;
  createdAt: Date;
}

export interface SessionRow {
  id: string;
  type: 'visit' | 'sos';
  meetupId: string | null;
  startedAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  alerts: (SafetyAlert & { id: string })[];
}

/** An email to send now: the contact's address in clear, only on its way to the sender. */
export interface Outgoing {
  alertId: string;
  name: string;
  email: string;
}

export type StartOutcome =
  | {
      status: 'ok';
      created: boolean;
      session: SessionRow;
      token: string | null;
      outgoing: Outgoing[];
    }
  | { status: 'no_contacts' }
  | { status: 'meetup_not_found' }
  /** Its meet-up is more than a day away, or over (sharing opens a day before, until 3 h after). */
  | { status: 'meetup_not_now' };

export type PointsOutcome =
  { status: 'ok'; accepted: number } | { status: 'not_found' } | { status: 'over' };

export interface PublicRow {
  firstName: string;
  type: 'visit' | 'sos';
  startedAt: Date;
  expiresAt: Date;
  lastLocation: { lat: number; lng: number; accuracyM: number | null; recordedAt: Date } | null;
  meetup: { placeName: string; startsAt: Date } | null;
}

export interface SafetyRepository {
  /** The member's first name, as their trusted contacts know them. */
  firstName(userId: string): Promise<string>;
  contacts(userId: string): Promise<ContactRow[]>;
  addContact(
    userId: string,
    contact: { name: string; email: string },
  ): Promise<
    | { status: 'ok'; contact: ContactRow }
    | { status: 'full' }
    | { status: 'duplicate' }
    | { status: 'own' }
  >;
  removeContact(userId: string, contactId: string): Promise<boolean>;
  /** The member's live session (not ended, not expired), if any. */
  current(userId: string): Promise<SessionRow | null>;
  /** Starts sharing for a visit; a live visit session is returned as it is (created false). */
  startVisit(
    userId: string,
    input: { meetupId?: string; durationMin: number },
    locale: 'en' | 'hi',
  ): Promise<StartOutcome>;
  /** An SOS: a new session (with the location, when given) and an email to every contact. */
  sos(
    userId: string,
    input: { location?: { lat: number; lng: number; accuracyM?: number }; meetupId?: string },
    locale: 'en' | 'hi',
  ): Promise<{ session: SessionRow; token: string; outgoing: Outgoing[] }>;
  addPoints(userId: string, sessionId: string, points: SafetyPoint[]): Promise<PointsOutcome>;
  /** "I'm safe": ends the session and deletes its points; null when it is not the member's. */
  end(userId: string, sessionId: string): Promise<SessionRow | null>;
  /** Records a send attempt's outcome. */
  markSent(alertId: string): Promise<void>;
  markAttempt(alertId: string): Promise<void>;
  /** The trusted contacts' page, by the link's token; null when unknown, ended or expired. */
  publicView(token: string): Promise<PublicRow | null>;
}

export const tokenHash = (token: string) => createHash('sha256').update(token, 'utf8').digest();
const newToken = () => randomBytes(32).toString('base64url');

/** A link's token: 32 random bytes, base64url (43 characters). */
export const isToken = (s: string) => /^[A-Za-z0-9_-]{43}$/.test(s);

export function pgSafetyRepository(db: Database, deps: { cipher: FieldCipher }): SafetyRepository {
  const { cipher } = deps;

  async function sessionRow(tx: Database, sessionId: string): Promise<SessionRow | null> {
    const s = await tx
      .selectFrom('safety_sessions')
      .select(['id', 'type', 'meetup_id', 'started_at', 'expires_at', 'ended_at'])
      .where('id', '=', sessionId)
      .executeTakeFirst();
    if (!s) return null;
    const alerts = await tx
      .selectFrom('private.safety_alerts')
      .select(['id', 'contact_name', 'status'])
      .where('session_id', '=', sessionId)
      .orderBy('created_at')
      .orderBy('contact_name')
      .execute();
    return {
      id: s.id,
      type: s.type,
      meetupId: s.meetup_id,
      startedAt: s.started_at,
      expiresAt: s.expires_at,
      endedAt: s.ended_at,
      alerts: alerts.map((a) => ({
        id: a.id,
        name: a.contact_name,
        status: a.status as SafetyAlert['status'],
      })),
    };
  }

  /** The session, its alerts (one per contact, the token encrypted) and the texts to send. */
  async function create(
    tx: Database,
    userId: string,
    input: { type: 'visit' | 'sos'; meetupId: string | null; minutes: number },
    locale: 'en' | 'hi',
  ) {
    const token = newToken();
    const created = await tx
      .insertInto('safety_sessions')
      .values({
        user_id: userId,
        type: input.type,
        meetup_id: input.meetupId,
        share_token_hash: tokenHash(token),
        expires_at: sql<Date>`now() + make_interval(mins => ${input.minutes})`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const contacts = await tx
      .selectFrom('trusted_contacts')
      .select(['id', 'name', 'email_enc'])
      .where('user_id', '=', userId)
      .where('email_enc', 'is not', null)
      .orderBy('created_at')
      .execute();
    const outgoing: Outgoing[] = [];
    for (const c of contacts) {
      const alert = await tx
        .insertInto('private.safety_alerts')
        .values({
          session_id: created.id,
          contact_id: c.id,
          contact_name: c.name,
          locale,
          token_enc: cipher.encrypt(token, created.id),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      outgoing.push({
        alertId: alert.id,
        name: c.name,
        email: cipher.decrypt(c.email_enc!, userId),
      });
    }
    return { id: created.id, token, outgoing };
  }

  /** The caller's accepted meet-up in one of their open matches (a block closes the match). */
  async function ownMeetup(tx: Database, userId: string, meetupId: string) {
    const { rows } = await sql<{ id: string; now_ok: boolean }>`
      select mu.id,
             now() between mu.starts_at - interval '24 hours'
                       and mu.starts_at + make_interval(mins => ${SAFETY_LIMITS.maxSessionMinutes}) as now_ok
        from public.meetups mu join public.matches m on m.id = mu.match_id
       where mu.id = ${meetupId} and ${userId} in (m.user_a, m.user_b)
         and m.status <> 'closed' and mu.status = 'accepted'`.execute(tx);
    return rows[0] ?? null;
  }

  async function live(tx: Database, userId: string, type?: 'visit' | 'sos') {
    let q = tx
      .selectFrom('safety_sessions')
      .select('id')
      .where('user_id', '=', userId)
      .where('ended_at', 'is', null)
      .where('expires_at', '>', sql<Date>`now()`)
      .orderBy('started_at', 'desc')
      .limit(1);
    if (type) q = q.where('type', '=', type);
    return (await q.executeTakeFirst())?.id ?? null;
  }

  /**
   * Ends a session (a live one now, an expired one at its expiry) and clears it: points deleted,
   * its links' tokens wiped, emails still pending given up.
   */
  async function endIn(tx: Database, sessionId: string) {
    await tx
      .updateTable('safety_sessions')
      .set({ ended_at: sql<Date>`least(now(), expires_at)` })
      .where('id', '=', sessionId)
      .where('ended_at', 'is', null)
      .execute();
    await tx
      .deleteFrom('private.safety_location_points')
      .where('session_id', '=', sessionId)
      .execute();
    await tx
      .updateTable('private.safety_alerts')
      .set({
        token_enc: null,
        status: sql<string>`case when status = 'pending' then 'failed' else status end`,
      })
      .where('session_id', '=', sessionId)
      .execute();
  }

  async function addPointsIn(tx: Database, sessionId: string, points: SafetyPoint[]) {
    // The trigger refuses points outside the session's window; drop those here instead, so one
    // stale fix from the phone never loses the rest of the batch.
    const { rows } = await sql<{ n: number }>`
      with p as (
        select (x->>'recordedAt')::timestamptz as recorded_at, (x->>'lat')::float8 as lat,
               (x->>'lng')::float8 as lng, (x->>'accuracyM')::real as accuracy_m
          from jsonb_array_elements(${JSON.stringify(points)}::jsonb) x
      ), ins as (
        insert into private.safety_location_points (session_id, recorded_at, location, accuracy_m)
        select ${sessionId}, p.recorded_at,
               extensions.st_setsrid(extensions.st_makepoint(p.lng, p.lat), 4326)::extensions.geography,
               p.accuracy_m
          from p join public.safety_sessions s on s.id = ${sessionId}
         where p.recorded_at between s.started_at - interval '5 minutes' and now() + interval '1 minute'
        on conflict (session_id, recorded_at) do nothing
        returning 1
      ) select count(*)::int as n from ins`.execute(tx);
    return rows[0]?.n ?? 0;
  }

  return {
    async firstName(userId) {
      const p = await db
        .selectFrom('profiles')
        .select('display_name')
        .where('id', '=', userId)
        .executeTakeFirst();
      return p?.display_name ?? '';
    },

    async contacts(userId) {
      const rows = await db
        .selectFrom('trusted_contacts')
        .select(['id', 'name', 'email_hint', 'created_at'])
        .where('user_id', '=', userId)
        .where('email_enc', 'is not', null)
        .orderBy('created_at')
        .execute();
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        emailHint: r.email_hint!,
        createdAt: r.created_at,
      }));
    },

    async addContact(userId, { name, email }) {
      // Not the member's own mailbox, nor one already on the list (each would get the same email
      // twice). At most 3 to compare, decrypted here only.
      const mailbox = accountMailbox(email);
      const own = await sql<{
        email: string | null;
      }>`select email from auth.users where id = ${userId}`.execute(db);
      if (own.rows[0]?.email && accountMailbox(own.rows[0].email) === mailbox)
        return { status: 'own' };
      const existing = await db
        .selectFrom('trusted_contacts')
        .select('email_enc')
        .where('user_id', '=', userId)
        .where('email_enc', 'is not', null)
        .execute();
      if (existing.some((c) => accountMailbox(cipher.decrypt(c.email_enc!, userId)) === mailbox))
        return { status: 'duplicate' };
      try {
        const r = await db
          .insertInto('trusted_contacts')
          .values({
            user_id: userId,
            name,
            email_enc: cipher.encrypt(email, userId),
            email_hint: emailHint(email),
          })
          .returning(['id', 'name', 'email_hint', 'created_at'])
          .executeTakeFirstOrThrow();
        return {
          status: 'ok',
          contact: { id: r.id, name: r.name, emailHint: r.email_hint!, createdAt: r.created_at },
        };
      } catch (err) {
        if ((err as { message?: string }).message === 'trusted_contacts_limit')
          return { status: 'full' };
        throw err;
      }
    },

    async removeContact(userId, contactId) {
      const r = await db
        .deleteFrom('trusted_contacts')
        .where('id', '=', contactId)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      return Number(r.numDeletedRows) > 0;
    },

    async current(userId) {
      const id = await live(db, userId);
      return id ? sessionRow(db, id) : null;
    },

    async startVisit(userId, input, locale) {
      return db.transaction().execute(async (tx) => {
        // The member's row locked: two starts at once make one session.
        await sql`select 1 from public.profiles where id = ${userId} for no key update`.execute(tx);
        // Any live session (a visit, or an SOS) is the one: never two at once.
        const existing = await live(tx, userId);
        if (existing) {
          const session = (await sessionRow(tx, existing))!;
          return { status: 'ok', created: false, session, token: null, outgoing: [] };
        }
        if (input.meetupId) {
          const mu = await ownMeetup(tx, userId, input.meetupId);
          if (!mu) return { status: 'meetup_not_found' };
          if (!mu.now_ok) return { status: 'meetup_not_now' };
        }
        const count = await tx
          .selectFrom('trusted_contacts')
          .select(sql<number>`count(*)::int`.as('n'))
          .where('user_id', '=', userId)
          .where('email_enc', 'is not', null)
          .executeTakeFirstOrThrow();
        if (count.n === 0) return { status: 'no_contacts' };
        const made = await create(
          tx,
          userId,
          { type: 'visit', meetupId: input.meetupId ?? null, minutes: input.durationMin },
          locale,
        );
        await tx
          .insertInto('notifications')
          .values({
            user_id: userId,
            type: 'safety.session_started',
            title_key: 'notifications.safety.sessionStarted',
            params: JSON.stringify({ sessionId: made.id }),
            deep_link: 'flatrimony://safety',
          })
          .execute();
        const session = (await sessionRow(tx, made.id))!;
        return { status: 'ok', created: true, session, token: made.token, outgoing: made.outgoing };
      });
    },

    async sos(userId, input, locale) {
      return db.transaction().execute(async (tx) => {
        await sql`select 1 from public.profiles where id = ${userId} for no key update`.execute(tx);
        // A visit being shared becomes this SOS: one live session (and one banner), its meet-up
        // kept, the contacts' old link ended (they get the SOS's link now).
        const live = await tx
          .selectFrom('safety_sessions')
          .select(['id', 'meetup_id'])
          .where('user_id', '=', userId)
          .where('ended_at', 'is', null)
          .where('expires_at', '>', sql<Date>`now()`)
          .execute();
        for (const v of live) await endIn(tx, v.id);
        const carried = live.find((v) => v.meetup_id)?.meetup_id;
        if (!input.meetupId && carried) input = { ...input, meetupId: carried };
        // An SOS never fails on its extras: a meet-up that is not the member's is left out.
        const meetupId =
          input.meetupId && (await ownMeetup(tx, userId, input.meetupId)) ? input.meetupId : null;
        const made = await create(
          tx,
          userId,
          { type: 'sos', meetupId, minutes: SAFETY_LIMITS.maxSessionMinutes },
          locale,
        );
        if (input.location) {
          await addPointsIn(tx, made.id, [
            {
              recordedAt: new Date().toISOString(),
              lat: input.location.lat,
              lng: input.location.lng,
              ...(input.location.accuracyM !== undefined
                ? { accuracyM: input.location.accuracyM }
                : {}),
            },
          ]);
        }
        const session = (await sessionRow(tx, made.id))!;
        return { session, token: made.token, outgoing: made.outgoing };
      });
    },

    async addPoints(userId, sessionId, points) {
      const s = await db
        .selectFrom('safety_sessions')
        .select(['id', sql<boolean>`ended_at is null and expires_at > now()`.as('live')])
        .where('id', '=', sessionId)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (!s) return { status: 'not_found' };
      if (!s.live) return { status: 'over' };
      try {
        return { status: 'ok', accepted: await addPointsIn(db, sessionId, points) };
      } catch (err) {
        // Ended between the check and the insert.
        if ((err as { message?: string }).message === 'safety_session_over')
          return { status: 'over' };
        throw err;
      }
    },

    async end(userId, sessionId) {
      return db.transaction().execute(async (tx) => {
        const s = await tx
          .selectFrom('safety_sessions')
          .select(['id', 'ended_at'])
          .where('id', '=', sessionId)
          .where('user_id', '=', userId)
          .forUpdate()
          .executeTakeFirst();
        if (!s) return null;
        await endIn(tx, sessionId);
        return sessionRow(tx, sessionId);
      });
    },

    async markSent(alertId) {
      await db
        .updateTable('private.safety_alerts')
        .set({
          status: 'sent',
          sent_at: sql<Date>`now()`,
          attempts: sql<number>`attempts + 1`,
          last_attempt_at: sql<Date>`now()`,
        })
        .where('id', '=', alertId)
        .where('status', '=', 'pending')
        .execute();
    },

    async markAttempt(alertId) {
      await db
        .updateTable('private.safety_alerts')
        .set({ attempts: sql<number>`attempts + 1`, last_attempt_at: sql<Date>`now()` })
        .where('id', '=', alertId)
        .where('status', '=', 'pending')
        .execute();
    },

    async publicView(token) {
      const { rows } = await sql<{
        first_name: string;
        type: 'visit' | 'sos';
        started_at: Date;
        expires_at: Date;
        lat: number | null;
        lng: number | null;
        accuracy_m: number | null;
        recorded_at: Date | null;
        place_name: string | null;
        starts_at: Date | null;
      }>`
        select p.display_name as first_name, s.type, s.started_at, s.expires_at,
               extensions.st_y(pt.location::extensions.geometry) as lat,
               extensions.st_x(pt.location::extensions.geometry) as lng,
               pt.accuracy_m, pt.recorded_at, mu.place_name, mu.starts_at
          from public.safety_sessions s
          join public.profiles p on p.id = s.user_id and p.deleted_at is null
          left join public.meetups mu on mu.id = s.meetup_id
          left join lateral (
            select location, accuracy_m, recorded_at from private.safety_location_points
             where session_id = s.id order by recorded_at desc limit 1) pt on true
         where s.share_token_hash = ${tokenHash(token)}
           and s.ended_at is null and s.expires_at > now()`.execute(db);
      const r = rows[0];
      if (!r) return null;
      return {
        firstName: r.first_name,
        type: r.type,
        startedAt: r.started_at,
        expiresAt: r.expires_at,
        lastLocation:
          r.lat !== null && r.lng !== null && r.recorded_at
            ? { lat: r.lat, lng: r.lng, accuracyM: r.accuracy_m, recordedAt: r.recorded_at }
            : null,
        meetup:
          r.place_name && r.starts_at ? { placeName: r.place_name, startsAt: r.starts_at } : null,
      };
    },
  };
}

/**
 * Pehli Mulaqat in Postgres (T5.5; FR-MEET-01..03; docs/05 §8.9, §8.11).
 *
 *   * Meet-ups: one member proposes a time and a public place (or, in a room match, a visit to the
 *     flat); the other accepts or declines; either cancels before it starts. One active proposal
 *     per match: a proposal, or an accepted meet-up still ahead.
 *   * "Still interested?": once a meet-up happened (the worker marks accepted ones completed 2 hours
 *     after they start; an accepted one already past counts too), each member answers privately.
 *     Two yeses: the match is "Rishta pakka" (moving_in). A no: the match closes politely
 *     (not_interested); the other member is never told who said what.
 *
 * Each write is one transaction under the match's row lock, with the same gates as a message (open,
 * no block, both verified, not suspended); each adds a note to the chat and notifies the other
 * member (ids only).
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { MEETUP_LIMITS } from '@flatrimony/shared';
import type { Database } from '../../lib/db.js';

export interface MeetupRow {
  id: string;
  matchId: string;
  proposedBy: string;
  startsAt: Date;
  placeName: string;
  placeLocation: { lat: number; lng: number } | null;
  isFlatVisit: boolean;
  status: 'proposed' | 'accepted' | 'declined' | 'cancelled' | 'completed';
  respondedBy: string | null;
  respondedAt: Date | null;
  checkedInBy: string[];
  createdAt: Date;
}

export type GateStop =
  | { status: 'not_found' }
  | { status: 'closed' }
  | { status: 'suspended' }
  | { status: 'verification_required' }
  | { status: 'verification_other' };

export type MeetupOutcome =
  | { status: 'ok'; meetup: MeetupRow }
  | GateStop
  | { status: 'active_exists' }
  /** A flat visit outside a room match. */
  | { status: 'not_room' }
  /** Not this member's to answer (the proposer), or not open any more (answered, past). */
  | { status: 'not_open' };

export type DecisionOutcome =
  | { status: 'ok'; created: boolean; result: 'waiting' | 'moving_in' | 'closed' }
  | GateStop
  | { status: 'not_open' }
  /** Answered already, the other way. */
  | { status: 'answered' };

export interface MeetupsRepository {
  /** The match's meet-ups, newest first; null when the caller is not a member (or a block). */
  list(matchId: string, callerId: string): Promise<MeetupRow[] | null>;
  /**
   * The caller's meet-ups still ahead across their Rishtas (the Rishtas tab's "Upcoming Pehli
   * Mulaqat", docs/06 §8.9): proposals not yet started and accepted ones until the check-in window
   * closes (3 hours after the start); soonest first. Closed or blocked matches and deleted members
   * are left out.
   */
  upcoming(callerId: string): Promise<MeetupRow[]>;
  propose(
    matchId: string,
    callerId: string,
    input: {
      startsAt: Date;
      placeName: string;
      placeLocation: { lat: number; lng: number } | null;
      isFlatVisit: boolean;
    },
  ): Promise<MeetupOutcome>;
  respond(meetupId: string, callerId: string, accept: boolean): Promise<MeetupOutcome>;
  cancel(meetupId: string, callerId: string): Promise<MeetupOutcome>;
  /**
   * The caller checks in at the meeting (FR-SAFE-05): an accepted meet-up, from 30 minutes before
   * it starts until 3 hours after. Again is fine (no second note).
   */
  checkIn(meetupId: string, callerId: string): Promise<MeetupOutcome>;
  decisionState(
    matchId: string,
    callerId: string,
  ): Promise<{ open: boolean; mine: boolean | null } | null>;
  decide(matchId: string, callerId: string, stillInterested: boolean): Promise<DecisionOutcome>;
}

type MeetupRecord = {
  id: string;
  match_id: string;
  proposed_by: string;
  starts_at: Date | string;
  place_name: string;
  lat: number | null;
  lng: number | null;
  is_flat_visit: boolean;
  status: MeetupRow['status'];
  responded_by: string | null;
  responded_at: Date | string | null;
  checked_in_by: string[];
  created_at: Date | string;
};

const date = (v: Date | string) => (v instanceof Date ? v : new Date(v));
const toMeetup = (r: MeetupRecord): MeetupRow => ({
  id: r.id,
  matchId: r.match_id,
  proposedBy: r.proposed_by,
  startsAt: date(r.starts_at),
  placeName: r.place_name,
  placeLocation:
    r.lat === null || r.lng === null ? null : { lat: Number(r.lat), lng: Number(r.lng) },
  isFlatVisit: r.is_flat_visit,
  status: r.status,
  respondedBy: r.responded_by,
  respondedAt: r.responded_at === null ? null : date(r.responded_at),
  checkedInBy: r.checked_in_by ?? [],
  createdAt: date(r.created_at),
});

const MEETUP_COLUMNS = sql`
  mu.id, mu.match_id, mu.proposed_by, mu.starts_at, mu.place_name,
  extensions.st_y(mu.place_location::extensions.geometry) as lat,
  extensions.st_x(mu.place_location::extensions.geometry) as lng,
  mu.is_flat_visit, mu.status, mu.responded_by, mu.responded_at, mu.checked_in_by, mu.created_at`;

export function pgMeetupsRepository(db: Database): MeetupsRepository {
  /** The match as the caller's, locked for writes. */
  async function load(tx: Database, matchId: string, callerId: string, lock: boolean) {
    const { rows } = await sql<{
      id: string;
      kind: 'person' | 'room';
      status: string;
      other_id: string;
      blocked: boolean;
      caller_verified: boolean;
      caller_suspended: boolean;
      other_verified: boolean;
    }>`
      select m.id, m.kind, m.status,
             case when m.user_a = ${callerId} then m.user_b else m.user_a end as other_id,
             exists (select 1 from public.blocks b
                      where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
                         or (b.blocker_id = m.user_b and b.blocked_id = m.user_a)) as blocked,
             me.is_identity_verified as caller_verified,
             coalesce(me.suspended_until > now(), false) as caller_suspended,
             o.is_identity_verified and o.deleted_at is null as other_verified
        from public.matches m
        join public.profiles me on me.id = ${callerId} and me.deleted_at is null
        join public.profiles o
          on o.id = case when m.user_a = ${callerId} then m.user_b else m.user_a end
       where m.id = ${matchId} and ${callerId} in (m.user_a, m.user_b)
       ${lock ? sql`for update of m` : sql``}`.execute(tx);
    return rows[0] ?? null;
  }
  type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;

  const gate = (m: Loaded | null): GateStop | null => {
    if (!m || m.blocked) return { status: 'not_found' };
    if (m.status === 'closed') return { status: 'closed' };
    if (m.caller_suspended) return { status: 'suspended' };
    if (!m.caller_verified) return { status: 'verification_required' };
    if (!m.other_verified) return { status: 'verification_other' };
    return null;
  };

  async function note(
    tx: Database,
    matchId: string,
    senderId: string,
    meetupId: string,
    event: string,
  ) {
    await tx
      .insertInto('messages')
      .values({
        match_id: matchId,
        sender_id: senderId,
        kind: 'meetup',
        body: null,
        metadata: JSON.stringify({ meetupId, event }),
        client_id: randomUUID(),
      })
      .execute();
  }

  async function notify(tx: Database, userIds: string[], matchId: string, type: string) {
    if (userIds.length === 0) return;
    await tx
      .insertInto('notifications')
      .values(
        userIds.map((userId) => ({
          user_id: userId,
          type,
          // i18n keys are camelCase: match.rishta_pakka → notifications.match.rishtaPakka.
          title_key: `notifications.${type.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())}`,
          params: JSON.stringify({ matchId }),
          deep_link: `flatrimony://matches/${matchId}`,
        })),
      )
      .execute();
  }

  async function meetupById(tx: Database, meetupId: string) {
    const { rows } = await sql<MeetupRecord>`select ${MEETUP_COLUMNS} from public.meetups mu
      where mu.id = ${meetupId}`.execute(tx);
    return rows[0] ?? null;
  }

  /** A meet-up's answer or cancel: its match locked and checked first, then the meet-up itself. */
  async function change(
    meetupId: string,
    callerId: string,
    apply: (tx: Database, mu: MeetupRecord, m: Loaded) => Promise<MeetupOutcome>,
  ): Promise<MeetupOutcome> {
    return db.transaction().execute(async (tx) => {
      const before = await meetupById(tx, meetupId);
      if (!before) return { status: 'not_found' as const };
      const m = await load(tx, before.match_id, callerId, true);
      const stop = gate(m);
      if (stop) return stop;
      // Read again under the match's lock: another answer may have landed meanwhile.
      const mu = (await meetupById(tx, meetupId))!;
      return apply(tx, mu, m!);
    });
  }

  return {
    async list(matchId, callerId) {
      const m = await load(db, matchId, callerId, false);
      if (!m || m.blocked) return null;
      const { rows } = await sql<MeetupRecord>`select ${MEETUP_COLUMNS} from public.meetups mu
        where mu.match_id = ${matchId} order by mu.starts_at desc, mu.id desc limit 50`.execute(db);
      return rows.map(toMeetup);
    },

    async upcoming(callerId) {
      const { rows } = await sql<MeetupRecord>`select ${MEETUP_COLUMNS} from public.meetups mu
        join public.matches m on m.id = mu.match_id
        join public.profiles o
          on o.id = case when m.user_a = ${callerId} then m.user_b else m.user_a end
         and o.deleted_at is null
       where ${callerId} in (m.user_a, m.user_b)
         and m.status <> 'closed'
         and not exists (select 1 from public.blocks b
                          where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
                             or (b.blocker_id = m.user_b and b.blocked_id = m.user_a))
         and ((mu.status = 'proposed' and mu.starts_at > now())
           or (mu.status = 'accepted'
               and mu.starts_at > now() - make_interval(mins => ${MEETUP_LIMITS.checkInAfterMinutes}::int)))
       order by mu.starts_at, mu.id
       limit 20`.execute(db);
      return rows.map(toMeetup);
    },

    async propose(matchId, callerId, input) {
      return db.transaction().execute(async (tx) => {
        const m = await load(tx, matchId, callerId, true);
        const stop = gate(m);
        if (stop) return stop;
        if (input.isFlatVisit && m!.kind !== 'room') return { status: 'not_room' as const };
        const active = await sql<{ n: string }>`select count(*) as n from public.meetups
          where match_id = ${matchId}
            and status in ('proposed', 'accepted') and starts_at > now()`.execute(tx);
        if (Number(active.rows[0]?.n ?? 0) > 0) return { status: 'active_exists' as const };
        const point = input.placeLocation
          ? sql`extensions.st_point(${input.placeLocation.lng}, ${input.placeLocation.lat})::extensions.geography`
          : sql`null`;
        const { rows } = await sql<{ id: string }>`
          insert into public.meetups (match_id, proposed_by, starts_at, place_name, place_location, is_flat_visit)
          values (${matchId}, ${callerId}, ${input.startsAt}, ${input.placeName}, ${point}, ${input.isFlatVisit})
          returning id`.execute(tx);
        const id = rows[0]!.id;
        await note(tx, matchId, callerId, id, 'proposed');
        await notify(tx, [m!.other_id], matchId, 'meetup.proposed');
        return { status: 'ok' as const, meetup: toMeetup((await meetupById(tx, id))!) };
      });
    },

    async respond(meetupId, callerId, accept) {
      return change(meetupId, callerId, async (tx, mu, m) => {
        if (
          mu.proposed_by === callerId ||
          mu.status !== 'proposed' ||
          date(mu.starts_at) <= new Date()
        )
          return { status: 'not_open' as const };
        // Guarded in the statement itself, on the database's clock: the worker may have cancelled
        // an unanswered proposal at its start time meanwhile (it does not take the match lock).
        const answered = await tx
          .updateTable('meetups')
          .set({
            status: accept ? 'accepted' : 'declined',
            responded_at: sql`now()`,
            responded_by: callerId,
          })
          .where('id', '=', meetupId)
          .where('status', '=', 'proposed')
          .where('starts_at', '>', sql<Date>`now()`)
          .executeTakeFirst();
        if (Number(answered.numUpdatedRows) === 0) return { status: 'not_open' as const };
        await note(tx, mu.match_id, callerId, meetupId, accept ? 'accepted' : 'declined');
        await notify(tx, [m.other_id], mu.match_id, accept ? 'meetup.accepted' : 'meetup.declined');
        return { status: 'ok' as const, meetup: toMeetup((await meetupById(tx, meetupId))!) };
      });
    },

    async cancel(meetupId, callerId) {
      return change(meetupId, callerId, async (tx, mu, m) => {
        if (!['proposed', 'accepted'].includes(mu.status) || date(mu.starts_at) <= new Date())
          return { status: 'not_open' as const };
        const cancelled = await tx
          .updateTable('meetups')
          .set({ status: 'cancelled' })
          .where('id', '=', meetupId)
          .where('status', 'in', ['proposed', 'accepted'])
          .where('starts_at', '>', sql<Date>`now()`)
          .executeTakeFirst();
        if (Number(cancelled.numUpdatedRows) === 0) return { status: 'not_open' as const };
        await note(tx, mu.match_id, callerId, meetupId, 'cancelled');
        await notify(tx, [m.other_id], mu.match_id, 'meetup.cancelled');
        return { status: 'ok' as const, meetup: toMeetup((await meetupById(tx, meetupId))!) };
      });
    },

    async checkIn(meetupId, callerId) {
      return change(meetupId, callerId, async (tx, mu, m) => {
        if (!['accepted', 'completed'].includes(mu.status)) return { status: 'not_open' as const };
        if ((mu.checked_in_by ?? []).includes(callerId))
          return { status: 'ok' as const, meetup: toMeetup(mu) };
        // The window, on the database's clock, guarded in the statement itself.
        const done = await sql<{ id: string }>`
          update public.meetups set checked_in_by = array_append(checked_in_by, ${callerId}::uuid)
           where id = ${meetupId} and not (${callerId}::uuid = any(checked_in_by))
             and now() between starts_at - make_interval(mins => ${MEETUP_LIMITS.checkInBeforeMinutes}::int)
                           and starts_at + make_interval(mins => ${MEETUP_LIMITS.checkInAfterMinutes}::int)
          returning id`.execute(tx);
        if (!done.rows.length) return { status: 'not_open' as const };
        await note(tx, mu.match_id, callerId, meetupId, 'checked_in');
        await notify(tx, [m.other_id], mu.match_id, 'meetup.checked_in');
        return { status: 'ok' as const, meetup: toMeetup((await meetupById(tx, meetupId))!) };
      });
    },

    async decisionState(matchId, callerId) {
      const m = await load(db, matchId, callerId, false);
      if (!m || m.blocked) return null;
      const { rows } = await sql<{ happened: boolean; mine: boolean | null }>`
        select exists (select 1 from public.meetups mu where mu.match_id = ${matchId}
                        and (mu.status = 'completed' or (mu.status = 'accepted' and mu.starts_at < now()))) as happened,
               (select d.still_interested from public.match_decisions d
                 where d.match_id = ${matchId} and d.user_id = ${callerId}) as mine`.execute(db);
      const r = rows[0]!;
      const open = r.happened && ['matched', 'chatting', 'met'].includes(m.status);
      return { open, mine: r.mine };
    },

    async decide(matchId, callerId, stillInterested) {
      return db.transaction().execute(async (tx) => {
        const m = await load(tx, matchId, callerId, true);
        if (!m || m.blocked) return { status: 'not_found' as const };
        // The same answer again is answered the same way, whatever happened since (the match moved
        // in, or closed); another answer is refused.
        const already = await tx
          .selectFrom('match_decisions')
          .select('still_interested')
          .where('match_id', '=', matchId)
          .where('user_id', '=', callerId)
          .executeTakeFirst();
        if (already) {
          if (already.still_interested !== stillInterested) return { status: 'answered' as const };
          return {
            status: 'ok' as const,
            created: false,
            result:
              m.status === 'moving_in'
                ? ('moving_in' as const)
                : m.status === 'closed'
                  ? ('closed' as const)
                  : ('waiting' as const),
          };
        }
        const stop = gate(m);
        if (stop) return stop;
        const { rows } = await sql<{ happened: boolean }>`
          select exists (select 1 from public.meetups mu where mu.match_id = ${matchId}
                          and (mu.status = 'completed' or (mu.status = 'accepted' and mu.starts_at < now()))) as happened`.execute(
          tx,
        );
        if (!rows[0]!.happened || !['matched', 'chatting', 'met'].includes(m!.status))
          return { status: 'not_open' as const };
        const existing = await tx
          .selectFrom('match_decisions')
          .select('still_interested')
          .where('match_id', '=', matchId)
          .where('user_id', '=', callerId)
          .executeTakeFirst();
        if (existing) {
          if (existing.still_interested !== stillInterested) return { status: 'answered' as const };
          return { status: 'ok' as const, created: false, result: 'waiting' as const };
        }
        await tx
          .insertInto('match_decisions')
          .values({ match_id: matchId, user_id: callerId, still_interested: stillInterested })
          .execute();
        if (!stillInterested) {
          // FR-MEET-03: a no closes the match politely; nobody is told who said no.
          await tx
            .updateTable('matches')
            .set({
              status: 'closed',
              closed_at: sql`now()`,
              closed_reason: 'not_interested',
              // Never who said no (the other member can read the match row).
              closed_by: null,
            })
            .where('id', '=', matchId)
            .execute();
          await notify(tx, [m!.other_id], matchId, 'match.ended');
          return { status: 'ok' as const, created: true, result: 'closed' as const };
        }
        const other = await tx
          .selectFrom('match_decisions')
          .select('still_interested')
          .where('match_id', '=', matchId)
          .where('user_id', '=', m!.other_id)
          .executeTakeFirst();
        if (other?.still_interested) {
          await tx
            .updateTable('matches')
            .set({ status: 'moving_in' })
            .where('id', '=', matchId)
            .execute();
          await tx
            .insertInto('messages')
            .values({
              match_id: matchId,
              sender_id: null,
              kind: 'system',
              body: null,
              metadata: JSON.stringify({ event: 'rishta_pakka' }),
              client_id: randomUUID(),
            })
            .execute();
          await notify(tx, [callerId, m!.other_id], matchId, 'match.rishta_pakka');
          return { status: 'ok' as const, created: true, result: 'moving_in' as const };
        }
        return { status: 'ok' as const, created: true, result: 'waiting' as const };
      });
    },
  };
}

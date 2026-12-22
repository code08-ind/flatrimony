/**
 * Usage events for PostHog (PRD §11), every tick while POSTHOG_KEY is set. They are read from the
 * database after the fact, so the apps and the website carry no tracker, and only for members who
 * allowed analytics (Profile → Your data and account): both when it happened and now, so a
 * withdrawal also stops what was still waiting.
 *
 * An event is its name, the member's id (a random UUID), the time and the few properties below:
 * never a name, number, place, text, or the other member. No person profile is made at PostHog.
 *
 * `private.analytics_cursor` remembers how far was sent; nothing from before the first run goes.
 * The cursor moves only after PostHog has taken a window's events, and an event's uuid is always
 * the same, so a window sent twice counts once.
 */
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../db.js';
import type { Task } from '../runner.js';

export interface UsageEvent {
  uuid: string;
  event: string;
  userId: string;
  at: Date;
  properties: Record<string, unknown>;
}
export type SendResult = { stored: number; dropped: number };
export type EventSender = (events: UsageEvent[]) => Promise<SendResult>;

const TIMEOUT_MS = 10_000;
/** Rows are stamped when their transaction starts: wait for one still open to finish. */
const LAG = '1 minute';
/** Read at most this much time at once, and this many windows a run (a long outage catches up). */
const WINDOW = '6 hours';
const MAX_WINDOWS = 120;
const SEND_BATCH = 500;

/** PostHog's capture API v1 (https://posthog.com/docs/api/capture-v1). */
export function posthogSender(config: {
  key: string;
  host: string;
  fetch?: typeof fetch;
  now?: () => Date;
}): EventSender {
  const call = config.fetch ?? fetch;
  const now = config.now ?? (() => new Date());
  return async (events) => {
    const at = now().toISOString();
    const res = await call(new URL('/i/v1/analytics/events', config.host), {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${config.key}`,
        'content-type': 'application/json',
        'user-agent': 'flatrimony-worker/1',
        'posthog-sdk-info': 'flatrimony-worker/1',
        'posthog-request-id': randomUUID(),
        'posthog-attempt': '1',
        'posthog-request-timestamp': at,
      },
      body: JSON.stringify({
        created_at: at,
        batch: events.map((e) => ({
          event: e.event,
          uuid: e.uuid,
          distinct_id: e.userId,
          timestamp: e.at.toISOString(),
          options: { process_person_profile: false },
          // The request comes from our server: its address says nothing about the member.
          properties: { ...e.properties, $geoip_disable: true },
        })),
      }),
    });
    // Status only: an answer could repeat what was sent.
    if (!res.ok) throw new Error(`PostHog answered ${res.status}`);
    const body = (await res.json()) as { results?: Record<string, { result?: string }> };
    const results = Object.values(body.results ?? {}).map((r) => r.result);
    if (results.includes('retry')) throw new Error('PostHog could not store every event');
    const dropped = results.filter((r) => r === 'drop').length;
    return { stored: events.length - dropped, dropped };
  };
}

/** Always the same uuid for the same thing that happened. */
export function eventUuid(event: string, source: string, userId: string): string {
  const h = createHash('sha256').update(`${event}\n${source}\n${userId}`).digest('hex');
  const variant = '89ab'[parseInt(h[16]!, 16) % 4];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** What happened in (from, to] to members who allow analytics. */
export async function usageEvents(db: Database, from: Date, to: Date): Promise<UsageEvent[]> {
  const within = (column: string) =>
    sql`${sql.ref(column)} > ${from} and ${sql.ref(column)} <= ${to}`;
  const scoreBucket = sql`(array['0-19','20-39','40-59','60-79','80-100'])[least(floor(m.score / 20), 4)::int + 1]`;
  const { rows } = await sql<{
    event: string;
    source: string;
    user_id: string;
    at: Date;
    properties: Record<string, unknown>;
  }>`
    with happened (event, source, user_id, at, properties) as (
      select 'verification_started', v.id::text, v.user_id, v.started_at, jsonb_build_object('type', v.type)
        from public.verifications v where ${within('v.started_at')}
      union all
      select case v.status when 'verified' then 'verification_completed' else 'verification_failed' end,
             v.id::text, v.user_id, v.completed_at,
             jsonb_strip_nulls(jsonb_build_object('type', v.type, 'failure_reason_code', v.failure_code))
        from public.verifications v
       where v.status in ('verified', 'failed') and ${within('v.completed_at')}
      union all
      select 'swipe', s.id::text, s.swiper_id, s.created_at,
             jsonb_build_object('action', s.action, 'has_listing', s.listing_id is not null)
        from public.swipes s where ${within('s.created_at')}
      union all
      select 'match_created', m.id::text, u.id, m.created_at,
             jsonb_strip_nulls(jsonb_build_object('kind', m.kind, 'score_bucket', ${scoreBucket}))
        from public.matches m, unnest(array[m.user_a, m.user_b]) u (id) where ${within('m.created_at')}
      union all
      select 'message_sent', msg.id::text, msg.sender_id, msg.created_at,
             jsonb_build_object('is_first_message', not exists (
               select 1 from public.messages p
                where p.match_id = msg.match_id and p.kind in ('text', 'image')
                  and (p.created_at, p.id) < (msg.created_at, msg.id)))
        from public.messages msg where msg.kind in ('text', 'image') and ${within('msg.created_at')}
      union all
      select 'contact_shared', c.match_id::text, c.user_id, c.shared_at, '{}'::jsonb
        from public.contact_shares c where ${within('c.shared_at')}
      union all
      select 'meetup_proposed', mu.id::text, mu.proposed_by, mu.created_at, '{}'::jsonb
        from public.meetups mu where ${within('mu.created_at')}
      union all
      select 'meetup_accepted', mu.id::text, mu.responded_by, mu.responded_at, '{}'::jsonb
        from public.meetups mu where mu.status in ('accepted', 'completed') and ${within('mu.responded_at')}
      union all
      select 'meetup_completed', mu.id::text, u.id, mu.completed_at, '{}'::jsonb
        from public.meetups mu join public.matches m on m.id = mu.match_id,
             unnest(array[m.user_a, m.user_b]) u (id)
       where mu.status = 'completed' and ${within('mu.completed_at')}
      union all
      select 'decision_submitted', d.match_id::text, d.user_id, d.decided_at,
             jsonb_build_object('still_interested', d.still_interested)
        from public.match_decisions d where ${within('d.decided_at')}
      union all
      select 'moving_in_confirmed', st.id::text, sm.user_id, st.activated_at,
             jsonb_strip_nulls(jsonb_build_object('days_since_match',
               floor(extract(epoch from st.activated_at - m.created_at) / 86400)::int))
        from public.stays st join public.stay_members sm on sm.stay_id = st.id
        left join public.matches m on m.id = st.origin_match_id
       where ${within('st.activated_at')} and sm.confirmed_at <= st.activated_at
      union all
      select 'listing_created', l.id::text, l.owner_id, l.created_at, '{}'::jsonb
        from public.listings l where ${within('l.created_at')}
      union all
      select 'listing_activated', l.id::text, l.owner_id, l.published_at,
             jsonb_build_object('has_video', exists (
               select 1 from public.listing_media lm
                where lm.listing_id = l.id and lm.kind = 'walkthrough_video'))
        from public.listings l where ${within('l.published_at')}
      union all
      select 'report_submitted', r.id::text, r.reporter_id, r.created_at,
             jsonb_build_object('target_type', r.target_type, 'reason', r.reason)
        from public.reports r where ${within('r.created_at')}
      union all
      select case ss.type when 'sos' then 'sos_triggered' else 'safety_session_started' end,
             ss.id::text, ss.user_id, ss.started_at, '{}'::jsonb
        from public.safety_sessions ss where ${within('ss.started_at')}
      union all
      select 'purchase_completed', p.id::text, p.user_id, p.paid_at,
             jsonb_build_object('product', p.product, 'amount_bucket',
               case when p.amount_paise < 20000 then 'under_200'
                    when p.amount_paise < 50000 then '200_499' else '500_up' end)
        from public.purchases p where ${within('p.paid_at')}
    )
    select h.event, h.source, h.user_id, h.at, h.properties
      from happened h
     where exists (select 1 from public.consents c
                    where c.user_id = h.user_id and c.purpose = 'analytics'
                      and c.granted_at <= h.at and c.withdrawn_at is null)
     order by h.at, h.event`.execute(db);
  return rows.map((r) => ({
    uuid: eventUuid(r.event, r.source, r.user_id),
    event: r.event,
    userId: r.user_id,
    at: r.at,
    properties: r.properties,
  }));
}

export function usageAnalytics(send: EventSender): Task {
  return {
    name: 'analytics.send',
    async run({ db, log, signal }) {
      await sql`insert into private.analytics_cursor default values on conflict (id) do nothing`.execute(
        db,
      );
      let events = 0;
      let dropped = 0;
      for (let i = 0; i < MAX_WINDOWS && !signal.aborted; i++) {
        // The row lock keeps two runs from sending the same window side by side.
        const more = await db.transaction().execute(async (tx) => {
          const { rows } = await sql<{ from: Date; to: Date; last: boolean }>`
            select sent_until as "from",
                   least(sent_until + ${WINDOW}::interval, now() - ${LAG}::interval) as "to",
                   sent_until + ${WINDOW}::interval >= now() - ${LAG}::interval as last
              from private.analytics_cursor
             where sent_until < now() - ${LAG}::interval
             for update skip locked`.execute(tx);
          const w = rows[0];
          if (!w) return false;
          const found = await usageEvents(tx, w.from, w.to);
          for (let at = 0; at < found.length; at += SEND_BATCH) {
            const sent = await send(found.slice(at, at + SEND_BATCH));
            events += sent.stored;
            dropped += sent.dropped;
          }
          await sql`update private.analytics_cursor set sent_until = ${w.to}`.execute(tx);
          return !w.last;
        });
        if (!more) break;
      }
      if (dropped > 0) log.warn('PostHog refused usage events', { count: dropped });
      return { events, dropped };
    },
  };
}

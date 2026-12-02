/**
 * Push on every tick (T5.7; FR-NOTIF-01, 03, 04; docs/05 §10, docs/04 §15.21): each new in-app
 * notification is pushed once to the member's devices, in their language, unless they muted its
 * category; during their quiet hours (default 11 PM–8 AM, India time) it waits, except safety. A
 * notification read before it went, or older than a day, is not pushed. Push text never holds
 * message content (FR-NOTIF-04): titles only, and a chat's push names the sender at most.
 *
 * Claim, then send: candidates are decided and claimed in one short transaction (SKIP LOCKED),
 * sent in one batched call outside it (stopping on SIGTERM), and the outcomes recorded in bulk; a
 * failed send is tried again on the next tick, at most 3 times. Logs carry counts only.
 */
import { sql } from 'kysely';
import { t, type Locale, type MessageKey } from '@flatrimony/i18n';
import { categoryOf, DEFAULT_NOTIFICATION_SETTINGS } from '@flatrimony/shared';
import type { PushMessage, PushOutcome, PushSender } from '../push.js';
import type { Task } from '../runner.js';

export const BATCH = 200;
export const MAX_PUSH_ATTEMPTS = 3;
/**
 * Older than this, a notification is only in the centre. A day, so that one held through the
 * longest quiet hours (under 24 hours: start and end differ) still goes when they end.
 */
export const PUSH_WITHIN_HOURS = 24;
/** One send of the whole batch may take this long (Expo, 100 a request). */
export const SEND_TIMEOUT_MS = 60_000;
/** A claim older than this belongs to a run that died: well past the longest send. */
export const STALE_CLAIM_MINUTES = 15;

const IST_MS = 5.5 * 3_600_000;
/** "HH:MM" in India now. */
export const istClock = (now: number) => new Date(now + IST_MS).toISOString().slice(11, 16);

type Row = {
  id: string;
  user_id: string;
  type: string;
  title_key: string;
  params: Record<string, unknown>;
  deep_link: string | null;
  locale: Locale;
  muted: string[] | null;
  sender_name: string | null;
  /** Tries so far, this one included (set when claimed). */
  attempts?: number;
};

/** What a push says: its title in the member's language (a chat's names the sender). */
export function pushTitle(
  r: Pick<Row, 'type' | 'title_key' | 'params' | 'locale' | 'sender_name'>,
) {
  if (r.type === 'message.received' && r.sender_name)
    return t(r.locale, 'notifications.message.from', { name: r.sender_name });
  try {
    return t(r.locale, r.title_key as MessageKey, r.params as Record<string, string | number>);
  } catch {
    return t(r.locale, 'app.name');
  }
}

export function notificationPush(deps: {
  sender: PushSender;
  now?: () => number;
  batch?: number;
}): Task {
  const now = deps.now ?? Date.now;
  const batch = deps.batch ?? BATCH;
  return {
    name: 'notifications.push',
    async run({ db, signal }) {
      // Too old, read already, or out of tries (a run killed again and again): never pushed.
      const expired = await sql`
        update public.notifications set push_state = 'expired', pushed_at = now()
         where push_state is null and created_at < now() - make_interval(hours => ${PUSH_WITHIN_HOURS})`.execute(
        db,
      );
      const read = await sql`
        update public.notifications set push_state = 'read', pushed_at = now()
         where push_state is null and read_at is not null`.execute(db);
      await sql`
        update public.notifications set push_state = 'failed', pushed_at = now()
         where push_state is null and push_attempts >= ${MAX_PUSH_ATTEMPTS}
           and (push_claimed_at is null or push_claimed_at < now() - make_interval(mins => ${STALE_CLAIM_MINUTES}))`.execute(
        db,
      );

      const clock = istClock(now());
      // Held for quiet hours (never safety): counted, and left out of the scan so they never crowd
      // out the rest.
      const quiet = sql<boolean>`(
        split_part(n.type, '.', 1) <> 'safety'
        and coalesce(s.quiet_hours, true)
        and (case when coalesce(s.quiet_start, '23:00') < coalesce(s.quiet_end, '08:00')
                  then ${clock}::time >= coalesce(s.quiet_start, '23:00')
                       and ${clock}::time < coalesce(s.quiet_end, '08:00')
                  else ${clock}::time >= coalesce(s.quiet_start, '23:00')
                       or ${clock}::time < coalesce(s.quiet_end, '08:00') end))`;
      const heldRows = await sql<{ n: number }>`
        select count(*)::int as n from public.notifications n
          left join public.notification_settings s on s.user_id = n.user_id
         where n.push_state is null and ${quiet}`.execute(db);
      const held = heldRows.rows[0]?.n ?? 0;

      const muted: string[] = [];
      const noDevice: string[] = [];
      const claimed: (Row & { tokens: string[] })[] = [];

      await db.transaction().execute(async (tx) => {
        const { rows } = await sql<Row>`
          select n.id, n.user_id, n.type, n.title_key, n.params, n.deep_link, p.locale,
                 s.muted_categories as muted,
                 -- A chat's push names the sender: only an open match's, never a deleted account.
                 (select o.display_name from public.matches m
                    join public.profiles o on o.id = case when m.user_a = n.user_id then m.user_b else m.user_a end
                         and o.deleted_at is null
                   where n.type = 'message.received'
                     and m.id = (n.params ->> 'matchId')::uuid
                     and m.status <> 'closed') as sender_name
            from public.notifications n
            join public.profiles p on p.id = n.user_id and p.deleted_at is null
            left join public.notification_settings s on s.user_id = n.user_id
           where n.push_state is null
             and n.read_at is null
             and n.push_attempts < ${MAX_PUSH_ATTEMPTS}
             and (n.push_claimed_at is null
                  or n.push_claimed_at < now() - make_interval(mins => ${STALE_CLAIM_MINUTES}))
             and not ${quiet}
           order by split_part(n.type, '.', 1) = 'safety' desc, n.created_at
           limit ${batch}
           for update of n skip locked`.execute(tx);
        if (rows.length === 0) return;

        const { rows: devices } = await sql<{ user_id: string; push_token: string }>`
          select user_id, push_token from public.devices
           where push_token is not null and user_id = any(${[...new Set(rows.map((r) => r.user_id))]}::uuid[])`.execute(
          tx,
        );
        const tokensOf = new Map<string, string[]>();
        for (const d of devices)
          tokensOf.set(d.user_id, [...(tokensOf.get(d.user_id) ?? []), d.push_token]);

        for (const r of rows) {
          const category = categoryOf(r.type);
          const mutedHere = r.muted ?? DEFAULT_NOTIFICATION_SETTINGS.mutedCategories;
          if (category !== 'safety' && mutedHere.includes(category)) muted.push(r.id);
          else if (!tokensOf.get(r.user_id)?.length) noDevice.push(r.id);
          else claimed.push({ ...r, tokens: tokensOf.get(r.user_id)! });
        }
        for (const [ids, state] of [
          [muted, 'muted'],
          [noDevice, 'no_device'],
        ] as const)
          if (ids.length)
            await sql`update public.notifications set push_state = ${state}, pushed_at = now()
                       where id = any(${ids}::uuid[])`.execute(tx);
        if (claimed.length) {
          const { rows: tries } = await sql<{ id: string; push_attempts: number }>`
            update public.notifications
               set push_claimed_at = now(), push_attempts = push_attempts + 1
             where id = any(${claimed.map((c) => c.id)}::uuid[])
            returning id, push_attempts`.execute(tx);
          const byId = new Map(tries.map((r) => [r.id, r.push_attempts]));
          for (const c of claimed) c.attempts = byId.get(c.id) ?? MAX_PUSH_ATTEMPTS;
        }
      });
      if (claimed.length === 0 || signal.aborted)
        return {
          sent: 0,
          failed: 0,
          retry: 0,
          held,
          muted: muted.length,
          noDevice: noDevice.length,
          expired: Number(expired.numAffectedRows ?? 0),
          read: Number(read.numAffectedRows ?? 0),
          deadTokens: 0,
        };

      // One call for every message (the sender batches by 100), outside the transaction, then the
      // outcomes recorded in bulk.
      const messages: (PushMessage & { notificationId: string })[] = claimed.flatMap((n) => {
        const category = categoryOf(n.type);
        return n.tokens.map((to) => ({
          notificationId: n.id,
          to,
          title: pushTitle(n),
          data: {
            type: n.type,
            notificationId: n.id,
            ...(n.deep_link ? { deepLink: n.deep_link } : {}),
          },
          channelId: category === 'safety' ? 'safety' : category,
          priority:
            category === 'safety' || category === 'messages'
              ? ('high' as const)
              : ('normal' as const),
        }));
      });
      const timeout = AbortSignal.timeout(SEND_TIMEOUT_MS);
      const outcomes: PushOutcome[] = await deps.sender
        .send(
          messages.map(({ notificationId: _n, ...m }) => m),
          AbortSignal.any([signal, timeout]),
        )
        .catch(() => messages.map((): PushOutcome => 'error'));

      const delivered = new Set<string>();
      const dead = new Set<string>();
      outcomes.forEach((o, i) => {
        if (o === 'ok') delivered.add(messages[i]!.notificationId);
        if (o === 'unregistered') dead.add(messages[i]!.to);
      });
      const sentIds = claimed.filter((c) => delivered.has(c.id)).map((c) => c.id);
      const failedIds = claimed
        .filter(
          (c) => !delivered.has(c.id) && (c.attempts ?? MAX_PUSH_ATTEMPTS) >= MAX_PUSH_ATTEMPTS,
        )
        .map((c) => c.id);
      const retryIds = claimed
        .filter(
          (c) => !delivered.has(c.id) && (c.attempts ?? MAX_PUSH_ATTEMPTS) < MAX_PUSH_ATTEMPTS,
        )
        .map((c) => c.id);
      if (sentIds.length)
        await sql`update public.notifications set push_state = 'sent', pushed_at = now()
                   where id = any(${sentIds}::uuid[]) and push_state is null`.execute(db);
      if (failedIds.length)
        await sql`update public.notifications set push_state = 'failed', pushed_at = now()
                   where id = any(${failedIds}::uuid[]) and push_state is null`.execute(db);
      // Free for the next tick.
      if (retryIds.length)
        await sql`update public.notifications set push_claimed_at = null
                   where id = any(${retryIds}::uuid[])`.execute(db);
      // Tokens Expo says no longer exist are forgotten.
      if (dead.size)
        await sql`update public.devices set push_token = null where push_token = any(${[...dead]}::text[])`.execute(
          db,
        );

      return {
        sent: sentIds.length,
        failed: failedIds.length,
        retry: retryIds.length,
        held,
        muted: muted.length,
        noDevice: noDevice.length,
        expired: Number(expired.numAffectedRows ?? 0),
        read: Number(read.numAffectedRows ?? 0),
        deadTokens: dead.size,
      };
    },
  };
}

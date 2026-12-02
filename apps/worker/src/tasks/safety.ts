/**
 * Safety on every tick (T5.6; FR-SAFE-02, 03; docs/04 §11, §12):
 *
 * - **Expiry and purge** (`safety.purge`): a session past its end time is ended (at that time), and
 *   every ended session's location points are deleted, its link's token wiped from its alerts and
 *   any text still pending given up. Points never outlive their session by more than a tick.
 * - **Retries** (`safety.alerts`): a text to a trusted contact that failed when the API sent it is
 *   tried again while the session is live, backing off (1, 2, 4, 8 minutes, ticks permitting), and
 *   given up after 5 tries; the app names a contact it could not reach.
 *
 * Batched and safe to run twice at once (SKIP LOCKED; each outcome recorded in its own statement).
 * Logs carry counts and ids only, never a number, a token, a text or a location.
 */
import { sql } from 'kysely';
import type { FieldCipher } from '@flatrimony/field-crypto';
import { t } from '@flatrimony/i18n';
import type { Task } from '../runner.js';

export const BATCH = 500;
/** Texts tried at most this many times (the API's own try included). */
export const MAX_ATTEMPTS = 5;

export function safetyPurge(batch = BATCH): Task {
  return {
    name: 'safety.purge',
    async run({ db }) {
      const ended = await sql<{ n: number }>`
        with due as (
          select id from public.safety_sessions
           where ended_at is null and expires_at <= now()
           order by expires_at limit ${batch}
           for update skip locked
        )
        update public.safety_sessions s set ended_at = s.expires_at
          from due where s.id = due.id
        returning 1`.execute(db);
      const points = await sql`
        delete from private.safety_location_points p
         using public.safety_sessions s
         where s.id = p.session_id and s.ended_at is not null`.execute(db);
      const alerts = await sql`
        update private.safety_alerts a
           set token_enc = null,
               status = case when a.status = 'pending' then 'failed' else a.status end
          from public.safety_sessions s
         where s.id = a.session_id and s.ended_at is not null
           and (a.token_enc is not null or a.status = 'pending')`.execute(db);
      return {
        ended: ended.rows.length,
        points: Number(points.numAffectedRows ?? 0),
        alerts: Number(alerts.numAffectedRows ?? 0),
      };
    },
  };
}

export interface SafetyTexter {
  readonly name: string;
  send(message: { phone: string; text: string }, signal?: AbortSignal): Promise<void>;
}

/** The only texter until the SMS vendor's DLT registration (T0.6): records that it "sent". */
export function mockSafetyTexter(): SafetyTexter & { readonly sent: number } {
  let sent = 0;
  return {
    name: 'mock',
    async send(_message, signal) {
      signal?.throwIfAborted();
      sent += 1;
    },
    get sent() {
      return sent;
    },
  };
}

export function safetyAlertRetries(deps: {
  cipher: FieldCipher;
  texter: SafetyTexter;
  webAppUrl: string;
  batch?: number;
  sendTimeoutMs?: number;
}): Task {
  const batch = deps.batch ?? 50;
  return {
    name: 'safety.alerts',
    async run({ db, log }) {
      let sent = 0;
      let failed = 0;
      let retried = 0;
      // Claim first, in one short statement: each due text gets its try counted and stamped, so
      // no other run (nor the API's own first try, a minute's grace) sends it at the same time.
      // The sends then happen outside any transaction, each outcome recorded on its own.
      const { rows } = await sql<{
        id: string;
        session_id: string;
        user_id: string;
        type: 'visit' | 'sos';
        locale: 'en' | 'hi';
        token_enc: Buffer | null;
        phone_enc: Buffer | null;
        first_name: string;
        attempts: number;
      }>`
        with due as (
          select a.id
            from private.safety_alerts a
            join public.safety_sessions s on s.id = a.session_id
                 and s.ended_at is null and s.expires_at > now()
           where a.status = 'pending'
             and coalesce(a.last_attempt_at, a.created_at)
                 <= now() - make_interval(mins => power(2, greatest(a.attempts - 1, 0))::int)
           order by a.created_at
           limit ${batch}
           for update of a skip locked
        ), claimed as (
          update private.safety_alerts a
             set attempts = a.attempts + 1, last_attempt_at = now()
            from due where a.id = due.id
          returning a.id, a.session_id, a.contact_id, a.locale, a.token_enc, a.attempts
        )
        select c.id, c.session_id, s.user_id, s.type, c.locale, c.token_enc, t.phone_enc,
               p.display_name as first_name, c.attempts
          from claimed c
          join public.safety_sessions s on s.id = c.session_id
          join public.profiles p on p.id = s.user_id
          left join public.trusted_contacts t on t.id = c.contact_id`.execute(db);

      const record = (id: string, outcome: 'sent' | 'failed') =>
        outcome === 'sent'
          ? sql`update private.safety_alerts set status = 'sent', sent_at = now()
                 where id = ${id} and status = 'pending'`.execute(db)
          : sql`update private.safety_alerts set status = 'failed'
                 where id = ${id} and status = 'pending'`.execute(db);

      for (const r of rows) {
        // A contact removed since, or a token already wiped: nothing left to send.
        if (!r.phone_enc || !r.token_enc) {
          await record(r.id, 'failed');
          failed += 1;
          continue;
        }
        try {
          const phone = deps.cipher.decrypt(r.phone_enc, r.user_id);
          const token = deps.cipher.decrypt(r.token_enc, r.session_id);
          const text = t(r.locale, r.type === 'sos' ? 'sms.safety.sos' : 'sms.safety.visit', {
            name: r.first_name,
            url: `${deps.webAppUrl}/${r.locale}/s#${token}`,
          });
          await deps.texter.send({ phone, text }, AbortSignal.timeout(deps.sendTimeoutMs ?? 5_000));
          await record(r.id, 'sent');
          sent += 1;
        } catch (err) {
          const giveUp = r.attempts >= MAX_ATTEMPTS;
          if (giveUp) await record(r.id, 'failed');
          log.warn('safety text not sent', { alertId: r.id, err: (err as Error).name, giveUp });
          if (giveUp) failed += 1;
          else retried += 1;
        }
      }
      return { sent, failed, retried };
    },
  };
}

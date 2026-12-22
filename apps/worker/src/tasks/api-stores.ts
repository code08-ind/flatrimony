/**
 * Purge of the API's shared stores (migrations 0050 and 0064, docs/04 §12), every tick: rate-limit counters
 * a day after their window ended, idempotent responses after 24 hours (a retry that late is a new
 * request), and WhatsApp-or-SMS choices once expired (3 minutes). Batched so one tick never holds a long delete.
 */
import { sql } from 'kysely';
import type { Task } from '../runner.js';

export const API_STORE_PURGE_BATCH = 10_000;

export function apiStorePurge(batch = API_STORE_PURGE_BATCH): Task {
  return {
    name: 'api.purge-stores',
    async run({ db }) {
      const counters = await sql<{ n: number }>`
        with gone as (
          delete from private.rate_limits
           where ctid in (
             select ctid from private.rate_limits
              where window_end < now() - interval '1 day'
              limit ${batch})
          returning 1)
        select count(*)::int as n from gone`.execute(db);
      const responses = await sql<{ n: number }>`
        with gone as (
          delete from private.idempotency_keys
           where ctid in (
             select ctid from private.idempotency_keys
              where created_at < now() - interval '24 hours'
              limit ${batch})
          returning 1)
        select count(*)::int as n from gone`.execute(db);
      const channels = await sql<{ n: number }>`
        with gone as (
          delete from private.otp_channel_prefs
           where ctid in (
             select ctid from private.otp_channel_prefs
              where expires_at < now()
              limit ${batch})
          returning 1)
        select count(*)::int as n from gone`.execute(db);
      return {
        counters: counters.rows[0]!.n,
        responses: responses.rows[0]!.n,
        channels: channels.rows[0]!.n,
      };
    },
  };
}

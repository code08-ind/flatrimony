/**
 * A banned member's appeal (docs/07 S5; migration 0052): which account a mailbox belongs to and the
 * ban standing on it, one-time codes (hashes only), tickets, and the appeal itself.
 */
import { sql } from 'kysely';
import type { Database } from '../../lib/db.js';

export interface BannedAccount {
  userId: string;
  /** The ban still standing (the latest not overturned on appeal). */
  actionId: string;
}

export type AppealState = {
  status: 'open' | 'actioned' | 'dismissed';
  createdAt: Date;
  resolvedAt: Date | null;
} | null;

export interface BanAppealsRepository {
  /** The account with this address (as Auth stores it) or mailbox hash, if a ban stands on it. */
  bannedAccount(
    authEmail: string,
    mailboxHash: Buffer,
  ): Promise<(BannedAccount & { email: string }) | null>;
  /** The ban standing on this account now (null once lifted). */
  standingBan(userId: string): Promise<string | null>;
  /**
   * Stores a new code for the account. `too_soon` within a minute of the last one; `limited` after
   * 5 in a day (India time).
   */
  issueCode(
    userId: string,
    codeHash: Buffer,
    limits: { codeTtlMinutes: number; minGapSeconds: number; maxPerDay: number },
  ): Promise<'ok' | 'too_soon' | 'limited'>;
  /** Checks a code (5 tries); a right one becomes a ticket and the code is spent. */
  verifyCode(
    userId: string,
    codeHash: Buffer,
    ticket: { hash: Buffer; ttlMinutes: number },
  ): Promise<boolean>;
  /** The account a live ticket is for. */
  ticketUser(ticketHash: Buffer): Promise<string | null>;
  appealState(userId: string, actionId: string): Promise<AppealState>;
  /** The appeal, once per ban. */
  createAppeal(
    userId: string,
    actionId: string,
    message: string,
  ): Promise<{ status: 'ok'; appealId: string } | { status: 'exists' }>;
}

export function pgBanAppealsRepository(db: Database): BanAppealsRepository {
  /** The latest ban on an account not overturned on appeal. */
  const standing = (where: ReturnType<typeof sql>) => sql<{
    user_id: string;
    action_id: string;
    email: string | null;
  }>`
    select u.id as user_id, a.id as action_id, u.email
      from auth.users u
      join public.profiles p on p.id = u.id and p.deleted_at is null
      join private.moderation_actions a on a.target_user = u.id and a.action = 'ban'
     where ${where}
       and not exists (select 1 from public.appeals x
                        where x.action_id = a.id and x.status = 'actioned')
     order by a.created_at desc
     limit 1`;
  return {
    async bannedAccount(authEmail, mailboxHash) {
      const r = (
        await standing(sql`(u.email = ${authEmail} or u.id in (
          select c.user_id from private.user_contact c where c.email_hash = ${mailboxHash}))`).execute(
          db,
        )
      ).rows[0];
      return r?.email ? { userId: r.user_id, actionId: r.action_id, email: r.email } : null;
    },

    async standingBan(userId) {
      return (await standing(sql`u.id = ${userId}`).execute(db)).rows[0]?.action_id ?? null;
    },

    async issueCode(userId, codeHash, limits) {
      return db.transaction().execute(async (tx) => {
        await sql`insert into private.ban_appeal_codes (user_id) values (${userId})
                  on conflict (user_id) do nothing`.execute(tx);
        const row = (
          await sql<{ too_soon: boolean; sends_today: number }>`
            select coalesce(last_sent_at > now() - make_interval(secs => ${limits.minGapSeconds}::int), false) as too_soon,
                   case when sends_day = (now() at time zone 'Asia/Kolkata')::date then sends else 0 end::int as sends_today
              from private.ban_appeal_codes where user_id = ${userId} for update`.execute(tx)
        ).rows[0]!;
        if (row.too_soon) return 'too_soon' as const;
        if (row.sends_today >= limits.maxPerDay) return 'limited' as const;
        await sql`
          update private.ban_appeal_codes
             set code_hash = ${codeHash},
                 code_expires_at = now() + make_interval(mins => ${limits.codeTtlMinutes}::int),
                 attempts = 0,
                 sends = ${row.sends_today + 1}::int,
                 sends_day = (now() at time zone 'Asia/Kolkata')::date,
                 last_sent_at = now()
           where user_id = ${userId}`.execute(tx);
        return 'ok' as const;
      });
    },

    async verifyCode(userId, codeHash, ticket) {
      return db.transaction().execute(async (tx) => {
        const row = (
          await sql<{ code_hash: Buffer | null; live: boolean; attempts: number }>`
            select code_hash, coalesce(code_expires_at > now(), false) as live, attempts
              from private.ban_appeal_codes where user_id = ${userId} for update`.execute(tx)
        ).rows[0];
        if (!row?.code_hash || !row.live || row.attempts >= 5) return false;
        if (!row.code_hash.equals(codeHash)) {
          await sql`update private.ban_appeal_codes set attempts = attempts + 1
                     where user_id = ${userId}`.execute(tx);
          return false;
        }
        await sql`
          update private.ban_appeal_codes
             set code_hash = null, code_expires_at = null, attempts = 0,
                 ticket_hash = ${ticket.hash},
                 ticket_expires_at = now() + make_interval(mins => ${ticket.ttlMinutes}::int)
           where user_id = ${userId}`.execute(tx);
        return true;
      });
    },

    async ticketUser(ticketHash) {
      const { rows } = await sql<{ user_id: string }>`
        select user_id from private.ban_appeal_codes
         where ticket_hash = ${ticketHash} and ticket_expires_at > now()`.execute(db);
      return rows[0]?.user_id ?? null;
    },

    async appealState(userId, actionId) {
      const { rows } = await sql<{ status: string; created_at: Date; resolved_at: Date | null }>`
        select status::text as status, created_at, resolved_at from public.appeals
         where user_id = ${userId} and action_id = ${actionId}`.execute(db);
      const r = rows[0];
      if (!r) return null;
      return {
        status: r.status === 'actioned' || r.status === 'dismissed' ? r.status : 'open',
        createdAt: r.created_at,
        resolvedAt: r.resolved_at,
      };
    },

    async createAppeal(userId, actionId, message) {
      const made = await sql<{ id: string }>`
        insert into public.appeals (user_id, action_id, message)
        values (${userId}, ${actionId}, ${message})
        on conflict do nothing returning id`.execute(db);
      return made.rows[0]
        ? { status: 'ok' as const, appealId: made.rows[0].id }
        : { status: 'exists' as const };
    },
  };
}

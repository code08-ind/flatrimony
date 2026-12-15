/**
 * Ban appeals from the sign-in screen (docs/07 S5; migration 0052) on Postgres through HTTP: a code
 * to the banned number, a ticket for one appeal, the appeal's status later; nothing for numbers
 * without a standing ban. Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BanAppealVerified } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { mockSmsProvider } from '../../src/lib/sms.js';
import { pgBanAppealsRepository } from '../../src/modules/ban-appeals/repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('ban appeals (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const sms = mockSmsProvider();
  const users: string[] = [];

  /** A member, banned (or not) by an admin; returns the id and the number as typed. */
  async function member(ban: boolean): Promise<{ id: string; phone: string; actionId?: string }> {
    const id = randomUUID();
    users.push(id);
    const digits = `9195${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
    let actionId: string | undefined;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated', ${digits})`.execute(
        tx,
      );
      await sql`insert into public.profiles (id, display_name, intent, suspended_until)
        values (${id}, 'Ravi', 'need_room', ${ban ? 'infinity' : null}::timestamptz)`.execute(tx);
      if (ban)
        actionId = (
          await sql<{
            id: string;
          }>`insert into private.moderation_actions (target_user, action, reason, actor_role)
            values (${id}, 'ban', 'Asked members for token money', 'admin') returning id`.execute(
            tx,
          )
        ).rows[0]!.id;
    });
    return { id, phone: `+${digits}`, ...(actionId ? { actionId } : {}) };
  }

  const post = (path: string, payload: object) =>
    app.inject({ method: 'POST', url: `/v1${path}`, payload });
  const codeFor = (phone: string) => sms.latest(phone);
  /** Lets the next code go out now (the minute between codes is the API's). */
  const allowNextCode = (userId: string) =>
    sql`update private.ban_appeal_codes set last_sent_at = now() - interval '2 minutes'
         where user_id = ${userId}`.execute(db);

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      banAppealsRepo: pgBanAppealsRepository(db),
      smsProvider: sms,
    });
  });

  afterAll(async () => {
    if (users.length) {
      // Moderation actions are kept for the record: removing test ones needs the purge flag.
      await db.transaction().execute(async (tx) => {
        await sql`set local app.audit_purge = 'on'`.execute(tx);
        await sql`delete from private.moderation_actions where target_user in (${sql.join(users)})`.execute(
          tx,
        );
      });
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('no code for a number without a standing ban; the same answer either way', async () => {
    const free = await member(false);
    const before = sms.sentCount;
    expect((await post('/ban-appeals/code', { phone: free.phone })).statusCode).toBe(202);
    expect((await post('/ban-appeals/code', { phone: '+919000000000' })).statusCode).toBe(202);
    expect(sms.sentCount).toBe(before);
    const verify = await post('/ban-appeals/verify', { phone: free.phone, code: '123456' });
    expect(verify.statusCode).toBe(422);
    expect(verify.json().code).toBe('ban_appeal.code_invalid');
  });

  it('a code to the banned number, a ticket, one appeal, and its status later', async () => {
    const ravi = await member(true);
    expect((await post('/ban-appeals/code', { phone: ravi.phone })).statusCode).toBe(202);
    const code = codeFor(ravi.phone)!;
    expect(code).toMatch(/^\d{6}$/);
    // Within a minute: no second code.
    const again = await post('/ban-appeals/code', { phone: ravi.phone });
    expect(again.statusCode).toBe(429);

    // Only hashes are stored.
    const stored = await sql<{ code_hash: Buffer }>`select code_hash from private.ban_appeal_codes
      where user_id = ${ravi.id}`.execute(db);
    expect(stored.rows[0]!.code_hash.toString('latin1')).not.toContain(code);

    const wrong = code === '000000' ? '111111' : '000000';
    expect((await post('/ban-appeals/verify', { phone: ravi.phone, code: wrong })).statusCode).toBe(
      422,
    );
    const ok = await post('/ban-appeals/verify', { phone: ravi.phone, code });
    expect(ok.statusCode, ok.body).toBe(200);
    const { ticket, appeal } = BanAppealVerified.parse(ok.json());
    expect(appeal).toBeNull();
    // The code is spent.
    expect((await post('/ban-appeals/verify', { phone: ravi.phone, code })).statusCode).toBe(422);

    const made = await post('/ban-appeals', { ticket, message: 'I never asked anyone for money.' });
    expect(made.statusCode, made.body).toBe(201);
    const row = await sql<{ action_id: string; status: string }>`
      select action_id, status::text as status from public.appeals where user_id = ${ravi.id}`.execute(
      db,
    );
    expect(row.rows).toEqual([{ action_id: ravi.actionId, status: 'open' }]);
    const twice = await post('/ban-appeals', { ticket, message: 'Again' });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().code).toBe('appeal.already_made');

    // Later: a new code shows the appeal's status.
    await allowNextCode(ravi.id);
    await post('/ban-appeals/code', { phone: ravi.phone });
    const later = BanAppealVerified.parse(
      (await post('/ban-appeals/verify', { phone: ravi.phone, code: codeFor(ravi.phone)! })).json(),
    );
    expect(later.appeal).toMatchObject({ status: 'open', resolvedAt: null });

    // A made-up ticket gets nothing.
    const forged = await post('/ban-appeals', {
      ticket: 'x'.repeat(43),
      message: 'Let me in',
    });
    expect(forged.statusCode).toBe(401);
    expect(forged.json().code).toBe('ban_appeal.ticket_expired');
  });

  it('five wrong codes use the code up', async () => {
    const sam = await member(true);
    await post('/ban-appeals/code', { phone: sam.phone });
    const code = codeFor(sam.phone)!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1)
      expect(
        (await post('/ban-appeals/verify', { phone: sam.phone, code: wrong })).statusCode,
      ).toBe(422);
    expect((await post('/ban-appeals/verify', { phone: sam.phone, code })).statusCode).toBe(422);
  });

  it('a ban lifted on appeal leaves nothing to appeal: no code', async () => {
    const lifted = await member(true);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.appeals (user_id, action_id, message, status, resolved_at)
        values (${lifted.id}, ${lifted.actionId!}, 'Sorry', 'actioned', now())`.execute(tx);
    });
    const before = sms.sentCount;
    expect((await post('/ban-appeals/code', { phone: lifted.phone })).statusCode).toBe(202);
    expect(sms.sentCount).toBe(before);
  });
});

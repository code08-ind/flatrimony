/**
 * Play review accounts on Postgres (T7.1; migration 0035): only an admin marks one, by its test
 * number; it is recorded as verified without DigiLocker and matched with the other review
 * accounts; a member who really verified with DigiLocker is refused; review accounts and real
 * members never see each other, and a like or a match across the wall is refused by the database.
 * Skipped without DATABASE_URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgAdminRepository } from '../../src/modules/admin/repository.js';
import { pgDiscoveryRepository } from '../../src/modules/discovery/repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('Play review accounts (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];

  /** An account with a profile; `verified`: a real DigiLocker identity record too. */
  async function account(name: string, opts: { verified?: boolean; profile?: boolean } = {}) {
    const id = randomUUID();
    users.push(id);
    const phone = `9195${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated', ${phone})`.execute(
        tx,
      );
      if (opts.profile !== false)
        await sql`insert into public.profiles (id, display_name, intent, date_of_birth, is_identity_verified, verified_gender)
        values (${id}, ${name}, 'need_room', '1996-05-05', ${!!opts.verified}, ${opts.verified ? 'female' : null})`.execute(
          tx,
        );
      if (opts.verified)
        await sql`insert into private.identity_records (user_id, verified_name_enc, verified_dob, verified_gender, digilocker_id_hash)
          values (${id}, ${Buffer.concat([Buffer.from([1]), Buffer.alloc(40)])}, '1996-05-05', 'female', ${randomBytes(32)})`.execute(
          tx,
        );
    });
    return { id, phone: `+${phone}` };
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const mark = (staff: string, phone: string, gender = 'female') =>
    app.inject({
      method: 'POST',
      url: '/v1/admin/review-accounts',
      headers: as(staff),
      payload: { phone, gender },
    });

  let admin: string;
  let moderator: string;

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      adminRepo: (deps) => pgAdminRepository(db, deps),
    });
    // Staff need no member profile (the review account records the admin's sign-in account).
    admin = (await account('Admin', { profile: false })).id;
    moderator = (await account('Moderator')).id;
    await sql`insert into private.staff_roles (user_id, role) values (${admin}, 'admin'), (${moderator}, 'moderator')`.execute(
      db,
    );
  });

  afterAll(async () => {
    if (users.length) {
      // Staff roles go with their accounts: deleting a role first trips the last-admin guard
      // on a database where this test's admin is the only one (CI).
      await sql`delete from private.review_accounts where user_id in (${sql.join(users)})`.execute(
        db,
      );
      await sql`delete from public.matches where user_a in (${sql.join(users)}) or user_b in (${sql.join(users)})`.execute(
        db,
      );
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('an admin marks two test numbers: verified without DigiLocker, matched, audited', async () => {
    // Review accounts made before this test (another test in this file) get matches too.
    const before = Number(
      (await sql<{ n: string }>`select count(*) as n from private.review_accounts`.execute(db))
        .rows[0]!.n,
    );
    const a = await account('Reviewer A');
    const b = await account('Reviewer B');
    const first = await mark(admin, a.phone, 'female');
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ userId: a.id, matchesCreated: before });
    const second = await mark(admin, b.phone, 'male');
    expect(second.json()).toEqual({ userId: b.id, matchesCreated: before + 1 });
    // Marking again changes nothing and makes no second match.
    expect((await mark(admin, a.phone, 'female')).json()).toEqual({
      userId: a.id,
      matchesCreated: 0,
    });

    const { rows } = await sql<{
      id: string;
      verified: boolean;
      gender: string;
    }>`select id, is_identity_verified as verified, verified_gender::text as gender
         from public.profiles where id in (${a.id}, ${b.id}) order by display_name`.execute(db);
    expect(rows).toEqual([
      { id: a.id, verified: true, gender: 'female' },
      { id: b.id, verified: true, gender: 'male' },
    ]);
    const [match] = (
      await sql<{
        status: string;
      }>`select status::text from public.matches where user_a = least(${a.id}::uuid, ${b.id}::uuid)
           and user_b = greatest(${a.id}::uuid, ${b.id}::uuid)`.execute(db)
    ).rows;
    expect(match?.status).toBe('chatting');
    const audit = await sql`select 1 from private.audit_log
      where action = 'admin.review_account.mark' and target_id = ${a.id}`.execute(db);
    expect(audit.rows.length).toBeGreaterThan(0);

    const list = await app.inject({
      method: 'GET',
      url: '/v1/admin/review-accounts',
      headers: as(admin),
    });
    expect(list.json().data.map((r: { userId: string }) => r.userId)).toEqual(
      expect.arrayContaining([a.id, b.id]),
    );
  });

  it('refuses moderators, unknown numbers and members verified with DigiLocker', async () => {
    const c = await account('Maybe reviewer');
    expect((await mark(moderator, c.phone)).statusCode).toBe(404);
    expect((await mark(admin, '+919000000000')).statusCode).toBe(404);
    const real = await account('Real member', { verified: true });
    expect((await mark(admin, real.phone)).statusCode).toBe(409);
    const gone =
      await sql`select 1 from private.review_accounts where user_id = ${real.id}`.execute(db);
    expect(gone.rows).toHaveLength(0);
  });

  it('review accounts and real members never see each other, and cannot like across', async () => {
    const reviewer = await account('Reviewer C');
    const member = await account('Member');
    expect((await mark(admin, reviewer.phone)).statusCode).toBe(200);
    const discovery = pgDiscoveryRepository(db);
    const forReviewer = await discovery.unavailable(
      { id: reviewer.id, gender: 'female', pref: 'any' },
      [member.id],
    );
    expect(forReviewer.has(member.id)).toBe(true);
    const forMember = await discovery.unavailable({ id: member.id, gender: null, pref: 'any' }, [
      reviewer.id,
    ]);
    expect(forMember.has(reviewer.id)).toBe(true);

    await expect(
      sql`insert into public.swipes (swiper_id, target_id, action) values (${member.id}, ${reviewer.id}, 'like')`.execute(
        db,
      ),
    ).rejects.toThrow(/review_world/);
    await expect(
      sql`insert into public.matches (user_a, user_b, kind, score, breakdown, status)
          values (least(${member.id}::uuid, ${reviewer.id}::uuid), greatest(${member.id}::uuid, ${reviewer.id}::uuid),
                  'person', 50, '{}'::jsonb, 'matched')`.execute(db),
    ).rejects.toThrow(/review_world/);
  });
});

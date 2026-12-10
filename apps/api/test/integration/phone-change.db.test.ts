/**
 * Phone-number change grants on Postgres (FR-AUTH-03; migration 0037): one per account, replaced
 * by a newer one, only for the named number, only until it expires, gone with the account.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgPhoneChangeRepository } from '../../src/modules/auth/phone-change.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('phone change grants (Postgres)', () => {
  let db: Database;
  const users: string[] = [];
  beforeAll(() => {
    db = createDatabase(url!);
  });
  afterAll(async () => {
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await db?.destroy();
  });

  it('a grant names one number until it expires; a newer one replaces it; it goes with the account', async () => {
    const id = randomUUID();
    users.push(id);
    const tel = `9189${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated', ${tel})`.execute(
      db,
    );
    const repo = pgPhoneChangeRepository(db);
    expect(await repo.currentPhone(id)).toBe(tel);

    const now = new Date();
    const first = randomBytes(32);
    const second = randomBytes(32);
    await repo.grant(id, first, new Date(now.getTime() + 10 * 60_000));
    expect(await repo.allows(id, first, now)).toBe(true);
    expect(await repo.allows(id, second, now)).toBe(false);
    expect(await repo.allows(randomUUID(), first, now)).toBe(false);
    expect(await repo.allows(id, first, new Date(now.getTime() + 11 * 60_000))).toBe(false);

    await repo.grant(id, second, new Date(now.getTime() + 10 * 60_000));
    expect(await repo.allows(id, first, now)).toBe(false);
    expect(await repo.allows(id, second, now)).toBe(true);

    await sql`delete from auth.users where id = ${id}`.execute(db);
    const left = await sql<{ n: number }>`select count(*)::int as n from private.phone_change_grants
      where user_id = ${id}`.execute(db);
    expect(left.rows[0]!.n).toBe(0);
  });
});

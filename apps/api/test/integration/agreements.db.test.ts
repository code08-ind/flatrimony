/**
 * House agreements on Postgres through HTTP (v1.2; FR-HOME-04; docs/05 §8.20): a member living in
 * an active stay writes a version and signs it; the others sign the latest only; the deposit shares
 * are copied in; contact details in the notes are hidden; past members read; strangers nothing.
 * Skipped without DATABASE_URL.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HouseAgreement, HouseAgreements } from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgAgreementsRepository } from '../../src/modules/stays/agreements-repository.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('house agreements (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  const stays: string[] = [];

  async function member(name: string): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated',
        ${`9193${String(randomInt(0, 100_000_000)).padStart(8, '0')}`})`.execute(tx);
      await sql`insert into public.profiles (id, display_name, intent) values (${id}, ${name}, 'need_room')`.execute(
        tx,
      );
    });
    return id;
  }

  async function stay(living: string[], left: string[] = []): Promise<string> {
    const id = randomUUID();
    stays.push(id);
    await sql`insert into public.stays (id, status, started_on, activated_at)
      values (${id}, 'active', current_date - 10, now())`.execute(db);
    for (const u of living)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, confirmed_at)
        values (${id}, ${u}, current_date - 10, now())`.execute(db);
    for (const u of left)
      await sql`insert into public.stay_members (stay_id, user_id, joined_on, left_on, confirmed_at)
        values (${id}, ${u}, current_date - 10, current_date - 1, now())`.execute(db);
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const list = (user: string, s: string) =>
    app.inject({ method: 'GET', url: `/v1/stays/${s}/agreements`, headers: as(user) });
  const write = (user: string, s: string, terms: object) =>
    app.inject({
      method: 'POST',
      url: `/v1/stays/${s}/agreements`,
      headers: as(user),
      payload: { terms },
    });
  const sign = (user: string, agreementId: string) =>
    app.inject({ method: 'POST', url: `/v1/agreements/${agreementId}/sign`, headers: as(user) });
  const terms = {
    quiet: 'after_10pm',
    guests: 'with_notice',
    cleaning: 'rota',
    bills: 'equal',
    groceries: 'separate',
    noticeDays: 30,
  };
  const notes = async (user: string, type: string) =>
    Number(
      (
        await sql<{ n: string }>`select count(*) as n from public.notifications
          where user_id = ${user} and type = ${type}`.execute(db)
      ).rows[0]!.n,
    );

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      agreementsRepo: pgAgreementsRepository(db),
    });
  });

  afterAll(async () => {
    if (stays.length)
      await sql`delete from public.stays where id in (${sql.join(stays)})`.execute(db);
    if (users.length)
      await sql`delete from auth.users where id in (${sql.join(users)})`.execute(db);
    await app?.close();
    await db?.destroy();
  });

  it('writes a version signed by its writer, the others sign, and everyone is told', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const past = await member('Pooja');
    const stranger = await member('Sam');
    const s = await stay([asha, meera], [past]);
    await sql`insert into public.deposit_shares (stay_id, user_id, amount_inr, paid_to)
      values (${s}, ${asha}, 25000, 'Owner'), (${s}, ${meera}, 25000, 'Owner')`.execute(db);
    expect(HouseAgreements.parse((await list(asha, s)).json())).toEqual({ data: [] });

    const res = await write(asha, s, { ...terms, notes: 'Call me on 9876543210 first' });
    expect(res.statusCode, res.body).toBe(201);
    const v1 = HouseAgreement.parse(res.json());
    expect(v1).toMatchObject({ version: 1, latest: true, allSigned: false, createdBy: asha });
    expect(v1.terms.notes).not.toContain('9876543210');
    // In user id order (the ids are random: sort the plain values, then match).
    expect(v1.deposits).toEqual(
      [
        { userId: asha, displayName: 'Asha', amountInr: 25000 },
        { userId: meera, displayName: 'Meera', amountInr: 25000 },
      ]
        .sort((a, b) => (a.userId < b.userId ? -1 : 1))
        .map((d) => expect.objectContaining(d)),
    );
    expect(v1.signatures.map((x) => x.userId)).toEqual([asha]);
    expect(v1.waitingFor).toEqual([{ userId: meera, displayName: 'Meera' }]);
    expect(await notes(meera, 'stay.agreement_proposed')).toBe(1);

    const signed = await sign(meera, v1.id);
    expect(signed.statusCode, signed.body).toBe(200);
    expect(HouseAgreement.parse(signed.json())).toMatchObject({ allSigned: true, waitingFor: [] });
    expect(await notes(asha, 'stay.agreement_signed')).toBe(1);
    // Signing again changes nothing and tells nobody again.
    expect((await sign(meera, v1.id)).statusCode).toBe(200);
    expect(await notes(asha, 'stay.agreement_signed')).toBe(1);

    // A past member reads every version; a stranger learns nothing; neither writes or signs.
    expect(HouseAgreements.parse((await list(past, s)).json()).data).toHaveLength(1);
    expect((await list(stranger, s)).statusCode).toBe(404);
    expect((await write(past, s, terms)).statusCode).toBe(404);
    expect((await sign(stranger, v1.id)).statusCode).toBe(404);
    expect((await sign(past, v1.id)).statusCode).toBe(404);
  });

  it('a new version supersedes the old: only the latest can be signed', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const s = await stay([asha, meera]);
    const v1 = HouseAgreement.parse((await write(asha, s, terms)).json());
    const v2 = HouseAgreement.parse(
      (await write(meera, s, { ...terms, noticeDays: 60, guests: 'any_time' })).json(),
    );
    expect(v2).toMatchObject({ version: 2, deposits: [], allSigned: false });
    expect(v2.waitingFor).toEqual([{ userId: asha, displayName: 'Asha' }]);

    const old = await sign(meera, v1.id);
    expect(old.statusCode).toBe(409);
    expect(old.json().code).toBe('agreement.superseded');

    const all = HouseAgreements.parse((await list(asha, s)).json()).data;
    expect(all.map((a) => [a.version, a.latest, a.waitingFor.length])).toEqual([
      [2, true, 1],
      [1, false, 0],
    ]);
  });

  it('refuses a stay that is not active, and bad terms', async () => {
    const asha = await member('Asha');
    const meera = await member('Meera');
    const s = await stay([asha, meera]);
    expect((await write(asha, s, { ...terms, noticeDays: 365 })).statusCode).toBe(422);
    await sql`update public.stays set status = 'ended', ended_on = current_date where id = ${s}`.execute(
      db,
    );
    const res = await write(asha, s, terms);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('move_in.not_active');
  });
});

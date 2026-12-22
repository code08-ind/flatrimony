/**
 * The admin API on Postgres through HTTP (T6.2; FR-ADM-01..05; docs/05 §8.21): only staff (read
 * from private.staff_roles) see it, everyone else gets 404; reports are queued by priority with
 * their SLA, shown with the chat around them and no contact details; decisions are taken once and
 * recorded as moderation actions (suspend, remove content, ban by hashes); listings are approved or
 * rejected; a phone number is revealed only to an admin, with the reason audited first; appeals are
 * decided by someone other than who acted, and reverse the action; an automatic pause is reviewed.
 * Skipped without DATABASE_URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AdminMemberView,
  AdminReportDetail,
  AdminReportQueue,
  reportDueAt,
} from '@flatrimony/shared';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase, type Database } from '../../src/lib/db.js';
import { pgAdminRepository } from '../../src/modules/admin/repository.js';
import { pgSystemRepository } from '../../src/modules/system/pg-repository.js';

const url = process.env.DATABASE_URL;
const NOW = Date.now();

describe.skipIf(!url)('admin API (Postgres)', () => {
  let db: Database;
  let app: FastifyInstance;
  const users: string[] = [];
  const phones = new Map<string, string>();

  async function account(name: string, profile = true): Promise<string> {
    const id = randomUUID();
    users.push(id);
    const phone = `9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    phones.set(id, phone);
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into auth.users (id, aud, role, phone) values (${id}, 'authenticated', 'authenticated', ${phone})`.execute(
        tx,
      );
      if (profile)
        await sql`insert into public.profiles (id, display_name, intent, is_identity_verified, verified_gender)
          values (${id}, ${name}, 'have_room', true, 'female')`.execute(tx);
    });
    return id;
  }

  const as = (user: string) => ({ authorization: `Bearer ${user}.t.t` });
  const get = (user: string, path: string) =>
    app.inject({ method: 'GET', url: `/v1${path}`, headers: as(user) });
  const post = (user: string, path: string, payload: object) =>
    app.inject({ method: 'POST', url: `/v1${path}`, headers: as(user), payload });

  let adminId: string;
  let adminTwo: string;
  let modId: string;
  let reporter: string;
  let target: string;
  let matchId: string;
  let reportedMessage: string;

  beforeAll(async () => {
    db = createDatabase(url!);
    app = await buildApp({
      env: loadEnv({ ...process.env, NODE_ENV: 'test', APP_ENV: 'local' }),
      jwtVerifier: async (token) => ({ id: token.split('.')[0]!, appRole: 'user' }),
      now: () => NOW,
      adminRepo: (deps) => pgAdminRepository(db, deps),
    });
    adminId = await account('Admin', false);
    adminTwo = await account('Admin Two', false);
    modId = await account('Mod', false);
    // The first admin is the founder's own SQL (no actor); then admins grant.
    await sql`insert into private.staff_roles (user_id, role) values (${adminId}, 'admin')`.execute(
      db,
    );
    await db.transaction().execute(async (tx) => {
      await sql`select set_config('app.actor_id', ${adminId}, true)`.execute(tx);
      await sql`insert into private.staff_roles (user_id, role) values (${modId}, 'moderator'), (${adminTwo}, 'admin')`.execute(
        tx,
      );
    });

    reporter = await account('Reporter');
    target = await account('Target');
    const [a, b] = reporter < target ? [reporter, target] : [target, reporter];
    matchId = randomUUID();
    await sql`insert into public.matches (id, user_a, user_b, kind, score, breakdown, status)
      values (${matchId}, ${a}, ${b}, 'person', 80, '{}'::jsonb, 'chatting')`.execute(db);
    const msgs = await sql<{
      id: string;
    }>`insert into public.messages (match_id, sender_id, body, client_id, created_at) values
      (${matchId}, ${reporter}, 'Hello, is the room free?', gen_random_uuid(), now() - interval '3 minutes'),
      (${matchId}, ${target}, 'Pay 5000 token first or else', gen_random_uuid(), now() - interval '2 minutes'),
      (${matchId}, ${reporter}, 'No thanks', gen_random_uuid(), now() - interval '1 minute')
      returning id, body`.execute(db);
    reportedMessage = msgs.rows[1]!.id;
  });

  afterAll(async () => {
    if (users.length) {
      await db.transaction().execute(async (tx) => {
        await sql`set local app.audit_purge = 'on'`.execute(tx);
        await sql`delete from private.moderation_actions
                   where target_user = any(${users}::uuid[]) or actor_id = any(${users}::uuid[])`.execute(
          tx,
        );
      });
      await sql`delete from private.banned_identities where created_by = any(${users}::uuid[])`.execute(
        db,
      );
      await sql`update public.listings set deleted_at = now() where owner_id = any(${users}::uuid[])`.execute(
        db,
      );
      await sql`delete from public.listings where owner_id = any(${users}::uuid[])`.execute(db);
      await sql`delete from public.reports where reporter_id = any(${users}::uuid[])`.execute(db);
      await sql`delete from auth.users where id = any(${users}::uuid[])`.execute(db);
    }
    await app?.close();
    await db?.destroy();
  });

  it('only staff see the admin API; moderators not the admin-only parts', async () => {
    expect((await get(reporter, '/admin/me')).statusCode).toBe(404);
    expect((await get(reporter, '/admin/reports')).statusCode).toBe(404);
    expect((await get(modId, '/admin/me')).json()).toEqual({ userId: modId, role: 'moderator' });
    expect((await get(modId, '/admin/audit-log')).statusCode).toBe(404);
    expect(
      (
        await post(modId, `/admin/users/${target}/pii-access`, {
          field: 'phone',
          reason: 'safety check',
        })
      ).statusCode,
    ).toBe(404);
    const me = await get(adminId, '/admin/me');
    expect(me.json().role).toBe('admin');
    expect(me.headers['cache-control']).toBe('no-store');
  });

  it('queues a report by priority with its SLA and shows the chat around it, without contact details', async () => {
    const report = (
      await sql<{
        id: string;
      }>`insert into public.reports (reporter_id, target_type, target_id, target_user_id, match_id, reason, details, priority)
        values (${reporter}, 'message', ${reportedMessage}, ${target}, ${matchId}, 'harassment', 'Threatening me', 1)
        returning id`.execute(db)
    ).rows[0]!.id;
    const queue = AdminReportQueue.parse((await get(modId, '/admin/reports')).json());
    const mine = queue.data.find((r) => r.id === report)!;
    expect(mine).toMatchObject({ priority: 1, reason: 'harassment', target: { id: target } });
    // 2 hours counted within 9 AM–11 PM IST (unit-tested in @flatrimony/shared).
    expect(mine.dueAt).toBe(reportDueAt(new Date(mine.createdAt), 1).toISOString());

    const res = await get(modId, `/admin/reports/${report}`);
    const detail = AdminReportDetail.parse(res.json());
    expect(detail.messages.map((m) => m.body)).toEqual([
      'Hello, is the room free?',
      'Pay 5000 token first or else',
      'No thanks',
    ]);
    expect(detail.messages.find((m) => m.reported)!.id).toBe(reportedMessage);
    expect(res.body).not.toContain(phones.get(target)!);
    expect(res.body).not.toContain(phones.get(reporter)!);
  });

  it('a decision is taken once: removing the message, then suspending is refused', async () => {
    const report = (
      await sql<{
        id: string;
      }>`select id from public.reports where target_id = ${reportedMessage}`.execute(db)
    ).rows[0]!.id;
    const first = await post(modId, `/admin/reports/${report}/decision`, {
      action: 'remove_content',
      reason: 'Demanding money before a visit',
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ status: 'actioned' });
    const again = await post(modId, `/admin/reports/${report}/decision`, {
      action: 'suspend',
      reason: 'Second try',
      suspendDays: 7,
    });
    expect(again.statusCode).toBe(409);

    const state = (
      await sql<{ deleted: boolean; action: string; told: number }>`select
        (select deleted_at is not null from public.messages where id = ${reportedMessage}) as deleted,
        (select action::text from private.moderation_actions where report_id = ${report}) as action,
        (select count(*)::int from public.notifications where user_id = ${target} and type = 'account.content_removed') as told`.execute(
        db,
      )
    ).rows[0]!;
    expect(state).toEqual({ deleted: true, action: 'remove_content', told: 1 });
    // Moderators still see what it said.
    const detail = AdminReportDetail.parse((await get(modId, `/admin/reports/${report}`)).json());
    expect(detail.messages.find((m) => m.reported)).toMatchObject({
      deleted: true,
      body: 'Pay 5000 token first or else',
    });
  });

  it('a flagged Passport reference shows in the report and is removed from the Passport (FR-PASS-06)', async () => {
    const author = await account('Author');
    const subject = await account('Subject');
    const stay = randomUUID();
    const round = randomUUID();
    const ref = randomUUID();
    await sql`insert into public.stays (id, status, started_on, ended_on, activated_at)
      values (${stay}, 'ended', current_date - 60, current_date - 5, now())`.execute(db);
    await sql`insert into public.stay_members (stay_id, user_id, joined_on, left_on, confirmed_at) values
      (${stay}, ${author}, current_date - 60, current_date - 5, now()),
      (${stay}, ${subject}, current_date - 60, current_date - 5, now())`.execute(db);
    await sql`insert into public.review_rounds (id, stay_id, trigger, due_on, opened_at, reveal_at, revealed_at)
      values (${round}, ${stay}, 'move_out', current_date - 5, now() - interval '5 days', now() + interval '9 days', now())`.execute(
      db,
    );
    await sql`insert into public.review_round_members (round_id, user_id) values (${round}, ${author}), (${round}, ${subject})`.execute(
      db,
    );
    await sql`insert into public.flatmate_references (id, round_id, from_user, to_user, body)
      values (${ref}, ${round}, ${author}, ${subject}, 'Rude and never cleaned up after parties.')`.execute(
      db,
    );
    const report = randomUUID();
    await sql`insert into public.reports (id, reporter_id, target_type, target_id, target_user_id, reason, priority)
      values (${report}, ${subject}, 'reference', ${ref}, ${author}, 'other', 3)`.execute(db);
    try {
      const detail = AdminReportDetail.parse((await get(modId, `/admin/reports/${report}`)).json());
      expect(detail.passportItem).toEqual({
        kind: 'reference',
        text: 'Rude and never cleaned up after parties.',
        removed: false,
      });
      const res = await post(modId, `/admin/reports/${report}/decision`, {
        action: 'remove_content',
        reason: 'Unfair, not about living together',
      });
      expect(res.statusCode, res.body).toBe(200);
      const after = await sql<{ status: string }>`select moderation_status::text as status
        from public.flatmate_references where id = ${ref}`.execute(db);
      expect(after.rows).toEqual([{ status: 'rejected' }]);
      const again = AdminReportDetail.parse((await get(modId, `/admin/reports/${report}`)).json());
      expect(again.passportItem?.removed).toBe(true);
    } finally {
      await sql`delete from public.stays where id = ${stay}`.execute(db);
    }
  });

  it('admins price products with a reason and refund a purchase, which ends it (FR-PAY-01, 04)', async () => {
    const saved = (
      await sql<{ code: string; price_paise: string; is_active: boolean }>`
        select code::text, price_paise::text, is_active from ref.products`.execute(db)
    ).rows;
    const buyer = await account('Buyer');
    const send = (who: string, method: 'POST' | 'PUT', url: string, payload: object) =>
      app.inject({ method, url: `/v1${url}`, headers: as(who), payload });
    try {
      expect(
        (
          await send(modId, 'PUT', '/admin/products/move_pass_30d', {
            pricePaise: 9900,
            isActive: true,
            reason: 'Launch price',
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await send(adminId, 'PUT', '/admin/products/move_pass_30d', {
            pricePaise: 9900,
            isActive: true,
            reason: 'Launch price',
          })
        ).statusCode,
      ).toBe(204);
      const list = (await get(adminId, '/admin/products')).json().data as {
        code: string;
        pricePaise: number | null;
        isActive: boolean;
      }[];
      expect(list.find((p) => p.code === 'move_pass_30d')).toMatchObject({
        pricePaise: 9900,
        isActive: true,
      });
      expect(list.find((p) => p.code === 'listing_boost_7d')?.pricePaise ?? null).toBe(
        saved.find((p) => p.code === 'listing_boost_7d') ? expect.any(Number) : null,
      );
      const audit = await sql<{
        reason: string;
      }>`select metadata ->> 'reason' as reason from private.audit_log
        where action = 'admin.product.update' and target_id = 'move_pass_30d' order by created_at desc limit 1`.execute(
        db,
      );
      expect(audit.rows).toEqual([{ reason: 'Launch price' }]);

      const purchase = randomUUID();
      await sql`insert into public.purchases (id, user_id, product, amount_paise, provider, provider_order_id,
          provider_payment_id, status, valid_from, valid_until, idempotency_key)
        values (${purchase}, ${buyer}, 'move_pass_30d', 9900, 'mock', ${`order_${purchase}`}, ${`pay_${purchase}`},
          'paid', now(), now() + interval '30 days', ${randomUUID()})`.execute(db);
      expect(
        ((await get(adminId, `/admin/users/${buyer}/purchases`)).json().data as unknown[]).length,
      ).toBe(1);
      expect(
        (
          await send(modId, 'POST', `/admin/purchases/${purchase}/refund`, {
            reason: 'Charged twice',
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await send(adminId, 'POST', `/admin/purchases/${purchase}/refund`, {
            reason: 'Charged twice',
          })
        ).statusCode,
      ).toBe(204);
      const row = await sql<{
        status: string;
        refund_reason: string;
      }>`select status::text, refund_reason
        from public.purchases where id = ${purchase}`.execute(db);
      expect(row.rows).toEqual([{ status: 'refunded', refund_reason: 'Charged twice' }]);
      expect(
        (await send(adminId, 'POST', `/admin/purchases/${purchase}/refund`, { reason: 'Again' }))
          .statusCode,
      ).toBe(404);
    } finally {
      await sql`delete from public.purchases where user_id = ${buyer}`.execute(db);
      await sql`delete from ref.products`.execute(db);
      for (const p of saved)
        await sql`insert into ref.products (code, name_en, name_hi, price_paise, duration_days, is_active)
          values (${p.code}::public.product_code, 'x', 'x', ${p.price_paise}::bigint, 30, ${p.is_active})`.execute(
          db,
        );
    }
  });

  it('suspends for N days; a moderator cannot ban, an admin can, by every hash', async () => {
    const report = (
      await sql<{
        id: string;
      }>`insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason, priority)
        values (${reporter}, 'user', ${target}, ${target}, 'scam_payment', 2) returning id`.execute(
        db,
      )
    ).rows[0]!.id;
    expect(
      (await post(modId, `/admin/reports/${report}/decision`, { action: 'ban', reason: 'Scammer' }))
        .statusCode,
    ).toBe(404);
    const res = await post(modId, `/admin/reports/${report}/decision`, {
      action: 'suspend',
      reason: 'Asked for a token payment',
      suspendDays: 7,
    });
    expect(res.statusCode).toBe(200);
    const days = (
      await sql<{ d: number }>`select extract(epoch from suspended_until - now()) / 86400 as d
        from public.profiles where id = ${target}`.execute(db)
    ).rows[0]!.d;
    expect(Math.round(Number(days))).toBe(7);

    // An admin bans the member outright.
    await sql`insert into public.devices (user_id, device_hash, platform, app_version)
      values (${target}, ${Buffer.alloc(32, 5)}, 'android', '0.1.0')`.execute(db);
    await sql`insert into auth.sessions (id, user_id, created_at, updated_at) values (gen_random_uuid(), ${target}, now(), now())`.execute(
      db,
    );
    const ban = await post(adminId, `/admin/users/${target}/ban`, {
      reason: 'Repeat scam attempts',
    });
    expect(ban.statusCode).toBe(200);
    expect(ban.json().hashes).toEqual({ phone: true, devices: 1, digilocker: false });
    const after = (
      await sql<{ bans: number; sessions: number; forever: boolean }>`select
        (select count(*)::int from private.banned_identities where created_by = ${adminId}) as bans,
        (select count(*)::int from auth.sessions where user_id = ${target}) as sessions,
        (select suspended_until = 'infinity' from public.profiles where id = ${target}) as forever`.execute(
        db,
      )
    ).rows[0]!;
    expect(after).toEqual({ bans: 2, sessions: 0, forever: true });
    const view = AdminMemberView.parse((await get(modId, `/admin/users/${target}`)).json());
    expect(view.member.banned).toBe(true);
    expect(view.phoneMasked).toBe(`•••••••${phones.get(target)!.slice(-2)}`);
  });

  it('an admin reveals a phone number with a reason, audited first', async () => {
    const res = await post(adminId, `/admin/users/${reporter}/pii-access`, {
      field: 'phone',
      reason: 'Safety report needs a call back',
    });
    expect(res.json()).toEqual({ field: 'phone', value: `+${phones.get(reporter)}` });
    const audit = await sql<{
      reason: string;
    }>`select metadata ->> 'reason' as reason from private.audit_log
      where action = 'admin.pii.phone' and target_id = ${reporter} and actor_id = ${adminId}`.execute(
      db,
    );
    expect(audit.rows).toEqual([{ reason: 'Safety report needs a call back' }]);
    expect(JSON.stringify(audit.rows)).not.toContain(phones.get(reporter)!);
  });

  it('appeals: the member appeals once; the moderator who acted cannot decide; another can, reversing it', async () => {
    const suspension = (
      await sql<{ id: string }>`select id from private.moderation_actions
        where target_user = ${target} and action = 'suspend'`.execute(db)
    ).rows[0]!.id;
    const made = await post(target, '/me/appeals', {
      actionId: suspension,
      message: 'It was a misunderstanding',
    });
    expect(made.statusCode).toBe(201);
    const again = await post(target, '/me/appeals', { actionId: suspension, message: 'Again' });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('appeal.already_made');
    expect(
      (await post(reporter, '/me/appeals', { actionId: suspension, message: 'Not mine' }))
        .statusCode,
    ).toBe(404);
    const appealId = made.json().appealId as string;
    expect(
      (
        await post(modId, `/admin/appeals/${appealId}/decision`, {
          outcome: 'actioned',
          note: 'Overturned',
        })
      ).statusCode,
    ).toBe(409);
    const ok = await post(adminTwo, `/admin/appeals/${appealId}/decision`, {
      outcome: 'actioned',
      note: 'Context shows a misunderstanding',
    });
    expect(ok.statusCode).toBe(204);
    const st = (
      await sql<{ status: string; suspended: boolean; restores: number }>`select
        (select status::text from public.appeals where id = ${appealId}) as status,
        (select suspended_until is not null from public.profiles where id = ${target}) as suspended,
        (select count(*)::int from private.moderation_actions where target_user = ${target} and action = 'restore') as restores`.execute(
        db,
      )
    ).rows[0]!;
    // The ban still stands, so the account stays suspended.
    expect(st).toEqual({ status: 'actioned', suspended: true, restores: 1 });

    // The ban: an admin decision both ways; upheld, its identity bans go and the account is back.
    const banAction = (
      await sql<{ id: string }>`select id from private.moderation_actions
        where target_user = ${target} and action = 'ban'`.execute(db)
    ).rows[0]!.id;
    const banAppeal = (
      await post(target, '/me/appeals', { actionId: banAction, message: 'I am not a scammer' })
    ).json().appealId as string;
    expect(
      (
        await post(modId, `/admin/appeals/${banAppeal}/decision`, {
          outcome: 'actioned',
          note: 'Fine',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await post(adminTwo, `/admin/appeals/${banAppeal}/decision`, {
          outcome: 'actioned',
          note: 'Identity confirmed with the member',
        })
      ).statusCode,
    ).toBe(204);
    const after = (
      await sql<{ bans: number; suspended: boolean }>`select
        (select count(*)::int from private.banned_identities where action_id = ${banAction}) as bans,
        (select suspended_until is not null from public.profiles where id = ${target}) as suspended`.execute(
        db,
      )
    ).rows[0]!;
    expect(after).toEqual({ bans: 0, suspended: false });
    const view = AdminMemberView.parse((await get(modId, `/admin/users/${target}`)).json());
    expect(view.member.banned).toBe(false);
  });

  it('a notice names the action, so the member can appeal it', async () => {
    const n = await sql<{ params: { actionId?: string } }>`select params from public.notifications
      where user_id = ${target} and type = 'account.suspended'`.execute(db);
    const ids = (
      await sql<{ id: string }>`select id from private.moderation_actions
        where target_user = ${target} and action = 'suspend'`.execute(db)
    ).rows.map((r) => r.id);
    expect(n.rows.map((r) => r.params.actionId)).toEqual(ids);
  });

  it('nobody decides a report about or by themselves; ban reasons fit the ban table', async () => {
    const mod2 = await account('Moderator With A Profile');
    await db.transaction().execute(async (tx) => {
      await sql`select set_config('app.actor_id', ${adminId}, true)`.execute(tx);
      await sql`insert into private.staff_roles (user_id, role) values (${mod2}, 'moderator')`.execute(
        tx,
      );
    });
    const aboutMe = (
      await sql<{
        id: string;
      }>`insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason, priority)
        values (${reporter}, 'user', ${mod2}, ${mod2}, 'spam', 3) returning id`.execute(db)
    ).rows[0]!.id;
    expect(
      (
        await post(mod2, `/admin/reports/${aboutMe}/decision`, {
          action: 'dismiss',
          reason: 'Nothing here',
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await post(adminId, `/admin/users/${adminId}/ban`, { reason: 'Testing self ban' }))
        .statusCode,
    ).toBe(409);
    expect(
      (await post(adminId, `/admin/users/${mod2}/ban`, { reason: 'x'.repeat(600) })).statusCode,
    ).toBe(422);
  });

  it('a listing rejected before it was ever live comes back to review when its appeal is upheld', async () => {
    const owner = await account('Appealing Owner');
    const id = randomUUID();
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type, furnishing,
          available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr)
        values (${id}, ${owner}, 'pending_review', 'Room near Cyber Hub', (select min(id) from ref.areas),
          extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
          '2026-12-15', 3, 2, 18000, 36000)`.execute(tx);
      await sql`insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule, pets_allowed, smoking_allowed, gender_rule)
        values (${id}, true, 'any', 'allowed', true, true, 'any')`.execute(tx);
      await sql`insert into public.listing_costs (listing_id, maintenance_inr) values (${id}, 1500)`.execute(
        tx,
      );
      for (let i = 0; i < 3; i += 1)
        await sql`insert into public.listing_media (listing_id, kind, storage_bucket, storage_key, sha256, position)
          values (${id}, 'photo', 'listing-photos', ${`${id}/${randomUUID()}.webp`}, ${randomBytes(32)}, ${i})`.execute(
          tx,
        );
      await sql`insert into public.listing_media (listing_id, kind, storage_bucket, storage_key, sha256, position, duration_s, recorded_in_app, captured_at, integrity_verdict)
        values (${id}, 'walkthrough_video', 'r2-walkthroughs', ${`${id}/${randomUUID()}.mp4`}, ${randomBytes(32)}, 0, 45, true, now(), 'meets_device_integrity')`.execute(
        tx,
      );
    });
    expect(
      (await post(modId, `/admin/listings/${id}/reject`, { reason: 'Looks copied' })).statusCode,
    ).toBe(204);
    const action = (
      await sql<{ id: string }>`select id from private.moderation_actions
        where content_id = ${id} and action = 'remove_content'`.execute(db)
    ).rows[0]!.id;
    const appeal = (
      await post(owner, '/me/appeals', { actionId: action, message: 'These are my photos' })
    ).json().appealId as string;
    expect(
      (
        await post(adminTwo, `/admin/appeals/${appeal}/decision`, {
          outcome: 'actioned',
          note: 'Photos verified',
        })
      ).statusCode,
    ).toBe(204);
    const st = await sql<{
      status: string;
    }>`select status::text from public.listings where id = ${id}`.execute(db);
    expect(st.rows[0]!.status).toBe('pending_review');
  });

  it('upholding an appeal against a warning does not release a broker review hold', async () => {
    const member = await account('Held And Warned');
    await sql`insert into private.moderation_actions (target_user, action, reason, actor_role)
      values (${member}, 'pause', 'broker risk score over the threshold', 'system')`.execute(db);
    const warn = (
      await sql<{
        id: string;
      }>`insert into public.reports (reporter_id, target_type, target_id, target_user_id, reason, priority)
        values (${reporter}, 'user', ${member}, ${member}, 'spam', 3) returning id`.execute(db)
    ).rows[0]!.id;
    const decided = await post(modId, `/admin/reports/${warn}/decision`, {
      action: 'warn',
      reason: 'Spammy messages',
    });
    const appeal = (
      await post(member, '/me/appeals', { actionId: decided.json().actionId, message: 'Not spam' })
    ).json().appealId as string;
    expect(
      (
        await post(adminTwo, `/admin/appeals/${appeal}/decision`, {
          outcome: 'actioned',
          note: 'Not spam',
        })
      ).statusCode,
    ).toBe(204);
    const p = await sql<{
      hold: boolean;
    }>`select review_hold_at is not null as hold from public.profiles
      where id = ${member}`.execute(db);
    expect(p.rows[0]!.hold).toBe(true);
  });

  it('pages through the report queue without repeats; a forged cursor is refused', async () => {
    const many = await account('Busy Reporter');
    for (let i = 0; i < 35; i += 1)
      await sql`insert into public.reports (reporter_id, target_type, target_id, reason, priority)
        values (${many}, 'message', ${randomUUID()}, 'spam', 3)`.execute(db);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = AdminReportQueue.parse(
        (await get(modId, `/admin/reports${cursor ? `?cursor=${cursor}` : ''}`)).json(),
      );
      seen.push(...page.data.map((r) => r.id));
      cursor = page.page.nextCursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBeGreaterThanOrEqual(35);
    const forged = Buffer.from(JSON.stringify(['x', 'y', 'z'])).toString('base64url');
    expect((await get(modId, `/admin/reports?cursor=${forged}`)).statusCode).toBe(422);
    expect((await get(adminId, '/admin/audit-log?cursor=99999999999999999999')).statusCode).toBe(
      422,
    );
  });

  it('listings held for review are approved or rejected with a reason', async () => {
    const owner = await account('Owner');
    const [one, two] = [randomUUID(), randomUUID()];
    await db.transaction().execute(async (tx) => {
      await sql`set local session_replication_role = replica`.execute(tx);
      for (const id of [one, two])
        await sql`insert into public.listings (id, owner_id, status, title, area_id, location_exact, bhk, room_type, furnishing,
            available_from, total_flatmates, current_flatmates, rent_per_person_inr, deposit_per_person_inr, risk_score, review_notes)
          values (${id}, ${owner}, 'pending_review', 'Room near Cyber Hub', (select min(id) from ref.areas),
            extensions.st_point(77.0891, 28.4951)::extensions.geography, 3, 'private', 'semi_furnished',
            '2026-12-15', 3, 2, 18000, 36000, 40, 'dup_photo')`.execute(tx);
      // Complete, as a listing held for review always is: rules, costs, 3 photos and the video.
      for (const id of [one, two]) {
        await sql`insert into public.listing_rules (listing_id, bachelors_allowed, food_rule, guests_rule, pets_allowed, smoking_allowed, gender_rule)
          values (${id}, true, 'any', 'allowed', true, true, 'any')`.execute(tx);
        await sql`insert into public.listing_costs (listing_id, maintenance_inr) values (${id}, 1500)`.execute(
          tx,
        );
        for (let i = 0; i < 3; i += 1)
          await sql`insert into public.listing_media (listing_id, kind, storage_bucket, storage_key, sha256, position)
            values (${id}, 'photo', 'listing-photos', ${`${id}/${randomUUID()}.webp`}, ${randomBytes(32)}, ${i})`.execute(
            tx,
          );
        await sql`insert into public.listing_media (listing_id, kind, storage_bucket, storage_key, sha256, position, duration_s, recorded_in_app, captured_at, integrity_verdict)
          values (${id}, 'walkthrough_video', 'r2-walkthroughs', ${`${id}/${randomUUID()}.mp4`}, ${randomBytes(32)}, 0, 45, true, now(), 'meets_device_integrity')`.execute(
          tx,
        );
      }
    });
    const queue = (await get(modId, '/admin/listings/review-queue')).json().data as {
      id: string;
      photos: unknown[];
      monthlyCostsInr: number;
      area: string;
    }[];
    expect(queue.map((l) => l.id)).toEqual(expect.arrayContaining([one, two]));
    const held = queue.find((l) => l.id === one)!;
    expect(held.photos).toHaveLength(3);
    expect(held.monthlyCostsInr).toBe(1500);
    expect(held.area).toBeTruthy();
    expect(
      (
        await post(modId, `/admin/listings/${one}/approve`, {
          reason: 'Photos are the owner’s own',
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await post(modId, `/admin/listings/${two}/reject`, {
          reason: 'Photos copied from another listing',
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (await post(modId, `/admin/listings/${two}/approve`, { reason: 'Again' })).statusCode,
    ).toBe(404);
    const st = await sql<{
      id: string;
      status: string;
    }>`select id, status::text from public.listings
      where id in (${one}, ${two}) order by status`.execute(db);
    expect(Object.fromEntries(st.rows.map((r) => [r.id, r.status]))).toEqual({
      [one]: 'active',
      [two]: 'removed',
    });
  });

  it('an admin finds a member by their exact number, audited without the number', async () => {
    const member = await account('Writes to support');
    const phone = `9198${String(Date.now()).slice(-8)}`;
    await sql`update auth.users set phone = ${phone} where id = ${member}`.execute(db);
    const body = { phone: `+${phone}`, reason: 'Wrote to support about a refund' };
    expect((await post(modId, '/admin/users/lookup', body)).statusCode).toBe(404); // admins only
    const found = await post(adminId, '/admin/users/lookup', body);
    expect(found.statusCode).toBe(200);
    expect(found.json()).toEqual({ userId: member });
    expect(
      (await post(adminId, '/admin/users/lookup', { ...body, phone: '+919000000001' })).statusCode,
    ).toBe(404);
    const log = await sql<{ metadata: object }>`
      select metadata from private.audit_log
       where action = 'admin.member.lookup' and target_id = ${member}`.execute(db);
    expect(log.rows).toEqual([{ metadata: { reason: body.reason } }]);
  });

  it('an automatic pause is reviewed once; restoring lifts the hold', async () => {
    const member = await account('Broker?');
    const actionId = (
      await sql<{
        id: string;
      }>`insert into private.moderation_actions (target_user, action, reason, actor_role)
        values (${member}, 'pause', 'broker risk score over the threshold', 'system') returning id`.execute(
        db,
      )
    ).rows[0]!.id;
    await sql`insert into private.broker_risk (user_id, score, signals, counted_from, computed_at)
      values (${member}, 90, 4, now() - interval '30 days', now())
      on conflict (user_id) do update set score = 90`.execute(db);
    const queue = (await get(modId, '/admin/broker-signals')).json().data as {
      member: { id: string };
      onHold: boolean;
      pendingActionId: string | null;
    }[];
    expect(queue.find((b) => b.member.id === member)).toMatchObject({
      onHold: true,
      pendingActionId: actionId,
    });
    const res = await post(modId, `/admin/actions/${actionId}/review`, {
      outcome: 'restore',
      reason: 'A genuine flat owner',
    });
    expect(res.statusCode).toBe(204);
    expect(
      (
        await post(modId, `/admin/actions/${actionId}/review`, {
          outcome: 'uphold',
          reason: 'Again',
        })
      ).statusCode,
    ).toBe(409);
    const p = (
      await sql<{
        hold: boolean;
        paused: boolean;
      }>`select review_hold_at is not null as hold, is_paused as paused
        from public.profiles where id = ${member}`.execute(db)
    ).rows[0]!;
    expect(p).toEqual({ hold: false, paused: false });
  });

  it("admins edit remote config, keeping each value's kind; the change is audited", async () => {
    const put = (user: string, key: string, payload: object) =>
      app.inject({ method: 'PUT', url: `/v1/admin/config/${key}`, headers: as(user), payload });
    expect((await get(modId, '/admin/config')).statusCode).toBe(404);
    const list = (await get(adminId, '/admin/config')).json().data as {
      key: string;
      value: unknown;
    }[];
    const before = list.find((c) => c.key === 'daily_like_limit')!.value;
    expect(typeof before).toBe('number');
    try {
      expect(
        (await put(modId, 'daily_like_limit', { value: 60, reason: 'Test change' })).statusCode,
      ).toBe(404);
      expect(
        (await put(adminId, 'daily_like_limit', { value: 'lots', reason: 'Test change' }))
          .statusCode,
      ).toBe(422);
      expect(
        (await put(adminId, 'no_such_key', { value: 1, reason: 'Test change' })).statusCode,
      ).toBe(404);
      expect(
        (await put(adminId, 'daily_like_limit', { value: 60, reason: 'Test change' })).statusCode,
      ).toBe(204);
      const row = await sql<{
        value: number;
        by: string;
      }>`select value::int as value, updated_by as by
        from ref.app_config where key = 'daily_like_limit'`.execute(db);
      expect(row.rows[0]).toEqual({ value: 60, by: adminId });
      // Known settings have ranges; the broker threshold can be switched back off (null).
      expect(
        (await put(adminId, 'daily_like_limit', { value: -1, reason: 'Test change' })).statusCode,
      ).toBe(422);
      expect(
        (await put(adminId, 'min_supported_app_version', { value: 'zzz', reason: 'Test change' }))
          .statusCode,
      ).toBe(422);
      expect(
        (await put(adminId, 'broker_risk.pause_threshold', { value: true, reason: 'Test change' }))
          .statusCode,
      ).toBe(422);
      const audit = await sql<{ n: number }>`select count(*)::int as n from private.audit_log
        where action = 'admin.config.update' and target_id = 'daily_like_limit' and actor_id = ${adminId}`.execute(
        db,
      );
      expect(audit.rows[0]!.n).toBe(1);
    } finally {
      await sql`update ref.app_config set value = ${JSON.stringify(before)}::jsonb where key = 'daily_like_limit'`.execute(
        db,
      );
    }
  });

  it('failed verifications of the last 30 days are queued', async () => {
    const v = (
      await sql<{
        id: string;
      }>`insert into public.verifications (user_id, type, status, provider, failure_code, completed_at)
        values (${reporter}, 'digilocker', 'failed', 'mock', 'name_mismatch', now()) returning id`.execute(
        db,
      )
    ).rows[0]!.id;
    const q = (await get(modId, '/admin/verifications/failed')).json().data as {
      id: string;
      failureCode: string;
    }[];
    expect(q.find((x) => x.id === v)).toMatchObject({ failureCode: 'name_mismatch' });
  });

  it('the dashboard counts by India-time day, and what is open now', async () => {
    const res = await get(modId, '/admin/metrics/daily?days=7');
    expect(res.statusCode).toBe(200);
    const m = res.json() as {
      days: { day: string; signups: number }[];
      now: Record<string, number>;
    };
    expect(m.days).toHaveLength(7);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
      new Date(NOW),
    );
    expect(m.days[6]!.day).toBe(today);
    expect(m.days[6]!.signups).toBeGreaterThanOrEqual(3);
    expect(Object.keys(m.now).sort()).toEqual(
      ['accountsOnHold', 'activeListings', 'openAppeals', 'openReports', 'overdueReports'].sort(),
    );
  });

  it('the audit log shows what staff did (admins only)', async () => {
    const res = await get(adminId, `/admin/audit-log?actorId=${modId}`);
    expect(res.statusCode).toBe(200);
    const actions = (res.json().data as { action: string }[]).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(['moderation.report.actioned', 'moderation.listing.approve']),
    );
  });

  it('admins add and change scenario questions; options members chose stay; audited (FR-ADM-07)', async () => {
    const id = `e2e_scenario_${Math.floor(Math.random() * 1e6)}`;
    const question = {
      attribute: 'guests',
      promptEn: 'A friend asks to stay for a week. What do you say?',
      promptHi: 'एक दोस्त एक हफ़्ते रुकना चाहता है। आप क्या कहेंगे?',
      options: [
        { id: 'sure', labelEn: 'Sure', labelHi: 'ज़रूर', value: 1 },
        {
          id: 'ask_flatmates',
          labelEn: 'I ask my flatmates first',
          labelHi: 'पहले फ़्लैटमेट्स से पूछूँगा',
          value: 0.5,
        },
        { id: 'no', labelEn: 'No', labelHi: 'नहीं', value: 0 },
      ],
      sortOrder: 50,
      isActive: true,
    };
    const send = (who: string, method: 'POST' | 'PUT', url: string, payload: object) =>
      app.inject({ method, url: `/v1${url}`, headers: as(who), payload });
    try {
      // Admins only.
      expect(
        (
          await send(modId, 'POST', '/admin/scenario-questions', {
            ...question,
            id,
            reason: 'New question',
          })
        ).statusCode,
      ).toBe(404);
      expect((await get(modId, '/admin/scenario-questions')).statusCode).toBe(404);
      // Checked: at least two options, unique ids, values 0..1, a reason.
      for (const bad of [
        { ...question, id, options: question.options.slice(0, 1), reason: 'x x x' },
        { ...question, id, options: [question.options[0], question.options[0]], reason: 'x x x' },
        {
          ...question,
          id,
          options: [{ ...question.options[0], value: 2 }, question.options[1]],
          reason: 'x x x',
        },
        { ...question, id },
      ])
        expect((await send(adminId, 'POST', '/admin/scenario-questions', bad)).statusCode).toBe(
          422,
        );

      expect(
        (
          await send(adminId, 'POST', '/admin/scenario-questions', {
            ...question,
            id,
            reason: 'Founder approved',
          })
        ).statusCode,
      ).toBe(201);
      expect(
        (
          await send(adminId, 'POST', '/admin/scenario-questions', {
            ...question,
            id,
            reason: 'Again',
          })
        ).statusCode,
      ).toBe(409);
      const listed = (await get(adminId, '/admin/scenario-questions'))
        .json()
        .data.find((q: { id: string }) => q.id === id);
      expect(listed).toMatchObject({ ...question, id, answers: 0 });
      // Members see it in the reference data.
      const ref = await pgSystemRepository(db).referenceData('en');
      expect(ref.scenarioQuestions.map((q) => q.id)).toContain(id);

      // A member answers "no": that option cannot be removed, but the question can be turned off.
      const member = await account('Scenario Answerer');
      await sql`insert into public.scenario_answers (user_id, question_id, option_id) values (${member}, ${id}, 'no')`.execute(
        db,
      );
      const withoutNo = { ...question, options: question.options.slice(0, 2), reason: 'Drop no' };
      expect(
        (await send(adminId, 'PUT', `/admin/scenario-questions/${id}`, withoutNo)).statusCode,
      ).toBe(409);
      const off = {
        ...question,
        isActive: false,
        promptEn: 'A friend asks to stay a week?',
        reason: 'Pause it',
      };
      expect((await send(adminId, 'PUT', `/admin/scenario-questions/${id}`, off)).statusCode).toBe(
        204,
      );
      expect(
        (await send(adminId, 'PUT', '/admin/scenario-questions/no_such_question', off)).statusCode,
      ).toBe(404);
      const after = (await get(adminId, '/admin/scenario-questions'))
        .json()
        .data.find((q: { id: string }) => q.id === id);
      expect(after).toMatchObject({
        isActive: false,
        promptEn: 'A friend asks to stay a week?',
        answers: 1,
      });
      const audit = await sql<{ action: string; reason: string }>`
        select action, metadata ->> 'reason' as reason from private.audit_log
         where target_type = 'scenario_question' and target_id = ${id} order by created_at`.execute(
        db,
      );
      expect(audit.rows).toEqual([
        { action: 'admin.scenario.create', reason: 'Founder approved' },
        { action: 'admin.scenario.update', reason: 'Pause it' },
      ]);
    } finally {
      await sql`delete from public.scenario_answers where question_id = ${id}`.execute(db);
      await sql`delete from ref.scenario_questions where id = ${id}`.execute(db);
    }
  });

  it('support gives a member who lost their number a new one: sessions end, audited, no number logged (FR-AUTH-03)', async () => {
    const member = await account('Lost Phone');
    const other = await account('Other');
    await sql`insert into auth.sessions (id, user_id) values (${randomUUID()}, ${member}), (${randomUUID()}, ${member})`.execute(
      db,
    );
    const newPhone = `+9197${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const change = (who: string, body: object, target = member) =>
      post(who, `/admin/users/${target}/phone`, body);
    const reason = 'Lost phone; identity checked on a video call';

    // Admins only; moderators and members see nothing.
    expect((await change(modId, { newPhone, reason })).statusCode).toBe(404);
    expect((await change(member, { newPhone, reason })).statusCode).toBe(404);
    // Their own number, another account's number, a malformed one, no reason.
    expect(
      (await change(adminId, { newPhone: `+${phones.get(member)}`, reason })).json().code,
    ).toBe('auth.phone_same');
    expect((await change(adminId, { newPhone: `+${phones.get(other)}`, reason })).json().code).toBe(
      'auth.phone_in_use',
    );
    expect((await change(adminId, { newPhone: '9812345678', reason })).statusCode).toBe(422);
    expect((await change(adminId, { newPhone, reason: '' })).statusCode).toBe(422);
    expect((await change(adminId, { newPhone, reason }, randomUUID())).statusCode).toBe(404);

    const res = await change(adminId, { newPhone, reason });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionsEnded: 2 });
    const user = await sql<{ phone: string; confirmed: boolean; sessions: number }>`
      select phone, phone_confirmed_at is not null as confirmed,
             (select count(*)::int from auth.sessions where user_id = ${member}) as sessions
        from auth.users where id = ${member}`.execute(db);
    expect(user.rows[0]).toEqual({ phone: newPhone.slice(1), confirmed: true, sessions: 0 });
    const audit = await sql<{ metadata: Record<string, unknown> }>`
      select metadata from private.audit_log
       where action = 'admin.phone.change' and target_id = ${member}`.execute(db);
    expect(audit.rows[0]!.metadata).toEqual({ reason, sessionsEnded: 2 });
    expect(JSON.stringify(audit.rows)).not.toContain(newPhone.slice(3));
  });
});

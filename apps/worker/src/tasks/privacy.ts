/**
 * Privacy jobs and retention (T6.5; FR-PRIV-01, 02; NFR-PRIV-03; docs/04 §12):
 *
 * - `export.build` (job): the member's data as JSON (what Flatrimony holds about them: their
 *   profile, answers, photos, listings, swipes, matches, the messages they sent, meet-ups they
 *   planned, reports and blocks they made, trusted contacts by name, safety sessions, settings),
 *   plus copies of their profile and listing photos, into the `data-exports` bucket. Never in an
 *   export: other members' messages, encrypted numbers and addresses, token or device hashes, push
 *   tokens. The member is notified; the files are kept 7 days.
 * - `account.purge` (job, 30 days after the deletion request): their storage objects go, the audit
 *   log notes the purge, then the auth user is deleted and everything of theirs cascades. Ban
 *   records (hashes) and the audit log stay (docs/04 §12).
 * - Daily: exports past their 7 days are deleted; passed swipes older than 90 days go.
 * - Every tick: deck caches older than 24 hours go.
 *
 * Logs carry ids and counts only.
 */
import { sql } from 'kysely';
import { z } from 'zod';
import { EXPORT_LIMITS } from '@flatrimony/shared';
import type { Database } from '../db.js';
import { defineJob, type Task } from '../runner.js';
import type { ObjectStore } from '../storage.js';

export const EXPORT_BUCKET = 'data-exports';
export const EXPORT_KIND = 'export.build';
export const PURGE_KIND = 'account.purge';

/** One section of the export: a table's rows for the member, minus what must never leave. */
type Section = { name: string; from: string; where: string; drop?: string[] };

const SECTIONS: Section[] = [
  { name: 'profile', from: 'public.profiles', where: 'id = $1' },
  { name: 'preferences', from: 'public.preferences', where: 'user_id = $1' },
  { name: 'preferenceAreas', from: 'public.preference_areas', where: 'user_id = $1' },
  { name: 'lifestyle', from: 'public.lifestyle', where: 'user_id = $1' },
  { name: 'lifestyleImportance', from: 'public.lifestyle_importance', where: 'user_id = $1' },
  { name: 'scenarioAnswers', from: 'public.scenario_answers', where: 'user_id = $1' },
  { name: 'anchors', from: 'public.anchors', where: 'user_id = $1', drop: ['location'] },
  { name: 'consents', from: 'public.consents', where: 'user_id = $1' },
  {
    name: 'verifications',
    from: 'public.verifications',
    where: 'user_id = $1',
    drop: ['provider_ref', 'token_hash', 'email_hash'],
  },
  { name: 'photos', from: 'public.profile_photos', where: 'user_id = $1', drop: ['phash'] },
  {
    name: 'listings',
    from: 'public.listings',
    where: 'owner_id = $1',
    drop: ['address_enc', 'location_exact', 'location_approx'],
  },
  { name: 'swipes', from: 'public.swipes', where: 'swiper_id = $1' },
  {
    name: 'matches',
    from: 'public.matches',
    where: '$1 in (user_a, user_b)',
    drop: ['breakdown'],
  },
  {
    name: 'messagesSent',
    from: 'public.messages',
    where: 'sender_id = $1',
    drop: ['client_id', 'is_flagged'],
  },
  {
    name: 'meetupsProposed',
    from: 'public.meetups',
    where: 'proposed_by = $1',
    drop: ['place_location'],
  },
  {
    name: 'reportsMade',
    from: 'public.reports',
    where: 'reporter_id = $1',
    drop: ['resolver_id', 'resolution_note', 'action', 'target_user_id'],
  },
  { name: 'blocks', from: 'public.blocks', where: 'blocker_id = $1' },
  {
    name: 'trustedContacts',
    from: 'public.trusted_contacts',
    where: 'user_id = $1',
    drop: ['phone_enc'],
  },
  {
    name: 'safetySessions',
    from: 'public.safety_sessions',
    where: 'user_id = $1',
    drop: ['share_token_hash'],
  },
  { name: 'notifications', from: 'public.notifications', where: 'user_id = $1' },
  { name: 'notificationSettings', from: 'public.notification_settings', where: 'user_id = $1' },
  {
    name: 'devices',
    from: 'public.devices',
    where: 'user_id = $1',
    drop: ['device_hash', 'push_token', 'integrity_verdict'],
  },
];

/** The member's data, section by section (no other member's personal data). */
export async function exportData(db: Database, userId: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const s of SECTIONS) {
    const drop = s.drop?.length ? sql` - ${sql.val(s.drop)}::text[]` : sql``;
    const { rows } = await sql<{ data: unknown[] }>`
      select coalesce(jsonb_agg(to_jsonb(t)${drop}), '[]'::jsonb) as data
        from ${sql.raw(s.from)} t
       where ${sql.raw(s.where.replace('$1', `'${userId}'::uuid`))}`.execute(db);
    out[s.name] = rows[0]?.data ?? [];
  }
  return out;
}

/** The member's photos: profile photos and their listings' photos (videos stay out: too big). */
async function photoKeys(db: Database, userId: string) {
  const { rows } = await sql<{ bucket: string; key: string }>`
    select 'profile-photos' as bucket, storage_path as key from public.profile_photos where user_id = ${userId}
    union all
    select m.storage_bucket, m.storage_key from public.listing_media m
      join public.listings l on l.id = m.listing_id
     where l.owner_id = ${userId} and m.storage_bucket = 'listing-photos'`.execute(db);
  return rows;
}

export function exportJob(store: ObjectStore, now: () => number = Date.now) {
  return defineJob({
    payload: z.object({ exportId: z.uuid() }),
    async run({ exportId }, { db, log }) {
      const row = await db
        .selectFrom('private.data_exports')
        .select(['user_id', 'status'])
        .where('id', '=', exportId)
        .executeTakeFirst();
      if (!row || row.status !== 'pending') return;
      const userId = row.user_id;
      const folder = `${userId}/${exportId}`;
      const files: { path: string; kind: 'data' | 'photo' }[] = [];

      const data = await exportData(db, userId);
      const json = Buffer.from(
        JSON.stringify(
          { exportedAt: new Date(now()).toISOString(), format: 'flatrimony-export-v1', ...data },
          null,
          2,
        ),
        'utf8',
      );
      await store.upload(EXPORT_BUCKET, `${folder}/data.json`, json, 'application/json');
      files.push({ path: `${folder}/data.json`, kind: 'data' });

      let n = 0;
      for (const p of await photoKeys(db, userId)) {
        const bytes = await store.download(p.bucket, p.key);
        if (!bytes) continue;
        n += 1;
        const ext = p.key.endsWith('.jpg') || p.key.endsWith('.jpeg') ? 'jpg' : 'webp';
        const path = `${folder}/photo-${n}.${ext}`;
        await store.upload(EXPORT_BUCKET, path, bytes, ext === 'jpg' ? 'image/jpeg' : 'image/webp');
        files.push({ path, kind: 'photo' });
      }

      await db.transaction().execute(async (tx) => {
        const done = await sql`
          update private.data_exports
             set status = 'ready', files = ${JSON.stringify(files)}::jsonb, ready_at = now(),
                 expires_at = now() + make_interval(days => ${EXPORT_LIMITS.keepDays}::int)
           where id = ${exportId} and status = 'pending'`.execute(tx);
        if (Number(done.numAffectedRows ?? 0) === 0) return;
        await tx
          .insertInto('notifications')
          .values({
            user_id: userId,
            type: 'account.export_ready',
            title_key: 'notifications.account.exportReady',
            params: JSON.stringify({ exportId }),
            deep_link: 'flatrimony://privacy',
          })
          .execute();
      });
      log.info('data export ready', { exportId, files: files.length });
    },
  });
}

export function purgeJob(store: ObjectStore) {
  return defineJob({
    payload: z.object({ userId: z.uuid() }),
    async run({ userId }, { db, log }) {
      const p = await db
        .selectFrom('profiles')
        .select('deleted_at')
        .where('id', '=', userId)
        .executeTakeFirst();
      // Restored by support (or already gone): nothing to do.
      if (!p?.deleted_at) return;

      // Storage first: a failure here retries the whole job, with the account still in place.
      const { rows: listings } = await sql<{ id: string }>`
        select id from public.listings where owner_id = ${userId}`.execute(db);
      const { rows: media } = await sql<{ bucket: string; key: string }>`
        select m.storage_bucket as bucket, m.storage_key as key from public.listing_media m
          join public.listings l on l.id = m.listing_id where l.owner_id = ${userId}`.execute(db);
      let objects = 0;
      const gone = async (bucket: string, keys: string[]) => {
        if (keys.length === 0) return;
        await store.remove(bucket, keys);
        objects += keys.length;
      };
      await gone('profile-photos', await store.list('profile-photos', userId));
      for (const l of listings)
        await gone('listing-photos', await store.list('listing-photos', l.id));
      const byBucket = new Map<string, string[]>();
      for (const m of media) byBucket.set(m.bucket, [...(byBucket.get(m.bucket) ?? []), m.key]);
      for (const [bucket, keys] of byBucket)
        if (bucket !== 'listing-photos') await gone(bucket, keys);
      await gone(EXPORT_BUCKET, await store.list(EXPORT_BUCKET, userId));

      await db.transaction().execute(async (tx) => {
        await tx
          .insertInto('private.audit_log')
          .values({
            actor_id: null,
            actor_role: 'system',
            action: 'account.purged',
            target_type: 'user',
            target_id: userId,
          })
          .execute();
        // The auth user goes; the profile and everything of theirs cascade.
        await sql`delete from auth.users where id = ${userId}`.execute(tx);
      });
      log.info('account purged', { objects });
    },
  });
}

export function exportExpiry(store: ObjectStore, batch = 200): Task {
  return {
    name: 'exports.expire',
    async run({ db }) {
      const { rows } = await sql<{ id: string; files: { path: string }[] }>`
        select id, files from private.data_exports
         where status = 'ready' and expires_at <= now()
         order by expires_at limit ${batch}`.execute(db);
      for (const r of rows) {
        await store.remove(
          EXPORT_BUCKET,
          r.files.map((f) => f.path),
        );
        await sql`update private.data_exports set status = 'expired', files = '[]'::jsonb
                   where id = ${r.id} and status = 'ready'`.execute(db);
      }
      return { expired: rows.length };
    },
  };
}

/** Passed swipes older than 90 days (docs/04 §12): the card can come back after 30 anyway. */
export function swipeRetention(): Task {
  return {
    name: 'swipes.purge',
    async run({ db }) {
      const r = await sql`delete from public.swipes
                           where action = 'pass' and created_at < now() - interval '90 days'`.execute(
        db,
      );
      return { swipes: Number(r.numAffectedRows ?? 0) };
    },
  };
}

/** Deck caches older than 24 hours (docs/04 §12): rebuilt on the next deck request. */
export function deckCacheRetention(): Task {
  return {
    name: 'deck_cache.purge',
    async run({ db }: { db: Database }) {
      const r = await sql`delete from public.deck_cache
                           where computed_at < now() - interval '24 hours'`.execute(db);
      return { decks: Number(r.numAffectedRows ?? 0) };
    },
  };
}

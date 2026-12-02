/**
 * The page a trusted contact opens (T5.6; FR-SAFE-02, 03; docs/06 §8.11), against the real local
 * API: the member's first name, the last location with a map link, the meet-up, 112, in English
 * and Hindi; once sharing ends (or for a made-up link) it says the link has ended. The token is
 * the link's fragment (never sent to a server). Not indexed, no referrer, nothing serious for axe.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import pg from 'pg';
import { messages } from '@flatrimony/i18n';

const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const made: string[] = [];

async function query(text: string, values: unknown[] = [], replica = false) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    if (!replica) return await client.query(text, values);
    await client.query('begin');
    await client.query('set local session_replication_role = replica');
    const r = await client.query(text, values);
    await client.query('commit');
    return r;
  } finally {
    await client.end();
  }
}

/** A member sharing their location (an SOS when `sos`), with one point; returns the link's token. */
async function sharing(name: string, sos = false): Promise<{ token: string; sessionId: string }> {
  const id = randomUUID();
  made.push(id);
  await query(
    `insert into auth.users (id, aud, role) values ($1, 'authenticated', 'authenticated')`,
    [id],
    true,
  );
  await query(
    `insert into public.profiles (id, display_name, intent) values ($1, $2, 'need_room')`,
    [id, name],
    true,
  );
  const token = randomBytes(32).toString('base64url');
  const sessionId = randomUUID();
  await query(
    `insert into public.safety_sessions (id, user_id, type, share_token_hash, expires_at)
     values ($1, $2, $3::public.safety_session_type, $4, now() + interval '2 hours')`,
    [sessionId, id, sos ? 'sos' : 'visit', createHash('sha256').update(token).digest()],
  );
  await query(
    `insert into private.safety_location_points (session_id, recorded_at, location, accuracy_m)
     values ($1, now(), extensions.st_point(77.0891, 28.4951)::extensions.geography, 12)`,
    [sessionId],
  );
  return { token, sessionId };
}

test.afterAll(async () => {
  await query('delete from auth.users where id = any($1::uuid[])', [made]);
});

for (const locale of ['en', 'hi'] as const) {
  const m = messages[locale].safety;
  test(`${locale}: a live link shows the name, the map link and 112`, async ({ page }) => {
    const { token } = await sharing('Meera');
    const res = await page.goto(`/${locale}/s#${token}`);
    expect(res?.status()).toBe(200);
    expect(res?.headers()['referrer-policy']).toBe('no-referrer');
    expect(res?.headers()['cache-control']).toContain('no-store');
    expect(res?.headers()['x-robots-tag']).toContain('noindex');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      m.page.title.replace('{name}', 'Meera'),
    );
    const map = page.getByRole('link', { name: m.page.openMap });
    await expect(map).toHaveAttribute('href', /query=28\.495100,77\.089100$/);
    await expect(map).toHaveAttribute('rel', /noreferrer/);
    await expect(page.getByRole('link', { name: m.sos.call })).toHaveAttribute('href', 'tel:112');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  });

  test(`${locale}: an ended or made-up link says it has ended`, async ({ page }) => {
    const { token, sessionId } = await sharing('Kavya', true);
    await page.goto(`/${locale}/s#${token}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      m.page.sosTitle.replace('{name}', 'Kavya'),
    );
    await query(`delete from private.safety_location_points where session_id = $1`, [sessionId]);
    await query(`update public.safety_sessions set ended_at = now() where id = $1`, [sessionId]);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(m.page.ended);
    await expect(page.getByRole('link', { name: m.sos.call })).toBeVisible();
    await page.goto(`/${locale}/s#${randomBytes(32).toString('base64url')}`);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(m.page.ended);
    await page.goto(`/${locale}/s#not-a-token`);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(m.page.ended);
  });
}

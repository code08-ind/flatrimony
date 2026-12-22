/**
 * A statement past its time limit (migration 0068) is a plain 500 without internals, and the
 * connection keeps working. Skipped without DATABASE_URL.
 */
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadEnv } from '../../src/env.js';
import { createDatabase } from '../../src/lib/db.js';

const url = process.env.DATABASE_URL;

describe.skipIf(!url)('statement time limit (Postgres)', () => {
  it('stops a slow statement, answers 500 and carries on', async () => {
    const db = createDatabase(url!, { max: 1 });
    const limit = await sql<{ statement_timeout: string }>`show statement_timeout`.execute(db);
    expect(limit.rows[0]!.statement_timeout).toBe('15s');

    const app = await buildApp({ env: loadEnv({ NODE_ENV: 'test' }) });
    app.get('/test/slow', async () =>
      db.transaction().execute(async (tx) => {
        await sql`set local statement_timeout = '50ms'`.execute(tx);
        await sql`select pg_sleep(5)`.execute(tx);
      }),
    );
    const res = await app.inject({ method: 'GET', url: '/test/slow' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ code: 'internal' });
    expect(res.body).not.toContain('statement');
    expect((await sql<{ one: number }>`select 1 as one`.execute(db)).rows).toEqual([{ one: 1 }]);
    await app.close();
    await db.destroy();
  });
});

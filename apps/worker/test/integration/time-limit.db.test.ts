/**
 * How long a statement may run: 15 seconds for the role the API signs in as (migration 0068), five
 * minutes for the worker, which says so when it connects. Skipped without DATABASE_URL.
 */
import { sql } from 'kysely';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db.js';
import { JOB_TIMEOUT_MS } from '../../src/runner.js';

const URL = process.env.DATABASE_URL;

describe.skipIf(!URL)('statement time limits (Postgres)', () => {
  it('the role has 15 seconds, the worker as long as a job may run', async () => {
    const plain = new pg.Client({ connectionString: URL! });
    await plain.connect();
    const role = await plain.query('show statement_timeout');
    await plain.end();
    expect(role.rows[0]).toEqual({ statement_timeout: '15s' });

    const db = createDatabase(URL!);
    const { rows } = await sql<{ ms: number }>`
      select setting::int as ms from pg_settings where name = 'statement_timeout'`.execute(db);
    await db.destroy();
    expect(rows[0]!.ms).toBe(JOB_TIMEOUT_MS);
  });
});

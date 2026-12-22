/** Kysely over node-postgres, like the API (apps/api/src/lib/db.ts), with a small pool. */
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from '@flatrimony/db-types';

export type Database = Kysely<DB>;

// Keep DATE columns as 'YYYY-MM-DD' strings (same as the API and the generated types).
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value);

/**
 * As long as a job may run (JOB_TIMEOUT_MS in runner.ts). Said when connecting, so it replaces the
 * 15 seconds of the database role (migration 0068), which are for the API. Needs the direct
 * connection the worker uses: the transaction pooler does not keep a client's own limit.
 */
export const STATEMENT_TIMEOUT_MS = 5 * 60_000;

export function createDatabase(url: string, opts: { max?: number } = {}): Database {
  const pool = new pg.Pool({
    connectionString: url,
    max: opts.max ?? 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'flatrimony-worker',
    statement_timeout: STATEMENT_TIMEOUT_MS,
  });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

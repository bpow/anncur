import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.js';

export * from './schema.js';
export { migrate, listMigrations } from './migrate.js';

/**
 * How long a query waits for a connection before it fails. Without a limit,
 * transactions that each need a second connection wait for one another for
 * good, and every later request waits behind them.
 */
const CONNECTION_TIMEOUT_MS = 30_000;

export function createDb(connectionString: string): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS }),
    }),
  });
}

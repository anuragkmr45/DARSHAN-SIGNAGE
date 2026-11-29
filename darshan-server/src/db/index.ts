import { drizzle, type NodePgDatabase, type NodePgTransaction } from 'drizzle-orm/node-postgres';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { Pool, type PoolConfig } from 'pg';
import { config as appConfig } from '@/config';
import { assertTestRuntimeDatabase } from './test-database-safety.js';
import { observeDatabaseConnectionErrors } from './connection-errors.js';
import { createLogger } from '@/utils/logger';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;
export type DatabaseTransaction = NodePgTransaction<
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>;
export type DbExecutor = Database | DatabaseTransaction;

let db: Database | null = null;
let pool: Pool | null = null;
const databaseShutdownHooks = new Map<string, () => Promise<void> | void>();

/**
 * Builds the only PostgreSQL pool configuration used by production runtime
 * code.  TLS is explicit instead of relying on URL query strings or ambient
 * libpq variables, so a supplied CA always verifies the database identity.
 */
export function createDatabasePoolConfig(input: {
  connectionString: string;
  tlsEnabled: boolean;
  caCertPath?: string;
}): PoolConfig {
  if (!input.tlsEnabled) return { connectionString: input.connectionString };
  if (!input.caCertPath) {
    throw new Error('DATABASE_CA_CERT_PATH is required when DATABASE_TLS_ENABLED=true');
  }

  let ca: Buffer;
  try {
    ca = readFileSync(input.caCertPath);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read DATABASE_CA_CERT_PATH ${input.caCertPath}: ${detail}`);
  }

  return {
    connectionString: input.connectionString,
    ssl: {
      ca,
      rejectUnauthorized: true,
    },
  };
}

export async function initializeDatabase(): Promise<void> {
  if (db) return;

  const connectionString = appConfig.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is not set');
  }
  assertTestRuntimeDatabase(appConfig.NODE_ENV, connectionString);

  pool = new Pool(createDatabasePoolConfig({
    connectionString,
    tlsEnabled: appConfig.DATABASE_TLS_ENABLED,
    caCertPath: appConfig.DATABASE_CA_CERT_PATH,
  }));

  observeDatabaseConnectionErrors(pool, failure => {
    createLogger('database').error(failure, 'PostgreSQL connection lost; affected work must fail and release its client');
  });

  db = drizzle(pool, { schema });
}

export function getDatabase(): Database {
  if (!db) {
    throw new Error('Database not initialized. Call initializeDatabase() first.');
  }
  return db;
}

export function getDatabasePool() {
  return pool;
}

/** Read-only process-local pool counts. No client acquisition or connection data. */
export function getDatabasePoolMetrics() {
  if (!pool) return null;
  const counts = { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
  return Object.values(counts).every(value => Number.isSafeInteger(value) && value >= 0) ? counts : null;
}

/**
 * Register a process-local background task that must stop using the current
 * pool before it is closed. Hooks are keyed so module reloading and repeated
 * server creation replace stale registrations instead of accumulating them.
 */
export function registerDatabaseShutdownHook(name: string, hook: () => Promise<void> | void): void {
  if (!name.trim()) {
    throw new Error('Database shutdown hook name is required');
  }
  databaseShutdownHooks.set(name, hook);
}

export { schema };

export async function closeDatabase() {
  try {
    for (const hook of databaseShutdownHooks.values()) {
      await hook();
    }
  } finally {
    await pool?.end();
    pool = null;
    db = null;
  }
}

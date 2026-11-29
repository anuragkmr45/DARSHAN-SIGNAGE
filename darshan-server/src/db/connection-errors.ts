import type { Pool, PoolClient } from 'pg';

export interface DatabaseConnectionFailure {
  source: 'client' | 'pool';
  code: string | null;
}
const observedPools = new WeakSet<Pool>();

/**
 * pg-pool observes idle clients, and pool.query observes its current query.
 * A borrowed client can also fail between queries (for example while a
 * transaction callback awaits other work). Keep an owned error listener for
 * that client's lifetime so the event cannot terminate the process.
 *
 * This does not retry or release a borrowed client: its transaction/query still
 * rejects, and its owner must release it in finally. pg removes non-queryable
 * clients on release. Never report the raw error: pg attaches the entire
 * credential-bearing client to some pool errors.
 */
export function observeDatabaseConnectionErrors(
  pool: Pool,
  report: (failure: DatabaseConnectionFailure) => void,
): void {
  if (observedPools.has(pool)) return;
  observedPools.add(pool);
  const reportError = (source: DatabaseConnectionFailure['source'], error: unknown) => {
    const rawCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    const code = typeof rawCode === 'string' && /^[A-Z0-9_]{2,32}$/.test(rawCode) ? rawCode : null;
    report({ source, code });
  };
  pool.on('error', error => reportError('pool', error));
  pool.on('connect', (client: PoolClient) => {
    client.on('error', error => reportError('client', error));
  });
}

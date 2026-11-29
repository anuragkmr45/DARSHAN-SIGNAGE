/** Opt-in real-PG crash probe. Parent owns the isolated schema and exact backend PID. */
import { sql } from 'drizzle-orm';
import { initializeDatabase, getDatabase, getDatabasePool, closeDatabase } from '../../src/db/index.js';

const schema = process.env.CONNECTION_ERROR_TEST_SCHEMA ?? '';
if (!/^connection_error_[a-f0-9]{16}$/.test(schema)) throw new Error('Owned schema required');
let resume!: () => void;
const resumed = new Promise<void>(resolve => { resume = resolve; });
process.on('message', message => { if (message === 'continue') resume(); });
await initializeDatabase();
const pool = getDatabasePool()!;
pool.once('connect', client => client.once('end', () => process.send?.({ kind: 'client-ended' })));
let rejected = false;
try {
  await getDatabase().transaction(async tx => {
    await tx.execute(sql.raw(`insert into "${schema}".probe values (1)`));
    const pid = await tx.execute(sql`select pg_backend_pid() as pid`);
    process.send?.({ kind: 'borrowed', pid: pid.rows[0]!.pid });
    // Deliberately no query in flight: this is the gap pool.query's temporary
    // Client error handler cannot protect in a borrowed Drizzle transaction.
    await resumed;
    await tx.execute(sql`select 1`);
  });
} catch {
  rejected = true;
}
const fresh = await pool.query('select 1 as ok');
const retained = await pool.query(`select count(*)::int as count from "${schema}".probe`);
process.send?.({ kind: 'result', rejected, fresh: fresh.rows[0].ok === 1,
  committed: retained.rows[0].count, total: pool.totalCount, idle: pool.idleCount });
await closeDatabase();
process.disconnect?.();

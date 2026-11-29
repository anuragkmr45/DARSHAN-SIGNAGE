import { EventEmitter } from 'node:events';
import { observeDatabaseConnectionErrors } from './connection-errors.js';
import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

describe('owned database connection error observation', () => {
  it('observes pool and borrowed-client failures once without exposing errors or credentials', () => {
    const pool = new EventEmitter();
    const client = new EventEmitter();
    const reports: unknown[] = [];
    const report = (value: unknown) => reports.push(value);
    observeDatabaseConnectionErrors(pool as Pool, report);
    observeDatabaseConnectionErrors(pool as Pool, report);
    pool.emit('connect', client);
    client.emit('error', Object.assign(new Error('connection detail must stay private'), {
      code: '57P01', client: { password: 'sensitive-test-value' },
    }));
    pool.emit('error', { code: 'ECONNRESET', connectionString: 'sensitive-test-value' });
    client.emit('error', { code: 'not a safe code or connection string' });
    expect(reports).toEqual([
      { source: 'client', code: '57P01' },
      { source: 'pool', code: 'ECONNRESET' },
      { source: 'client', code: null },
    ]);
    expect(client.listenerCount('error')).toBe(1);
    expect(pool.listenerCount('error')).toBe(1);
  });
});

// Explicitly opt in with an owned *_test database. Never terminate arbitrary
// application connections, even when a caller supplies a production URL.
describe.runIf(process.env.DATABASE_CONNECTION_ERROR_PG_TEST === '1')('owned production database connection failure', () => {
  it('survives termination between transaction queries, rolls back and evicts the dead client', async () => {
    const connectionString = process.env.DATABASE_URL!;
    const url = new URL(connectionString);
    const database = decodeURIComponent(url.pathname.slice(1));
    if (!database.endsWith('_test')) throw new Error('Dedicated test database required');
    const suffix = randomBytes(8).toString('hex');
    const schema = `connection_error_${suffix}`;
    const application = `connection-error-${suffix}`;
    const admin = new Pool({ connectionString, max: 1,
      ...(process.env.DATABASE_TLS_ENABLED === 'true' ? { ssl: {
        ca: readFileSync(process.env.DATABASE_CA_CERT_PATH!), rejectUnauthorized: true,
      } } : {}),
    });
    let child: ChildProcess | undefined;
    const messages: any[] = [];
    let exit: number | null | undefined;
    let unhandledClientError = false;
    async function message(kind: string) {
      const deadline = Date.now() + 8000;
      while (!messages.some(value => value.kind === kind)) {
        if (exit !== undefined) throw new Error(`Probe exited before ${kind}: code=${exit}, unhandledClientError=${unhandledClientError}`);
        if (Date.now() >= deadline) throw new Error(`Probe did not reach ${kind}`);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return messages.find(value => value.kind === kind);
    }
    try {
      await admin.query(`create schema "${schema}"`);
      await admin.query(`create table "${schema}".probe(id integer primary key)`);
      url.searchParams.set('application_name', application);
      child = fork(fileURLToPath(new URL('../../test/fixtures/database-connection-error-child.ts', import.meta.url)), [], {
        execArgv: ['--import', 'tsx'], silent: true,
        env: { ...process.env, DATABASE_URL: url.href, CONNECTION_ERROR_TEST_SCHEMA: schema,
          NODE_ENV: 'test', LOG_LEVEL: 'error' },
      });
      child.on('message', value => messages.push(value));
      child.on('exit', code => { exit = code; });
      child.stdout!.resume();
      child.stderr!.on('data', chunk => {
        if (/Unhandled 'error' event|Emitted 'error' event on Client instance/.test(String(chunk))) unhandledClientError = true;
      });
      const borrowed = await message('borrowed');
      expect(Number.isInteger(borrowed.pid)).toBe(true);
      const owned = await admin.query('select datname, application_name, state from pg_stat_activity where pid=$1', [borrowed.pid]);
      expect(owned.rows).toEqual([{ datname: database, application_name: application, state: 'idle in transaction' }]);
      const termination = await admin.query('select pg_terminate_backend(pid) as terminated from pg_stat_activity where pid=$1 and datname=$2 and application_name=$3', [borrowed.pid, database, application]);
      expect(termination.rows).toEqual([{ terminated: true }]);
      await message('client-ended');
      child.send('continue');
      expect(await message('result')).toEqual({ kind: 'result', rejected: true, fresh: true, committed: 0, total: 1, idle: 1 });
      const deadline = Date.now() + 3000;
      while (exit === undefined && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      expect(exit).toBe(0);
      expect(unhandledClientError).toBe(false);
      expect((await admin.query('select count(*)::int as count from pg_stat_activity where pid=$1', [borrowed.pid])).rows[0].count).toBe(0);
    } finally {
      if (child && exit === undefined) { child.kill('SIGKILL'); await new Promise(resolve => child!.once('exit', resolve)); }
      await admin.query(`drop schema if exists "${schema}" cascade`);
      await admin.end();
    }
  }, 20000);
});

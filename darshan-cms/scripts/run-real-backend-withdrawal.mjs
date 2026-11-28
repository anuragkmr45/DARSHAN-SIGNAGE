import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { createRequire } from 'node:module';

const cms = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = path.resolve(cms, '../darshan-server');
const require = createRequire(path.join(server, 'package.json'));
const { Pool } = require('pg');
const ownedDb = `darshan_cms_real_${randomBytes(6).toString('hex')}_test`;
const databaseUrl = `postgresql://fixture:fixture@127.0.0.1:32769/${ownedDb}`;
const temp = await mkdtemp(path.join(tmpdir(), 'darshan-cms-real-'));
const children = [];
const port = () => new Promise(resolve => { const socket = net.createServer(); socket.listen(0, '127.0.0.1', () => { const value = socket.address().port; socket.close(() => resolve(value)); }); });
const apiPort = await port(), cmsPort = await port();
const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...(process.env.E2E_BROWSER_CHANNEL ? { E2E_BROWSER_CHANNEL: process.env.E2E_BROWSER_CHANNEL } : {}),
  NODE_ENV: 'test', DOTENV_CONFIG_PATH: '/dev/null', DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl,
  JWT_SECRET: 'owned-real-backend-browser-test-secret-2026', MINIO_ACCESS_KEY: 'fixture', MINIO_SECRET_KEY: 'fixture',
  DARSHAN_PLAYBACK_AUTHORITY_FILE: '', RATE_LIMIT_ENABLED: 'false', LOG_LEVEL: 'warn',
  CORS_ORIGINS: `http://127.0.0.1:${cmsPort}`, PORT: String(apiPort),
  CMS_REAL_FIXTURE: path.join(temp, 'fixture.json'), CMS_REAL_API: `http://127.0.0.1:${apiPort}`, E2E_BASE_URL: `http://127.0.0.1:${cmsPort}` };
const launch = (args, cwd, name) => {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; process.stdout.write(`[${name}] ${data}`); });
  child.done = new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${name} exited ${code}\n${output.slice(-3000)}`))); });
  child.done.catch(() => {});
  return child;
};
const until = async predicate => { const deadline = Date.now() + 90_000; while (Date.now() < deadline) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 200)); } throw new Error('Local fixture readiness timed out'); };
let exit = 0;
try {
  await launch([path.join(server, 'node_modules/tsx/dist/cli.mjs'), 'scripts/test-database.ts', 'reset'], server, 'migrations').done;
  launch([path.join(server, 'node_modules/tsx/dist/cli.mjs'), '--tsconfig', path.join(server, 'tsconfig.json'), path.join(cms, 'scripts/real-backend-fixture.ts')], server, 'api');
  await until(async () => { try { return Boolean(JSON.parse(await readFile(env.CMS_REAL_FIXTURE, 'utf8')).token); } catch { return false; } });
  launch([path.join(cms, 'node_modules/vite/bin/vite.js'), '--config', 'scripts/real-backend-vite.config.ts', '--host', '127.0.0.1', '--port', String(cmsPort), '--strictPort'], cms, 'cms');
  await until(async () => { try { return (await fetch(env.E2E_BASE_URL)).ok; } catch { return false; } });
  await launch([path.join(cms, 'node_modules/@playwright/test/cli.js'), 'test', 'tests/real-backend-withdrawal.e2e.spec.ts', '--workers=1'], cms, 'browser').done;
  await writeFile(path.join(temp, 'result.json'), JSON.stringify({ result: 'passed', database: ownedDb, profile: 'authority-disabled; real withdrawal ledger, JWT/session, REST, SPA' }, null, 2));
} catch (error) { exit = 1; console.error(error); }
finally {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  await Promise.allSettled(children.map(child => child.done));
  const admin = new Pool({ connectionString: 'postgresql://fixture:fixture@127.0.0.1:32769/postgres' });
  try { await admin.query(`DROP DATABASE IF EXISTS "${ownedDb}" WITH (FORCE)`); } finally { await admin.end(); }
  console.log(JSON.stringify({ result: exit ? 'failed' : 'passed', database: ownedDb, databaseDropped: true, artifactDirectory: temp }));
  // Never retain the minted JWT in artifacts.
  await rm(env.CMS_REAL_FIXTURE, { force: true });
}
process.exitCode = exit;

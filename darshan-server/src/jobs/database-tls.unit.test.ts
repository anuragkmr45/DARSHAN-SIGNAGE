import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const state = vi.hoisted(() => ({
  options: [] as Record<string, unknown>[], starts: 0,
  config: { NODE_ENV: 'test', LOG_LEVEL: 'error', JWT_EXPIRY: 3600, PASSWORD_MIN_LENGTH: 12,
    DATABASE_URL: 'postgresql://owned_fixture:fixture@127.0.0.1:1/owned_jobs_test',
    DATABASE_TLS_ENABLED: true, DATABASE_CA_CERT_PATH: undefined as string | undefined,
    PG_BOSS_SCHEMA: 'owned_jobs', FFMPEG_PATH: '/offline/ffmpeg' },
}));
vi.mock('@/config', () => ({ config: state.config }));
vi.mock('@/utils/runtime-dependencies', () => ({
  getResolvedFfmpegPath: () => '/offline/ffmpeg', getLibreOfficeExecutable: () => '/offline/soffice',
}));
vi.mock('pg-boss', () => ({ default: class {
  constructor(options: Record<string, unknown>) { state.options.push(options); }
  on() { return this; }
  async start() { state.starts++; }
} }));
let root: string;
beforeEach(() => {
  vi.resetModules(); state.options.length = 0; state.starts = 0;
  root = mkdtempSync(join(tmpdir(), 'darshan-jobs-tls-'));
  state.config.DATABASE_CA_CERT_PATH = join(root, 'owned-public-ca.crt');
  // This tests actual CA file loading and constructor configuration, not a handshake.
  writeFileSync(state.config.DATABASE_CA_CERT_PATH, 'owned public CA fixture');
  state.config.DATABASE_TLS_ENABLED = true;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
describe('actual job initializer PostgreSQL transport configuration', () => {
  it('passes protected CA and mandatory certificate verification to pg-boss', async () => {
    const { initializeJobs } = await import('./index');
    await initializeJobs();
    expect(state.options).toHaveLength(1);
    expect(state.options[0]).toMatchObject({ connectionString: state.config.DATABASE_URL,
      schema: 'owned_jobs', ssl: { ca: readFileSync(state.config.DATABASE_CA_CERT_PATH!), rejectUnauthorized: true } });
    expect(state.starts).toBe(1);
    await initializeJobs();
    expect(state.options).toHaveLength(1);
  });
  it('fails before constructing a queue client when required CA is unavailable', async () => {
    state.config.DATABASE_CA_CERT_PATH = join(root, 'missing.crt');
    const { initializeJobs } = await import('./index');
    await expect(initializeJobs()).rejects.toThrow('Unable to read DATABASE_CA_CERT_PATH');
    expect(state.options).toHaveLength(0);
    expect(state.starts).toBe(0);
  });
  it('preserves explicit non-TLS isolated test configurations', async () => {
    state.config.DATABASE_TLS_ENABLED = false;
    state.config.DATABASE_CA_CERT_PATH = undefined;
    const { initializeJobs } = await import('./index');
    await initializeJobs();
    expect(state.options[0]).not.toHaveProperty('ssl');
  });
});

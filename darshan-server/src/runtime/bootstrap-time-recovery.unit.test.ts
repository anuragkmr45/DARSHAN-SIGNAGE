import { beforeEach, afterEach, expect, it, vi } from 'vitest';
const ports = vi.hoisted(() => ({
  assertSite: vi.fn(), wait: vi.fn(), jobs: vi.fn(), clock: vi.fn(),
  local: { schema_version: 1, status: 'healthy', reason: 'HEALTHY', expected_source: 'owned-site', actual_source: 'owned-site', offset_ms: 0, error_bound_ms: 1, sample_age_ms: 0, utc_accuracy: 'site-relative', config_revision: 'owned', retry_after_ms: 5000 },
}));
vi.mock('@/services/site-time-health', () => ({ assertSiteTimeHealthy: ports.assertSite, getSiteTimeHealth: () => ports.local }));
vi.mock('@/runtime/site-time-wait', () => ({ waitForSiteTime: ports.wait }));
vi.mock('@/services/live-authority-epoch', () => ({ initializeLiveAuthorityEpoch: vi.fn() }));
vi.mock('@/utils/runtime-dependencies', () => ({ validateRuntimeDependencies: vi.fn() }));
vi.mock('@/jobs', () => ({ initializeJobs: ports.jobs, registerJobHandlers: vi.fn(), scheduleRecurringJobs: vi.fn(), stopJobs: vi.fn() }));
vi.mock('@/server', () => ({ createServer: vi.fn(async () => ({ listen: vi.fn(), close: vi.fn() })) }));
vi.mock('@/deployment/production-storage', () => ({ ensureProductionStorage: vi.fn() }));
vi.mock('@/runtime/worker-heartbeat', () => ({ startWorkerHeartbeat: vi.fn(), stopWorkerHeartbeat: vi.fn() }));
vi.mock('@/services/live-runtime-worker', () => ({ startLiveRuntimeWorker: vi.fn(), stopLiveRuntimeWorker: vi.fn() }));
vi.mock('@/services/screen-state-refresh', () => ({ clearQueuedScreenStateRefreshes: vi.fn() }));
import * as database from '@/db';
import { startRuntime } from './bootstrap';
import { createServer } from '@/server';
beforeEach(async () => { await database.closeDatabase(); vi.clearAllMocks(); ports.assertSite.mockReturnValue(ports.local); });
afterEach(async () => { vi.restoreAllMocks(); await database.closeDatabase(); });
it('recovers a local time interruption before database initialization without waiting on an uninitialized global database', async () => {
  expect(() => database.getDatabase()).toThrow('Database not initialized');
  const actualInitialize = database.initializeDatabase;
  const initialize = vi.spyOn(database, 'initializeDatabase').mockImplementation(async () => {
    await actualInitialize();
    // Real global DB lifecycle and DB/site agreement probe; only SELECT transport
    // is simulated. No external database connection is opened by this fixture.
    ports.clock.mockImplementation(async () => ({ rows: [{ database_epoch_ms: String(Date.now()) }] }));
    vi.spyOn(database.getDatabase(), 'execute').mockImplementation(ports.clock);
  });
  ports.assertSite.mockImplementationOnce(() => { throw Object.assign(new Error('Controlled local time interruption'), { code: 'TIME_SYNC_REQUIRED' }); });
  ports.wait.mockImplementationOnce(async () => {}).mockImplementationOnce(async (_role, options) => {
    expect(initialize).not.toHaveBeenCalled();
    expect(ports.jobs).not.toHaveBeenCalled();
    expect(createServer).not.toHaveBeenCalled();
    expect((await options.probe()).status).toBe('waiting');
    // Bound the real retry probe assertion rather than hanging on its dependency cycle.
    expect((await options.probe()).status).toBe('healthy');
    expect(initialize).not.toHaveBeenCalled();
  });
  ports.jobs.mockImplementation(async () => { expect(ports.clock).toHaveBeenCalled(); });
  const runtime = await startRuntime('api');
  expect(runtime.fastify).toBeDefined();
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(ports.jobs).toHaveBeenCalledTimes(1);
  expect(ports.wait).toHaveBeenCalledTimes(2);
});
it('keeps database clock agreement gated after initialization and before jobs or the normal server', async () => {
  expect(() => database.getDatabase()).toThrow('Database not initialized');
  let clockHealthy = false;
  const actualInitialize = database.initializeDatabase;
  vi.spyOn(database, 'initializeDatabase').mockImplementation(async () => {
    await actualInitialize();
    ports.clock.mockImplementation(async () => ({ rows: [{ database_epoch_ms: String(Date.now() + (clockHealthy ? 0 : 60000)) }] }));
    vi.spyOn(database.getDatabase(), 'execute').mockImplementation(ports.clock);
  });
  ports.wait.mockImplementationOnce(async () => {}).mockImplementationOnce(async (_role, options) => {
    expect(database.getDatabase()).toBeDefined();
    expect(ports.jobs).not.toHaveBeenCalled();
    expect(createServer).not.toHaveBeenCalled();
    expect((await options.probe()).status).toBe('waiting');
    const stillWaiting = await options.probe();
    expect(stillWaiting.status).toBe('waiting');
    expect(stillWaiting.reason).toBe('DATABASE_TIME_AGREEMENT_UNAVAILABLE');
    expect(ports.jobs).not.toHaveBeenCalled();
    expect(createServer).not.toHaveBeenCalled();
    clockHealthy = true;
    expect((await options.probe()).status).toBe('healthy');
    expect(ports.jobs).not.toHaveBeenCalled();
  });
  const runtime = await startRuntime('api');
  expect(runtime.fastify).toBeDefined();
  expect(ports.jobs).toHaveBeenCalledTimes(1);
});

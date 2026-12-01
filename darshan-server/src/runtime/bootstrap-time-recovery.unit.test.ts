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
it('initializes the real global DB lifecycle without a protected-time or DB clock probe', async () => {
  expect(() => database.getDatabase()).toThrow('Database not initialized');
  const actualInitialize = database.initializeDatabase;
  const initialize = vi.spyOn(database, 'initializeDatabase').mockImplementation(async () => {
    await actualInitialize();
    // Pool construction is real, but no external database connection is opened.
    ports.clock.mockRejectedValue(new Error('Unexpected startup clock query'));
    vi.spyOn(database.getDatabase(), 'execute').mockImplementation(ports.clock);
  });
  ports.assertSite.mockImplementation(() => { throw new Error('Unexpected protected-time read'); });
  ports.wait.mockRejectedValue(new Error('Unexpected time wait'));
  ports.jobs.mockImplementation(async () => { expect(database.getDatabase()).toBeDefined(); });
  const runtime = await startRuntime('api');
  expect(runtime.fastify).toBeDefined();
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(ports.jobs).toHaveBeenCalledTimes(1);
  expect(ports.clock).not.toHaveBeenCalled();
  expect(ports.wait).not.toHaveBeenCalled();
  expect(ports.assertSite).not.toHaveBeenCalled();
});
it('keeps real job initialization failures fatal before opening the normal server', async () => {
  expect(() => database.getDatabase()).toThrow('Database not initialized');
  ports.jobs.mockRejectedValue(new Error('Owned job transport failure'));
  await expect(startRuntime('api')).rejects.toThrow('Owned job transport failure');
  expect(database.getDatabase()).toBeDefined();
  expect(ports.jobs).toHaveBeenCalledTimes(1);
  expect(createServer).not.toHaveBeenCalled();
  expect(ports.wait).not.toHaveBeenCalled();
});

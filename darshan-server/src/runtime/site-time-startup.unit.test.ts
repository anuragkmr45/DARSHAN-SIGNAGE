import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const ports = vi.hoisted(() => ({ db:vi.fn(), jobs:vi.fn(), buckets:vi.fn(), deps:vi.fn(), listen:vi.fn(), epoch:vi.fn(), handlers:vi.fn(), schedule:vi.fn(), heartbeat:vi.fn(), live:vi.fn() }));
vi.mock('@/db',()=>({initializeDatabase:ports.db}));
vi.mock('@/jobs',()=>({initializeJobs:ports.jobs,registerJobHandlers:ports.handlers,scheduleRecurringJobs:ports.schedule,stopJobs:vi.fn()}));
vi.mock('@/server',()=>({createServer:vi.fn(async()=>({listen:ports.listen,close:vi.fn()}))}));
vi.mock('@/deployment/production-storage',()=>({ensureProductionStorage:ports.buckets}));
vi.mock('@/utils/runtime-dependencies',()=>({validateRuntimeDependencies:ports.deps}));
vi.mock('@/services/live-authority-epoch',()=>({initializeLiveAuthorityEpoch:ports.epoch}));
vi.mock('@/runtime/worker-heartbeat',()=>({startWorkerHeartbeat:ports.heartbeat,stopWorkerHeartbeat:vi.fn()}));
vi.mock('@/services/live-runtime-worker',()=>({startLiveRuntimeWorker:ports.live,stopLiveRuntimeWorker:vi.fn()}));
vi.mock('@/services/screen-state-refresh',()=>({clearQueuedScreenStateRefreshes:vi.fn()}));
vi.mock('@/config',()=>({config:{PORT:0,HOST:'127.0.0.1',NODE_ENV:'test'}}));
vi.mock('@/utils/logger',()=>({createLogger:()=>({info:vi.fn()})}));
vi.mock('@/services/site-time-health',()=>{throw Error('Runtime must not load protected time admission')});
vi.mock('@/services/database-time-health',()=>{throw Error('Runtime must not load removed time feature')});
import { startRuntime } from './bootstrap';
describe('runtime without protected site-time prerequisite',()=>{
 beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('DARSHAN_SITE_TIME_CONFIG','/missing-owned-time.json')});
 afterEach(()=>vi.unstubAllEnvs());
 for(const role of ['api','worker'] as const) it(`starts ${role} with no collector config`,async()=>{
  expect((await startRuntime(role)).role).toBe(role);
  expect(ports.deps).toHaveBeenCalledWith(role);expect(ports.db).toHaveBeenCalledOnce();expect(ports.jobs).toHaveBeenCalledOnce();expect(ports.epoch).toHaveBeenCalledOnce();
  if(role==='api')expect(ports.listen).toHaveBeenCalledOnce();else{expect(ports.handlers).toHaveBeenCalledOnce();expect(ports.live).toHaveBeenCalledOnce();}
 });
 it('still fails closed on actual database failure',async()=>{ports.db.mockRejectedValueOnce(Error('database unavailable'));await expect(startRuntime('api')).rejects.toThrow('database unavailable');expect(ports.listen).not.toHaveBeenCalled();});
});

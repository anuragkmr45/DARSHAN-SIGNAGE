import { waitForSiteTime } from '@/runtime/site-time-wait';
import { assertDatabaseTimeHealthy } from '@/services/database-time-health';
import { assertSiteTimeHealthy,getSiteTimeHealth } from '@/services/site-time-health';
import { config as appConfig } from '@/config';
import { initializeDatabase } from '@/db';
import { initializeJobs, registerJobHandlers, scheduleRecurringJobs, stopJobs } from '@/jobs';
import { createServer } from '@/server';
import { createLogger } from '@/utils/logger';
import { validateRuntimeDependencies } from '@/utils/runtime-dependencies';
import { type ProcessRole } from '@/runtime/process-role';
import { clearQueuedScreenStateRefreshes } from '@/services/screen-state-refresh';
import { startWorkerHeartbeat, stopWorkerHeartbeat } from '@/runtime/worker-heartbeat';
import { ensureProductionStorage } from '@/deployment/production-storage';
import { initializeLiveAuthorityEpoch } from '@/services/live-authority-epoch';
import { startLiveRuntimeWorker, stopLiveRuntimeWorker } from '@/services/live-runtime-worker';

const logger = createLogger('runtime-bootstrap');

type FastifyInstance = Awaited<ReturnType<typeof createServer>>;

export interface RuntimeContext {
  role: ProcessRole;
  fastify?: FastifyInstance;
}

async function ensureBuckets() {
  // Runtime keeps a safe reconciliation fallback for repaired/recreated
  // storage, while fresh-install ownership is bootstrap:production.
  logger.info('Reconciling required runtime buckets');
  await ensureProductionStorage();
}

async function initializeSharedRuntime(role: ProcessRole, onDatabaseInitialized: () => void) {
  assertSiteTimeHealthy();
  initializeLiveAuthorityEpoch();
  logger.info({ role }, 'Validating runtime dependencies');
  await validateRuntimeDependencies(role);

  logger.info({ role }, 'Initializing database');
  await initializeDatabase();
  onDatabaseInitialized();
  await assertDatabaseTimeHealthy();

  logger.info({ role }, 'Initializing pg-boss client');
  assertSiteTimeHealthy();
  await initializeJobs();
  assertSiteTimeHealthy();
  await ensureBuckets();
  assertSiteTimeHealthy();
}

export async function startRuntime(role: ProcessRole,options:{signal?:AbortSignal;onTimeWaitListening?:(address:string)=>void}={}): Promise<RuntimeContext> {
  await waitForSiteTime(role,{signal:options.signal,onListening:options.onTimeWaitListening});
  // Local time can fail before DB construction. Recover locally first, then
  // re-enter initialization; DB agreement still gates all jobs/listeners.
  let databaseInitialized = false;
  while(true){
    try{await initializeSharedRuntime(role, () => { databaseInitialized = true; });await assertDatabaseTimeHealthy();break;}
    catch(error){if(!(error&&typeof error==='object'&&'code' in error&&error.code==='TIME_SYNC_REQUIRED')&&getSiteTimeHealth().status==='healthy')throw error;
      let initial=true;
      await waitForSiteTime(role,{signal:options.signal,onListening:options.onTimeWaitListening,probe:async()=>{const local=getSiteTimeHealth();if(initial){initial=false;return{...local,status:'waiting',reason:'RUNTIME_TIME_REVALIDATION_REQUIRED'};}if(local.status!=='healthy')return local;if(!databaseInitialized)return local;try{await assertDatabaseTimeHealthy();return local;}catch(failure){return(failure as {details?:{time_health?:ReturnType<typeof getSiteTimeHealth>}}).details?.time_health??{...local,status:'unavailable',reason:'DATABASE_TIME_UNAVAILABLE'};}}});
    }
  }

  if (role === 'worker' || role === 'all') {
    logger.info({ role }, 'Registering background job handlers');
    await registerJobHandlers();
    await scheduleRecurringJobs();
    startWorkerHeartbeat();
    startLiveRuntimeWorker();
  }

  if (role === 'api' || role === 'all') {
    logger.info({ role }, 'Creating Fastify server');
    const fastify = await createServer();
    await fastify.listen({ port: appConfig.PORT, host: appConfig.HOST });
    logger.info({ role, host: appConfig.HOST, port: appConfig.PORT, env: appConfig.NODE_ENV }, 'API runtime listening');
    return { role, fastify };
  }

  logger.info({ role }, 'Worker runtime ready');
  return { role };
}

export async function stopRuntime(context: RuntimeContext): Promise<void> {
  clearQueuedScreenStateRefreshes();
  stopWorkerHeartbeat();
  await stopLiveRuntimeWorker();
  if (context.fastify) {
    await context.fastify.close();
  }
  await stopJobs();
}

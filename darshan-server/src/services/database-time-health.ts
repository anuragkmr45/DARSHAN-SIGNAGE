import { performance } from 'node:perf_hooks';
import { sql } from 'drizzle-orm';
import { getDatabase, getDatabasePoolMetrics, type DbExecutor } from '@/db';
import { AppError } from '@/utils/app-error';
import { assertSiteTimeHealthy } from './site-time-health';
type TimePorts={wall:()=>number;mono:()=>number};
/** DB timestamp is measured against this host's currently verified site clock.
 * RTT/2 is uncertainty, not proof of independently correct UTC. */
const diagnosticPgCodes = new Set(['08000','08001','08003','08004','08006','08007','08P01','53300','53400','57P01','57P02','57P03','57014','55P03','40P01','40001','3D000']);
export async function assertDatabaseTimeHealthy(executor?:Pick<DbExecutor,'execute'>,ports:TimePorts={wall:()=>Date.now(),mono:()=>performance.now()}) {
 const local=assertSiteTimeHealthy(),wall=ports.wall(),begin=ports.mono(),diagnosticBegin=performance.now();
 let offset:number|null=null,bound:number|null=null,elapsed:number|null=null;
 let probeReason='QUERY_UNAVAILABLE';
 const poolBefore=getDatabasePoolMetrics();
 let poolAfterDispatch:ReturnType<typeof getDatabasePoolMetrics>=null;
 try {
  if (!executor && poolBefore===null) probeReason='DATABASE_UNINITIALIZED';
  const target=executor??getDatabase();
  probeReason='QUERY_UNAVAILABLE';
  // Preserve the same Drizzle query and the same timing envelope. Counts after
  // dispatch observe the global pool; they do not measure this query's wait.
  const pending=Promise.resolve(target.execute(sql`SELECT (extract(epoch FROM clock_timestamp())*1000)::text AS database_epoch_ms`));
  queueMicrotask(()=>{poolAfterDispatch=getDatabasePoolMetrics();});
  const result=await pending;
  elapsed=ports.mono()-begin;
  const after=ports.wall();bound=elapsed/2;
  const stamp=Number((result.rows[0] as {database_epoch_ms?:string}|undefined)?.database_epoch_ms);offset=stamp-(wall+bound);
  if (!Number.isFinite(elapsed) || elapsed<0) { probeReason='MONOTONIC_INTERVAL_INVALID';throw Error(); }
  if (!Number.isFinite(stamp) || !Number.isFinite(offset)) { probeReason='INVALID_TIMESTAMP';throw Error(); }
  if (Math.abs(after-wall-elapsed)>500) { probeReason='WALL_CLOCK_DISCONTINUITY';throw Error(); }
  if (Math.abs(offset)+bound>500) { probeReason='CLOCK_AGREEMENT_UNCERTAIN';throw Error(); }
  return {status:'healthy' as const,dependency:'database' as const,offset_ms:offset,error_bound_ms:bound,utc_accuracy:'site-relative' as const};
 } catch(error) {
  const code=error&&typeof error==='object'&&'code' in error&&typeof error.code==='string'&&diagnosticPgCodes.has(error.code)?error.code:null;
  const measured=elapsed??(performance.now()-diagnosticBegin);
  throw new AppError({statusCode:503,code:'TIME_SYNC_REQUIRED',message:'Waiting for database and site clock agreement.',details:{time_health:{...local,status:'waiting',reason:'DATABASE_TIME_AGREEMENT_UNAVAILABLE'},dependency_health:{dependency:'database',status:'waiting',offset_ms:Number.isFinite(offset)?offset:null,error_bound_ms:Number.isFinite(bound)?bound:null,utc_accuracy:'site-relative',probe_reason:probeReason,probe_elapsed_ms:Number.isFinite(measured)&&measured>=0?measured:null,pg_error_code:code,executor_supplied:executor!==undefined,pool:{scope:'global_pool_observation',before:poolBefore,after_dispatch:poolAfterDispatch,after:getDatabasePoolMetrics()}},retry_after_ms:5000}});
 }
}
/** Full-runtime diagnostics include DB agreement; startup's dependency-free
 * listener deliberately uses only the protected local host sample. */
export async function getRuntimeTimeHealth(){
 const {getSiteTimeHealth}=await import('./site-time-health');const local=getSiteTimeHealth();if(local.status!=='healthy')return local;
 try{await assertDatabaseTimeHealthy();return getSiteTimeHealth();}catch(error){return(error as {details?:{time_health?:typeof local}}).details?.time_health??{...local,status:'unavailable' as const,reason:'DATABASE_TIME_UNAVAILABLE'};}
}

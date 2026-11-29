import { performance } from 'node:perf_hooks';
import { sql } from 'drizzle-orm';
import { getDatabase,type DbExecutor } from '@/db';
import { AppError } from '@/utils/app-error';
import { assertSiteTimeHealthy } from './site-time-health';
type TimePorts={wall:()=>number;mono:()=>number};
/** DB timestamp is measured against this host's currently verified site clock.
 * RTT/2 is uncertainty, not proof of independently correct UTC. */
export async function assertDatabaseTimeHealthy(executor?:Pick<DbExecutor,'execute'>,ports:TimePorts={wall:()=>Date.now(),mono:()=>performance.now()}){
 const local=assertSiteTimeHealthy(),wall=ports.wall(),begin=ports.mono();let offset:number|null=null,bound:number|null=null;
 try{const result=await (executor??getDatabase()).execute(sql`SELECT (extract(epoch FROM clock_timestamp())*1000)::text AS database_epoch_ms`);const elapsed=ports.mono()-begin,after=ports.wall();bound=elapsed/2;
  const stamp=Number((result.rows[0] as {database_epoch_ms?:string}|undefined)?.database_epoch_ms);offset=stamp-(wall+bound);
  if(!Number.isFinite(stamp)||!Number.isFinite(elapsed)||elapsed<0||!Number.isFinite(offset)||Math.abs(after-wall-elapsed)>500||Math.abs(offset)+bound>500)throw Error('Database clock agreement unavailable');
  return{status:'healthy' as const,dependency:'database' as const,offset_ms:offset,error_bound_ms:bound,utc_accuracy:'site-relative' as const};
 }catch{throw new AppError({statusCode:503,code:'TIME_SYNC_REQUIRED',message:'Waiting for database and site clock agreement.',details:{time_health:{...local,status:'waiting',reason:'DATABASE_TIME_AGREEMENT_UNAVAILABLE'},dependency_health:{dependency:'database',status:'waiting',offset_ms:Number.isFinite(offset)?offset:null,error_bound_ms:Number.isFinite(bound)?bound:null,utc_accuracy:'site-relative'},retry_after_ms:5000}});}
}
/** Full-runtime diagnostics include DB agreement; startup's dependency-free
 * listener deliberately uses only the protected local host sample. */
export async function getRuntimeTimeHealth(){
 const {getSiteTimeHealth}=await import('./site-time-health');const local=getSiteTimeHealth();if(local.status!=='healthy')return local;
 try{await assertDatabaseTimeHealthy();return getSiteTimeHealth();}catch(error){return(error as {details?:{time_health?:typeof local}}).details?.time_health??{...local,status:'unavailable' as const,reason:'DATABASE_TIME_UNAVAILABLE'};}
}

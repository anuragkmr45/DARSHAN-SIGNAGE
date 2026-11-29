import Fastify, { type FastifyInstance, type RawServerBase } from 'fastify';
import { config } from '@/config';
import { loadServerTlsOptions } from '@/server/tls';
import { getSiteTimeHealth,type SiteTimeHealth } from '@/services/site-time-health';
import type { ProcessRole } from './process-role';
type Options={signal?:AbortSignal;probe?:()=>SiteTimeHealth|Promise<SiteTimeHealth>;port?:number;host?:string;delayMs?:number;random?:()=>number;onListening?:(address:string)=>void};
function pause(ms:number,signal?:AbortSignal){return new Promise<void>((resolve,reject)=>{const cancelled=()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancelled);reject(Object.assign(new Error('Startup cancelled'),{name:'AbortError'}));};const timer=setTimeout(()=>{signal?.removeEventListener('abort',cancelled);resolve();},ms);signal?.addEventListener('abort',cancelled,{once:true});if(signal?.aborted)cancelled();});}
/** Minimal listener has no database, jobs, object store, auth or worker imports. */
export async function waitForSiteTime(role:ProcessRole,options:Options={}){
 const probe=options.probe??getSiteTimeHealth;let health=await probe();if(options.signal?.aborted)throw Object.assign(new Error('Startup cancelled'),{name:'AbortError'});if(health.status==='healthy')return;
 const tls=role==='worker'?undefined:loadServerTlsOptions({enabled:config.SERVER_TLS_ENABLED,certificatePath:config.TLS_CERT_PATH,privateKeyPath:config.TLS_KEY_PATH});
 async function serve<Server extends RawServerBase>(server: FastifyInstance<Server>) {
 server.get('/api/v1/time-health',async()=>health);server.get('/api/v1/health/live',async()=>({status:'ok',phase:'waiting_for_site_time'}));server.get('/api/v1/health/ready',async(_request,reply)=>reply.code(503).send({ready:false,time_health:health}));
 server.setNotFoundHandler(async(_request,reply)=>reply.code(503).send({success:false,error:{code:'TIME_SYNC_REQUIRED',message:'Waiting for verified site time synchronization.',details:{time_health:health,retry_after_ms:health.retry_after_ms}}}));
 try{const address=await server.listen({port:options.port??(role==='worker'?config.DARSHAN_WORKER_DIAGNOSTIC_PORT:config.PORT),host:options.host??(role==='worker'?'127.0.0.1':config.HOST)});options.onListening?.(address);
  while(health.status!=='healthy'){const delay=Math.max(25,Math.round((options.delayMs??5000)*(0.8+(options.random??Math.random)()*0.4)));await pause(delay,options.signal);health=await probe();}
 }finally{await server.close();}
 }
 return tls ? serve(Fastify({https:tls,logger:false})) : serve(Fastify({logger:false}));
}

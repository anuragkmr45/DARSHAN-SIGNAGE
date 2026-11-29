import { describe,expect,it,vi } from 'vitest';
vi.mock('@/config',()=>({config:{SERVER_TLS_ENABLED:false,PORT:3000,HOST:'127.0.0.1',DARSHAN_WORKER_DIAGNOSTIC_PORT:3001}}));
import { waitForSiteTime } from './site-time-wait';
import type { SiteTimeHealth } from '@/services/site-time-health';
const waiting:SiteTimeHealth={schema_version:1,status:'waiting',reason:'SOURCE_UNAVAILABLE',expected_source:'192.0.2.10',actual_source:null,offset_ms:null,error_bound_ms:null,sample_age_ms:null,utc_accuracy:'unknown',config_revision:'fixture-v1',retry_after_ms:5000};
describe('dependency-free actual startup diagnostic listener',()=>{
 it('answers live/time and rejects readiness/mutations before dependencies, then closes before activation',async()=>{
  let healthy=false,address='';let listening!:()=>void;const ready=new Promise<void>(resolve=>{listening=resolve});const promise=waitForSiteTime('api',{port:0,host:'127.0.0.1',delayMs:25,random:()=>0.5,probe:()=>healthy?{...waiting,status:'healthy'}:waiting,onListening:value=>{address=value;listening()}});
  await ready;try{const live=await fetch(address+'/api/v1/health/live');expect(live.status).toBe(200);const health=await fetch(address+'/api/v1/time-health');expect((await health.json() as any).status).toBe('waiting');expect((await fetch(address+'/api/v1/health/ready')).status).toBe(503);const mutation=await fetch(address+'/api/v1/device-pairing/complete',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});expect(mutation.status).toBe(503);expect((await mutation.json() as any).error.code).toBe('TIME_SYNC_REQUIRED');}finally{healthy=true;await promise;}await expect(fetch(address+'/api/v1/health/live')).rejects.toThrow();
 });
 it('cancels waiting and closes its diagnostic listener on shutdown',async()=>{const abort=new AbortController();let address='';let listening!:()=>void;const ready=new Promise<void>(resolve=>{listening=resolve});const promise=waitForSiteTime('worker',{port:0,host:'127.0.0.1',signal:abort.signal,probe:()=>waiting,onListening:value=>{address=value;listening()}});await ready;abort.abort();await expect(promise).rejects.toMatchObject({name:'AbortError'});await expect(fetch(address+'/api/v1/health/live')).rejects.toThrow();});
});

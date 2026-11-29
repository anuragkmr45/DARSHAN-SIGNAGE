import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname,isAbsolute } from 'node:path';
import { uptime } from 'node:os';
import { z } from 'zod';
import { config } from '@/config';
import { AppError } from '@/utils/app-error';

const finite=z.number().finite();
const requiredPeer=z.object({id:z.string().min(1),role:z.string().min(1),health_url:z.string().url(),certificate_file:z.string().refine(isAbsolute),config_revision:z.string().min(1).optional()}).passthrough();
const configuration=z.object({schema_version:z.literal(1),revision:z.string().min(1),site_id:z.string().min(1),expected_source:z.string().trim().min(1),health_file:z.string().refine(isAbsolute),max_offset_ms:finite.positive(),max_error_bound_ms:finite.positive(),max_sample_age_ms:finite.positive(),dependencies:z.array(requiredPeer).max(64).optional()}).passthrough();
const dependency=z.object({id:z.string().min(1),role:z.string().min(1),status:z.enum(['healthy','waiting','unavailable']),reason:z.string(),sample_age_ms:finite.nonnegative().nullable(),offset_ms:finite.nullable(),error_bound_ms:finite.nonnegative().nullable(),utc_accuracy:z.enum(['site-relative','verified','unknown'])});
const measurement=z.object({schema_version:z.literal(1),config_revision:z.string().min(1),expected_source:z.string(),actual_source:z.string().nullable(),offset_ms:finite.nullable(),error_bound_ms:finite.nonnegative().nullable(),sampled_at_utc:z.string().datetime({offset:true}).refine(value=>Number.isFinite(Date.parse(value))&&new Date(value.slice(0,10)+'T00:00:00Z').toISOString().slice(0,10)===value.slice(0,10)),host_boot_id:z.string().min(1),sampled_uptime_ms:finite.nonnegative(),status:z.enum(['healthy','waiting','unavailable']),reason:z.string(),utc_accuracy:z.enum(['site-relative','verified','unknown']),dependency_health:z.array(dependency).max(64).optional()}).passthrough();
export type SiteTimeHealth={schema_version:1;status:'healthy'|'waiting'|'unavailable';reason:string;expected_source:string|null;actual_source:string|null;offset_ms:number|null;error_bound_ms:number|null;sample_age_ms:number|null;utc_accuracy:'site-relative'|'verified'|'unknown';config_revision:string|null;retry_after_ms:number;host_boot_id?:string|null;sampled_at_utc?:string|null;sampled_uptime_ms?:number|null;site_id?:string|null;dependency_health?:Array<z.infer<typeof dependency>>};
export function readProtectedSiteTimeJson(file:string):unknown {
 let fd:number|undefined;
 const parents=()=>{for(let parent=dirname(file);;parent=dirname(parent)){const info=lstatSync(parent);if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==0||(info.mode&0o022)!==0)throw Error('Unprotected site time ancestor');if(parent===dirname(parent))break;}};
 try{parents();if(!isAbsolute(file)||!constants.O_NOFOLLOW)throw Error();fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const before=fstatSync(fd),named=lstatSync(file);
  if(!before.isFile()||named.isSymbolicLink()||before.uid!==0||(before.mode&0o022)!==0||before.nlink!==1||before.size<1||before.size>16384||before.ino!==named.ino||before.dev!==named.dev)throw Error();
  const buffer=Buffer.alloc(16385),count=readSync(fd,buffer,0,buffer.length,0),bytes=buffer.subarray(0,count);if(count!==before.size)throw Error();parents();const after=fstatSync(fd),last=lstatSync(file);if(bytes.length>16384||after.ino!==before.ino||after.dev!==before.dev||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||last.isSymbolicLink()||last.ino!==after.ino||last.dev!==after.dev)throw Error();return JSON.parse(bytes.toString('utf8'));
 }finally{if(fd!==undefined)closeSync(fd);}
}
export class SiteTimeHealthGuard {
 private previous?:{wall:number;up:number};private sampleRequiredAfter=-Infinity;
 constructor(private readonly file:string,private readonly ports={read:readProtectedSiteTimeJson,wall:()=>Date.now(),up:()=>uptime()*1000,boot:()=>readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()}){}
 status():SiteTimeHealth{
  const result:SiteTimeHealth={schema_version:1,status:'unavailable',reason:'SITE_TIME_CONFIGURATION_UNAVAILABLE',expected_source:null,actual_source:null,offset_ms:null,error_bound_ms:null,sample_age_ms:null,utc_accuracy:'unknown',config_revision:null,retry_after_ms:5000,host_boot_id:null,sampled_at_utc:null,sampled_uptime_ms:null,site_id:null};
  try{const cfg=configuration.parse(this.ports.read(this.file));result.expected_source=cfg.expected_source;result.config_revision=cfg.revision;result.site_id=cfg.site_id;const snap=measurement.parse(this.ports.read(cfg.health_file));
   const wall=this.ports.wall(),up=this.ports.up();if(!Number.isFinite(wall)||!Number.isFinite(up))throw Error();
   if(this.previous&&Math.abs((wall-this.previous.wall)-(up-this.previous.up))>Math.min(cfg.max_offset_ms,500))this.sampleRequiredAfter=up;
   this.previous={wall,up};result.dependency_health=snap.dependency_health??[];result.host_boot_id=snap.host_boot_id;result.sampled_at_utc=snap.sampled_at_utc;result.sampled_uptime_ms=snap.sampled_uptime_ms;result.actual_source=snap.actual_source;result.offset_ms=snap.offset_ms;result.error_bound_ms=snap.error_bound_ms;result.utc_accuracy=snap.utc_accuracy;
   const age=up-snap.sampled_uptime_ms;result.sample_age_ms=Number.isFinite(age)?Math.max(0,age):null;
   const wait=(reason:string)=>({...result,status:'waiting' as const,reason});
   if(snap.host_boot_id!==this.ports.boot())return wait('SITE_TIME_BOOT_MISMATCH');
   if(String(snap.config_revision)!==String(cfg.revision)||snap.expected_source!==cfg.expected_source)return wait('SITE_TIME_CONFIGURATION_CHANGED');
   if(age<0||age>cfg.max_sample_age_ms)return wait('SITE_TIME_SAMPLE_STALE');
   if(snap.sampled_uptime_ms<this.sampleRequiredAfter||Math.abs(wall-Date.parse(snap.sampled_at_utc)-age)>Math.min(cfg.max_offset_ms,500))return wait('SITE_TIME_CLOCK_CHANGED');
   if(snap.status!=='healthy')return {...result,status:snap.status,reason:snap.reason};
   if(cfg.dependencies?.some(peer=>!snap.dependency_health?.some(report=>report.id===peer.id&&report.role===peer.role)))return wait('DEPENDENCY_TIME_REPORT_MISSING');
   if(snap.dependency_health?.some(peer=>peer.status!=='healthy'||peer.sample_age_ms===null||peer.sample_age_ms>cfg.max_sample_age_ms||peer.offset_ms===null||peer.error_bound_ms===null||Math.abs(peer.offset_ms)+peer.error_bound_ms>cfg.max_offset_ms||peer.error_bound_ms>cfg.max_error_bound_ms))return wait('DEPENDENCY_TIME_UNAVAILABLE');
   if(snap.actual_source!==cfg.expected_source)return wait('SITE_TIME_SOURCE_MISMATCH');
   if(snap.offset_ms===null||snap.error_bound_ms===null||Math.abs(snap.offset_ms)+snap.error_bound_ms>cfg.max_offset_ms||snap.error_bound_ms>cfg.max_error_bound_ms)return wait('SITE_TIME_MEASUREMENT_OUT_OF_BOUNDS');
   return {...result,status:'healthy',reason:snap.reason};
  }catch{return result;}
 }
}
let selected:string|undefined,guard:SiteTimeHealthGuard|undefined;
export function getSiteTimeHealth():SiteTimeHealth{const file=config.DARSHAN_SITE_TIME_CONFIG??'/etc/darshan/site-time.json';if(selected!==file){selected=file;guard=new SiteTimeHealthGuard(file);}return guard!.status();}
export function requireHealthySiteTime(health:SiteTimeHealth):SiteTimeHealth{if(health.status!=='healthy')throw new AppError({statusCode:503,code:'TIME_SYNC_REQUIRED',message:'Waiting for verified site time synchronization.',details:{time_health:health,retry_after_ms:health.retry_after_ms}});return health;}

export function assertSiteTimeHealthy():SiteTimeHealth{return requireHealthySiteTime(getSiteTimeHealth());}
/** A certificate wall-time failure is not proof that a valid identity is bad
 * when the entire site can agree on an incorrect reference. Still deny auth;
 * preserve identity and require clock/UTC investigation instead of re-pairing. */
export function requireCertificateTimeCertain(health:SiteTimeHealth,kind:string){
 requireHealthySiteTime(health);if(health.utc_accuracy!=='verified')throw new AppError({statusCode:503,code:'TIME_SYNC_REQUIRED',message:'Certificate time validation failed while the site reference UTC accuracy is unverified.',details:{reason:'CERTIFICATE_TIME_UNCERTAIN',certificate_time_error:kind,time_health:{...health,status:'waiting',reason:'CERTIFICATE_TIME_UNCERTAIN'},retry_after_ms:5000}});
}

export function assertCertificateTimeCertain(kind:string){return requireCertificateTimeCertain(getSiteTimeHealth(),kind);}

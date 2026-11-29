import http from 'node:http';
import { createSiteTimeHealth } from './site-time-health.js';
const aborted=()=>Object.assign(new Error('Media startup cancelled'),{name:'AbortError'});
/** Local diagnostics before TLS date checks, SFU spawn or authority RPC. */
export async function waitForMediaSiteTime({file=process.env.DARSHAN_SITE_TIME_CONFIG??'/etc/darshan/site-time.json',port=Number(process.env.DARSHAN_MEDIA_TIME_DIAGNOSTIC_PORT??18785),probe,signal,delayMs=5000,random=Math.random,onListening}={}){
 const ownedAbort=signal?undefined:new AbortController(),active=signal??ownedAbort.signal;const cancel=()=>ownedAbort?.abort();if(ownedAbort){process.once('SIGTERM',cancel);process.once('SIGINT',cancel);}
 const healthGuard=createSiteTimeHealth({file});const read=probe??(()=>healthGuard.status());let health=await read(),server;
 try{if(active.aborted)throw aborted();if(health.status==='healthy')return;if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid time diagnostic port');
  server=http.createServer((request,response)=>{const path=new URL(request.url,'http://local.invalid').pathname;const value=request.method==='GET'&&path==='/api/v1/time-health'?health:request.method==='GET'&&path==='/api/v1/health/live'?{status:'ok',phase:'waiting_for_site_time'}:path==='/api/v1/health/ready'?{ready:false,time_health:health}:{error:'TIME_SYNC_REQUIRED',details:{time_health:health,retry_after_ms:5000}};const ok=request.method==='GET'&&['/api/v1/time-health','/api/v1/health/live'].includes(path);response.writeHead(ok?200:503,{'content-type':'application/json','cache-control':'no-store'});response.end(JSON.stringify(value));});
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));onListening?.(`http://127.0.0.1:${server.address().port}`);
  while(health.status!=='healthy'){await new Promise((resolve,reject)=>{const done=()=>{clearTimeout(timer);active.removeEventListener('abort',stop);resolve();};const stop=()=>{clearTimeout(timer);active.removeEventListener('abort',stop);reject(aborted());};const timer=setTimeout(done,Math.max(25,Math.round(delayMs*(0.8+random()*0.4))));active.addEventListener('abort',stop,{once:true});if(active.aborted)stop();});health=await read();}
 }finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}if(ownedAbort){process.off('SIGTERM',cancel);process.off('SIGINT',cancel);}}
}

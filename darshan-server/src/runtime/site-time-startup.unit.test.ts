import { fork } from 'node:child_process';
import { createServer as tcpServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe,expect,it } from 'vitest';
/** Two real API startup processes with unavailable protected config. A local
 * TCP sentinel proves no DB/MinIO connection begins before time is healthy. */
describe('actual runtime process restart fails closed before dependency activation',()=>{
 it('keeps diagnostics available across fresh processes and cancels cleanly without database/storage access',async()=>{
  let connections=0;const sentinel=tcpServer(socket=>{connections++;socket.destroy()});await new Promise<void>(resolve=>sentinel.listen(0,'127.0.0.1',resolve));const port=(sentinel.address() as {port:number}).port;const pids:number[]=[];
  try{for(let attempt=0;attempt<2;attempt++){
   const child=fork(fileURLToPath(new URL('../../test/fixtures/site-time-startup.fixture.ts',import.meta.url)),[],{execArgv:['--import','tsx'],stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,NODE_ENV:'test',SITE_TIME_STARTUP_TEST:'1',DARSHAN_SITE_TIME_CONFIG:'/nonexistent-owned-site-time-fixture.json',DATABASE_URL:`postgresql://owned:owned@127.0.0.1:${port}/darshan_time_restart_test`,MINIO_ENDPOINT:'127.0.0.1',MINIO_PORT:String(port),PORT:'0',HOST:'127.0.0.1',SERVER_TLS_ENABLED:'false',REALTIME_BUS_PROVIDER:'memory',LOG_LEVEL:'fatal',NODE_OPTIONS:'--max-old-space-size=512'}});
   let logs='';for(const stream of [child.stdout,child.stderr])stream?.on('data',data=>{logs=(logs+data).slice(-3000)});
   try{const result=await new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Waiting startup timeout: '+logs)),15000);child.on('message',message=>{if((message as any).waiting){clearTimeout(timer);resolve(message)}});child.once('exit',code=>{clearTimeout(timer);reject(Error(`Unexpected startup exit ${code}: ${logs}`))})});pids.push(result.pid);
    expect((await fetch(result.address+'/api/v1/health/live')).status).toBe(200);expect((await fetch(result.address+'/api/v1/health/ready')).status).toBe(503);const status=await fetch(result.address+'/api/v1/time-health');expect((await status.json() as any).status).toBe('unavailable');const post=await fetch(result.address+'/api/v1/device-pairing/request',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});expect(post.status).toBe(503);expect((await post.json() as any).error.code).toBe('TIME_SYNC_REQUIRED');expect(connections).toBe(0);
    const stopped=new Promise<number|null>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Startup cancellation timeout')),5000);child.once('exit',code=>{clearTimeout(timer);resolve(code)})});child.kill('SIGTERM');expect(await stopped).toBe(0);
   }finally{if(child.exitCode===null)child.kill('SIGKILL');}
  }expect(new Set(pids).size).toBe(2);expect(connections).toBe(0);
  }finally{await new Promise<void>(resolve=>sentinel.close(()=>resolve()));}
 },35000);
});

import { fork, type ChildProcess } from 'node:child_process';
import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, initializeDatabase, schema } from '@/db';
import { config } from '@/config';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { seedTestData, testUser } from '@/test/helpers';
import { assertOrdinaryAuthorityReady } from './ordinary-authority-epoch';
import { capturePlaybackControl } from './playback-control';
import { withdrawPlayback } from './playback-withdrawal';
import { reconcilePlaybackAuthorityBatch } from './playback-authority-reconciliation';
import { buildDeviceRequestSignaturePayload } from '@/utils/device-request-auth';

type Api={child:ChildProcess;pid:number;port:number;stop:()=>Promise<void>};
async function startApi():Promise<Api>{
  const child=fork(fileURLToPath(new URL('../../test/fixtures/retained-receipt-api.fixture.ts',import.meta.url)),[],{
    execArgv:['--import','tsx'],stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,NODE_ENV:'test',LOG_LEVEL:'fatal'}});
  let logs='';for(const stream of [child.stdout,child.stderr])stream?.on('data',chunk=>{logs=(logs+chunk).slice(-2000);});
  const ready=await new Promise<{pid:number;port:number}>((resolve,reject)=>{
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('Owned API startup timeout: '+logs));},20000);
    child.on('message',(message:any)=>{if(message.ready){clearTimeout(timer);resolve(message);}});
    child.once('exit',code=>{clearTimeout(timer);reject(new Error(`Owned API exited${code}: ${logs}`));});
  });
  return {...ready,child,stop:()=>new Promise<void>((resolve,reject)=>{
    if(child.exitCode!==null)return resolve();
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('Owned API shutdown timeout: '+logs));},10000);
    child.once('exit',code=>{clearTimeout(timer);code===0?resolve():reject(new Error(`Owned API shutdown${code}: ${logs}`));});
    child.send({action:'shutdown'});
  })};
}

describe.runIf(process.env.TAKE_DOWN_RETAINED_RECEIPT_TEST==='1')('retained withdrawal cap/prune/fresh-process signed receipt (TD05)',()=>{
  beforeAll(async()=>{
    assertDedicatedTestDatabase(config.DATABASE_URL,'Retained reconnect test');
    if(!config.DARSHAN_PLAYBACK_AUTHORITY_FILE)throw new Error('Provide an owned protected witness matching this dedicated DB; no witness mock is permitted');
    await initializeDatabase();await assertOrdinaryAuthorityReady();await seedTestData();
  });
  afterAll(closeDatabase);
  it('closes the original operation after five retries and terminal-command pruning using a fresh API and matching authenticated renderer report',async()=>{
    const db=getDatabase(),screen=randomUUID(),serial='retained-'+randomUUID(),runtime=randomUUID(),contentEpoch=randomUUID();
    const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
    await db.insert(schema.screens).values({id:screen,name:'owned retained receipt fixture'});
    await db.insert(schema.deviceCertificates).values({screen_id:screen,serial,certificate_pem:'owned synthetic certificate',public_key_pem:keys.publicKey,auth_version:'signature_v1',expires_at:new Date(Date.now()+3600_000)});
    const publication=async(label:string)=>{
      const schedule=randomUUID(),snapshot=randomUUID(),id=randomUUID(),start=new Date(Date.now()-1000),end=new Date(Date.now()+3600_000);
      await db.insert(schema.schedules).values({id:schedule,name:label,created_by:testUser.id,start_at:start,end_at:end});
      await db.insert(schema.scheduleSnapshots).values({id:snapshot,schedule_id:schedule,payload:{schedule:{id:schedule,items:[{id:randomUUID(),start_at:start.toISOString(),end_at:end.toISOString(),screen_ids:[screen],presentation:{items:[]}}]}}});
      await db.insert(schema.publishes).values({id,schedule_id:schedule,snapshot_id:snapshot,published_by:testUser.id});
      await db.insert(schema.publishTargets).values({publish_id:id,screen_id:screen});return{id,snapshot};
    };
    const signed=async(api:Api,method:'GET'|'POST',path:string,body?:object)=>{
      const timestamp=Date.now().toString(),signer=createSign('RSA-SHA256');
      signer.update(buildDeviceRequestSignaturePayload({method,url:path,deviceId:screen,timestamp}));signer.end();
      const response=await fetch(`http://127.0.0.1:${api.port}${path}`,{method,headers:{'content-type':'application/json','x-device-serial':serial,'x-device-auth-version':'v1','x-device-timestamp':timestamp,'x-device-signature':signer.sign(keys.privateKey,'base64')},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});
      const data=await response.json();expect(response.status,JSON.stringify(data)).toBe(200);return data as any;
    };
    const target=async(operation:string)=>(await db.select().from(schema.playbackTransitionTargets).where(and(eq(schema.playbackTransitionTargets.operation_id,operation),eq(schema.playbackTransitionTargets.screen_id,screen))))[0];
    const commands=async()=>db.select().from(schema.deviceCommands).where(eq(schema.deviceCommands.screen_id,screen));
    let api:Api|undefined;
    try{
      const a=await publication('withdrawn A');api=await startApi();const firstPid=api.pid;
      const oldFrame=(await signed(api,'GET',`/api/v1/device/${screen}/snapshot?include_urls=false`)).playback_control;
      expect(oldFrame.selection).toEqual({kind:'scheduled',publish_id:a.id,snapshot_id:a.snapshot});
      await api.stop();api=undefined;
      const withdrawn=await db.transaction(tx=>withdrawPlayback(tx,{publishId:a.id,takenDownBy:testUser.id,reason:'immutable cap/prune original'}));
      const [audit]=await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id,withdrawn.operationId));
      const [publicationAudit]=await db.select().from(schema.publishes).where(eq(schema.publishes.id,a.id));
      const b=await publication('current B');await capturePlaybackControl(screen);
      await db.execute(sql`UPDATE playback_authority SET last_notified_revision=revision,next_check_at=(now() AT TIME ZONE 'UTC')+interval '1 day' WHERE screen_id=${screen}`);
      for(let attempt=1;attempt<=5;attempt++){
        const pending=await target(withdrawn.operationId);
        await db.update(schema.deviceCommands).set({status:'FAILED'}).where(eq(schema.deviceCommands.id,pending.command_id!));
        await db.execute(sql`UPDATE playback_transition_targets SET next_attempt_at=(now() AT TIME ZONE 'UTC')-interval '1 second' WHERE operation_id=${withdrawn.operationId} AND screen_id=${screen}`);
        expect(await reconcilePlaybackAuthorityBatch(1,screen)).toMatchObject({repaired:1});
        expect(await target(withdrawn.operationId)).toMatchObject({attempts:attempt,status:'PENDING',renderer_applied_at:null});
      }
      const retained=await commands();expect(retained).toHaveLength(6);
      await db.update(schema.deviceCommands).set({status:'FAILED'}).where(eq(schema.deviceCommands.screen_id,screen));
      await db.execute(sql`UPDATE playback_transition_targets SET next_attempt_at=(now() AT TIME ZONE 'UTC')-interval '1 second' WHERE operation_id=${withdrawn.operationId} AND screen_id=${screen}`);
      expect(await reconcilePlaybackAuthorityBatch(1,screen)).toMatchObject({repaired:0});expect(await commands()).toHaveLength(6);
      const ids=retained.map(row=>row.id);
      // Scoped terminal fixture cleanup, not a retention policy or ledger prune.
      await db.transaction(async tx=>{
        await tx.delete(schema.commandOutbox).where(inArray(schema.commandOutbox.command_id,ids));
        await tx.delete(schema.deviceCommandStatusHistory).where(inArray(schema.deviceCommandStatusHistory.command_id,ids));
        await tx.delete(schema.deviceCommands).where(and(eq(schema.deviceCommands.screen_id,screen),eq(schema.deviceCommands.status,'FAILED')));
      });
      expect(await commands()).toHaveLength(0);expect(await target(withdrawn.operationId)).toMatchObject({attempts:5,status:'PENDING',renderer_applied_at:null});
      api=await startApi();expect(api.pid).not.toBe(firstPid);expect(api.pid).not.toBe(process.pid);
      const heartbeat=async(control:any,phase:'CONTROL_ACCEPTED'|'RENDERER_APPLIED')=>signed(api!,'POST','/api/v1/device/heartbeat',{
        device_id:screen,status:'ONLINE',uptime:1,cpu_usage:0,memory_usage:0,runtime_session_id:runtime,
        playback_receipt:{control,phase,runtime_session_id:runtime,content_epoch:contentEpoch,selection:phase==='RENDERER_APPLIED'?{kind:'empty'}:control.selection},
      });
      // A genuine pre-withdrawal token cannot confirm removal of its own A.
      expect((await heartbeat(oldFrame,'RENDERER_APPLIED')).playback_receipt_ack.updated_targets).toBe(0);
      expect((await target(withdrawn.operationId)).status).toBe('PENDING');
      const fresh=(await signed(api,'GET',`/api/v1/device/${screen}/snapshot?include_urls=false`)).playback_control;
      expect(fresh.selection).toEqual({kind:'scheduled',publish_id:b.id,snapshot_id:b.snapshot});
      expect((await heartbeat(fresh,'CONTROL_ACCEPTED')).playback_receipt_ack).toMatchObject({accepted:true,updated_targets:1});
      expect(await target(withdrawn.operationId)).toMatchObject({status:'CONTROL_ACCEPTED',renderer_applied_at:null,attempts:5});
      expect((await heartbeat(fresh,'RENDERER_APPLIED')).playback_receipt_ack).toMatchObject({accepted:true,updated_targets:1});
      expect(await target(withdrawn.operationId)).toMatchObject({status:'RENDERER_APPLIED',attempts:5,generation:0,renderer_applied_at:expect.any(Date)});
      expect(await commands()).toHaveLength(0);
      expect((await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id,withdrawn.operationId)))[0]).toEqual(audit);
      expect((await db.select().from(schema.publishes).where(eq(schema.publishes.id,a.id)))[0]).toEqual(publicationAudit);
      const receipts=await db.select().from(schema.playbackTransitionReceipts).where(eq(schema.playbackTransitionReceipts.operation_id,withdrawn.operationId));
      expect(receipts.map(row=>row.phase).sort()).toEqual(['CONTROL_ACCEPTED','RENDERER_APPLIED']);
      expect(receipts.every(row=>row.generation===0&&row.runtime_session_id===runtime&&row.content_epoch===contentEpoch)).toBe(true);
    }finally{await api?.stop();}
  },60000);
});

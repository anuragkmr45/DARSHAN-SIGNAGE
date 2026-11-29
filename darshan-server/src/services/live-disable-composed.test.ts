import { fork, type ChildProcess } from 'node:child_process';
import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { closeDatabase, getDatabase, initializeDatabase, schema } from '@/db';
import { config } from '@/config';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { seedTestData, testUser, generateTestToken } from '@/test/helpers';
import { assertOrdinaryAuthorityReady } from './ordinary-authority-epoch';
import { hashLiveFallbackAssetSet } from '@/schemas/live-runtime';
import { reconcileLiveRuntime } from './live-runtime';
import { buildDeviceRequestSignaturePayload } from '@/utils/device-request-auth';
type Api={child:ChildProcess;pid:number;port:number;stop:()=>Promise<void>};
async function startApi(enabled:boolean):Promise<Api>{
  const child=fork(fileURLToPath(new URL('../../test/fixtures/retained-receipt-api.fixture.ts',import.meta.url)),[],{
    execArgv:['--import','tsx'],stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,NODE_ENV:'test',LOG_LEVEL:'fatal',TAKE_DOWN_RETAINED_RECEIPT_TEST:'1',DARSHAN_LIVE_RUNTIME_ENABLED:String(enabled)}});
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


describe.runIf(process.env.LIVE_DISABLE_COMPOSED_TEST==='1')('LIVE Take Down followed by disabled ordinary compatibility (owned full-schema API)',()=>{
  beforeAll(async()=>{assertDedicatedTestDatabase(config.DATABASE_URL,'Composed LIVE disable');
    if(!config.DARSHAN_PLAYBACK_AUTHORITY_FILE)throw Error('A genuine protected matching ordinary witness is required');
    await initializeDatabase();await assertOrdinaryAuthorityReady();await seedTestData();});
  afterAll(closeDatabase);
  it('accepts exact ordinary renderer evidence then restarts disabled without discarding LIVE history or admitting new grants',async()=>{
    const db=getDatabase(),screen=randomUUID(),serial='composed-'+randomUUID(),runtime=randomUUID(),contentEpoch=randomUUID();
    const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
    await db.insert(schema.screens).values({id:screen,name:'owned composed receiver',device_info:{player_capabilities:{features:['live_broadcast_v1']}}});
    await db.insert(schema.deviceCertificates).values({screen_id:screen,serial,certificate_pem:'owned synthetic certificate',public_key_pem:keys.publicKey,auth_version:'signature_v1',expires_at:new Date(Date.now()+3600_000)});
    const token=await generateTestToken(testUser.id,'SUPER_ADMIN');
    const schedule=randomUUID(),snapshot=randomUUID(),publish=randomUUID(),item=randomUUID(),source=randomUUID(),preparation=randomUUID(),presentation=randomUUID(),asset=randomUUID(),object=randomUUID(),occurrence=randomUUID(),run=randomUUID(),node=randomUUID(),admission=randomUUID();
    const epoch=JSON.parse(readFileSync(config.DARSHAN_LIVE_AUTHORITY_FILE!,'utf8')).epoch_id;
    const start=new Date(Date.now()-60_000),end=new Date(Date.now()+3600_000);
    await db.insert(schema.schedules).values({id:schedule,name:'owned LIVE publication',created_by:testUser.id,start_at:start,end_at:end});
    await db.insert(schema.liveSessions).values({id:source,name:'owned LIVE source',created_by:testUser.id,presenter_user_id:testUser.id});
    await db.insert(schema.storageObjects).values({id:object,bucket:'owned-composed-no-fetch',object_key:object,sha256:'a'.repeat(64),size:64,content_type:'image/png'});
    const manifest={version:1,presentation:{id:presentation,layout:null,items:[{id:randomUUID(),order:0,asset_id:asset,duration_seconds:15}]},assets:[{id:asset,media_id:asset,storage_object_id:object,bucket:'owned-composed-no-fetch',object_key:object,sha256:'a'.repeat(64),size:64,content_type:'image/png',render_type:'image',representation:'READY',dependencies:[],cache_key:`live_${'a'.repeat(64)}_image`}]};
    await db.insert(schema.liveFallbackPreparations).values({id:preparation,presentation_id:presentation,created_by:testUser.id,source_fingerprint:'b'.repeat(64),source_graph:{}});
    await db.insert(schema.liveFallbackPreparationAssets).values({preparation_id:preparation,asset_id:asset,media_id:asset,storage_object_id:object,sha256:'a'.repeat(64),size:64,content_type:'image/png',render_type:'image',source_type:'IMAGE',representation:'READY'});
    await db.update(schema.liveFallbackPreparations).set({state:'READY',manifest}).where(eq(schema.liveFallbackPreparations.id,preparation));
    const policy={version:1,source_kind:'LIVE',schedule_id:schedule,schedule_item_id:item,schedule_revision:1,live_session_id:source,presenter_user_id:testUser.id,policy_revision:1,microphone:false,screen_share_audio:false,start_at:start.toISOString(),end_at:end.toISOString(),priority:0,screen_ids:[screen],screen_group_ids:[],fallback:{preparation_id:preparation,source_fingerprint:'b'.repeat(64),manifest}};
    await db.insert(schema.scheduleSnapshots).values({id:snapshot,schedule_id:schedule,payload:{schedule:{id:schedule,items:[{id:item,source_kind:'LIVE',start_at:start.toISOString(),end_at:end.toISOString(),screen_ids:[screen],live_policy:policy}]}}});
    await db.insert(schema.publishes).values({id:publish,schedule_id:schedule,snapshot_id:snapshot,published_by:testUser.id});
    await db.insert(schema.publishTargets).values({publish_id:publish,screen_id:screen});
    await db.transaction(async tx=>{
      await tx.insert(schema.liveScheduleOccurrences).values({id:occurrence,schedule_id:schedule,schedule_item_id:item,reservation_token:randomUUID(),schedule_revision:1,owner_user_id:testUser.id,live_session_id:source,presenter_user_id:testUser.id,policy_revision:1,preparation_id:preparation,approval_fingerprint:'c'.repeat(64),item_fingerprint:'d'.repeat(64),frozen_policy:policy,screen_ids:[screen],capacity_slot:1,start_at:start,end_at:end,state:'PUBLISHED',publish_id:publish,published_at:new Date()});
      await tx.insert(schema.liveOccurrenceAssets).values({occurrence_id:occurrence,asset_id:asset,media_id:asset,storage_object_id:object,sha256:'a'.repeat(64),size:64,content_type:'image/png',render_type:'image',source_type:'IMAGE',representation:'READY'});
    });
    // Legally seeded running control-plane history: no joined SFU/RTP or physical display claim.
    await db.insert(schema.liveMediaNodes).values({id:node,managed_instance_id:randomUUID(),authority_epoch:epoch,endpoint_fingerprint:'e'.repeat(64)});
    await db.insert(schema.liveRuns).values({id:run,occurrence_id:occurrence,generation:1,authority_epoch:epoch,node_instance_id:node,runtime_slot:1,state:'RUNNING',presenter_user_id:testUser.id,presenter_session_jti:randomUUID(),presenter_runtime_session_id:randomUUID(),started_at:new Date()});
    await db.insert(schema.liveOccurrenceControls).values({occurrence_id:occurrence,generation:1,current_run_id:run});
    await db.insert(schema.liveAdmissions).values({id:admission,run_id:run,generation:1,role:'receiver',participant_id:`receiver_${screen}_${runtime}_${admission}`,screen_id:screen,certificate_serial:serial,runtime_session_id:runtime,state:'ACTIVE',last_authorized_at:new Date()});
    const request=async(api:Api,method:'GET'|'POST',path:string,body?:object,operator=false)=>{
      const timestamp=String(Date.now()),signer=createSign('RSA-SHA256');signer.update(buildDeviceRequestSignaturePayload({method,url:path,deviceId:screen,timestamp}));signer.end();
      const headers=operator?{authorization:`Bearer ${token}`}:{'x-device-serial':serial,'x-device-auth-version':'v1','x-device-timestamp':timestamp,'x-device-signature':signer.sign(keys.privateKey,'base64')};
      const response=await fetch(`http://127.0.0.1:${api.port}${path}`,{method,headers:{'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});return{status:response.status,body:await response.json() as any};
    };
    const target=async(id:string)=>(await db.select().from(schema.playbackTransitionTargets).where(and(eq(schema.playbackTransitionTargets.operation_id,id),eq(schema.playbackTransitionTargets.screen_id,screen))))[0];
    let api:Api|undefined;
    try{
      api=await startApi(true);const livePid=api.pid;
      const down=await request(api,'POST',`/api/v1/publishes/${publish}/take-down`,{reason:'owned composed disable acceptance'},true);
      expect(down.status,JSON.stringify(down.body)).toBe(200);const operation=down.body.operation_id;expect(operation).toBeTruthy();
      const [audit]=await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id,operation));
      expect((await db.select().from(schema.liveScheduleOccurrences).where(eq(schema.liveScheduleOccurrences.id,occurrence)))[0].state).toBe('RELEASED');
      // Unreachable media is NOT a teardown proof: production reconciliation retains the old occupancy/tombstone.
      await reconcileLiveRuntime({discover:async()=>{throw Error('Owned unavailable media protocol fixture');}} as any);
      const [oldAdmission]=await db.select().from(schema.liveAdmissions).where(eq(schema.liveAdmissions.id,admission));
      expect(oldAdmission).toMatchObject({state:'REVOKING',teardown_confirmed_at:null});
      const bSchedule=randomUUID(),bSnapshot=randomUUID(),bPublish=randomUUID();
      await db.insert(schema.schedules).values({id:bSchedule,name:'new ordinary B',created_by:testUser.id,start_at:start,end_at:end});
      await db.insert(schema.scheduleSnapshots).values({id:bSnapshot,schedule_id:bSchedule,payload:{schedule:{id:bSchedule,items:[{id:randomUUID(),start_at:start.toISOString(),end_at:end.toISOString(),screen_ids:[screen],presentation:{items:[]}}]}}});
      await db.insert(schema.publishes).values({id:bPublish,schedule_id:bSchedule,snapshot_id:bSnapshot,published_by:testUser.id});await db.insert(schema.publishTargets).values({publish_id:bPublish,screen_id:screen});
      const fresh=await request(api,'GET',`/api/v1/device/${screen}/snapshot?include_urls=false`);expect(fresh.status,JSON.stringify(fresh.body)).toBe(200);
      const control=fresh.body.playback_control;expect(control.selection).toEqual({kind:'scheduled',publish_id:bPublish,snapshot_id:bSnapshot});
      const heartbeat=async(current:Api,phase:'CONTROL_ACCEPTED'|'RENDERER_APPLIED')=>request(current,'POST','/api/v1/device/heartbeat',{device_id:screen,status:'ONLINE',uptime:1,cpu_usage:0,memory_usage:0,runtime_session_id:runtime,playback_receipt:{control,phase,runtime_session_id:runtime,content_epoch:contentEpoch,selection:control.selection}});
      const accepted=await heartbeat(api,'CONTROL_ACCEPTED');expect(accepted.status,JSON.stringify(accepted.body)).toBe(200);expect(accepted.body.playback_receipt_ack).toMatchObject({accepted:true,updated_targets:1});expect(await target(operation)).toMatchObject({status:'CONTROL_ACCEPTED',renderer_applied_at:null});
      const rendered=await heartbeat(api,'RENDERER_APPLIED');expect(rendered.status,JSON.stringify(rendered.body)).toBe(200);expect(rendered.body.playback_receipt_ack).toMatchObject({accepted:true,updated_targets:1});expect(await target(operation)).toMatchObject({status:'RENDERER_APPLIED',renderer_applied_at:expect.any(Date)});
      await api.stop();api=await startApi(false);expect(api.pid).not.toBe(livePid);
      const after=await request(api,'GET',`/api/v1/device/${screen}/snapshot?include_urls=false`);expect(after.status,JSON.stringify(after.body)).toBe(200);expect(after.body.playback_control.selection).toEqual(control.selection);
      const ordinaryHeartbeat=await heartbeat(api,'RENDERER_APPLIED');expect(ordinaryHeartbeat.status,JSON.stringify(ordinaryHeartbeat.body)).toBe(200);expect(ordinaryHeartbeat.body.playback_receipt_ack.accepted).toBe(true);
      const denied=await request(api,'POST',`/api/v1/device/${screen}/live-admissions`,{request_id:randomUUID(),runtime_session_id:runtime,publish_id:publish,schedule_item_id:item,run_id:run,generation:1,fallback:{preparation_id:preparation,source_fingerprint:'b'.repeat(64),asset_set_sha256:hashLiveFallbackAssetSet(manifest.assets),ready:true}});expect(denied.status).toBe(503);expect(denied.body.error.code).toBe('LIVE_RUNTIME_DISABLED');
      expect((await db.select().from(schema.liveAdmissions).where(eq(schema.liveAdmissions.id,admission)))[0]).toEqual(oldAdmission);
      expect((await db.select().from(schema.playbackTransitions).where(eq(schema.playbackTransitions.id,operation)))[0]).toEqual(audit);
      const receipts=await db.select().from(schema.playbackTransitionReceipts).where(eq(schema.playbackTransitionReceipts.operation_id,operation));expect(receipts.map(r=>r.phase).sort()).toEqual(['CONTROL_ACCEPTED','RENDERER_APPLIED']);expect(receipts.every(r=>r.runtime_session_id===runtime&&r.content_epoch===contentEpoch)).toBe(true);
      expect((await db.select().from(schema.liveRuns).where(eq(schema.liveRuns.id,run)))[0]).toMatchObject({state:'STOPPING',teardown_confirmed_at:null});
      expect((await db.execute(sql`SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('live_runs','live_admissions','playback_transition_receipts')`)).rows[0]).toEqual({n:3});
    }finally{await api?.stop();}
  },60000);
});

// Opted-in disposable native-player fixture. Never a production entry point.
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { initializeDatabase, closeDatabase, getDatabase, schema } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { ensureProductionStorage, PRODUCTION_BUCKETS } from '@/deployment/production-storage';
import { putObject, getS3Client } from '@/s3';
import { ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { seedTestData, testUser, testRoles } from '@/test/helpers';
import { generateAccessToken } from '@/auth/jwt';
import { createSessionRepository } from '@/db/repositories/session';
import { createServer } from '@/server';
if(process.env.NATIVE_WINDOWS_QA!=='1'||!process.env.NATIVE_QA_DIR)throw new Error('Explicit isolated native fixture only');
const root=process.env.NATIVE_QA_DIR,manifestPath=path.join(root,'manifest.json');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
assertDedicatedTestDatabase(process.env.DATABASE_URL!,'Native Windows fixture');
const ownedStorageHost=manifest.owned_minio_endpoint??'127.0.0.1',ownedStoragePort=manifest.owned_minio_port??32770,ownedStorageTls=manifest.owned_minio_use_ssl??'false';
if(!/^darshan_native_[a-f0-9]+_test$/.test(manifest.database)||decodeURIComponent(new URL(process.env.DATABASE_URL!).pathname.slice(1))!==manifest.database||ownedStorageHost!=='127.0.0.1'||!Number.isInteger(ownedStoragePort)||ownedStoragePort<1||ownedStoragePort>65535||!['true','false'].includes(ownedStorageTls)||process.env.MINIO_ENDPOINT!==ownedStorageHost||Number(process.env.MINIO_PORT)!==ownedStoragePort||(process.env.MINIO_USE_SSL??'false')!==ownedStorageTls)throw new Error('Native fixture must use the explicitly owned services');
await initializeDatabase();await ensureProductionStorage();
if(process.argv[2]==='cleanup-objects'){
  for(const bucket of PRODUCTION_BUCKETS){let token:string|undefined;do{
    const listed=await getS3Client().send(new ListObjectsV2Command({Bucket:bucket,ContinuationToken:token}));
    for(const item of listed.Contents??[])if(item.Key&&(item.Key.startsWith(manifest.object_prefix)||manifest.device_id&&item.Key.includes(manifest.device_id)))await getS3Client().send(new DeleteObjectCommand({Bucket:bucket,Key:item.Key}));
    token=listed.NextContinuationToken;
  }while(token);}
  await closeDatabase();process.exit(0);
}
if(process.argv[2]==='seed-readable-pdf'){
  const latest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  if(!latest.assets.pdf_readable){
    const bytes=fs.readFileSync(path.join(root,'pdf_readable.pdf')),id=randomUUID(),object=randomUUID(),presentation=randomUUID(),key=`${latest.object_prefix}pdf_readable.pdf`,sha=createHash('sha256').update(bytes).digest('hex');
    await putObject('media-ready',key,bytes,'application/pdf');
    await getDatabase().transaction(async tx=>{
      await tx.insert(schema.storageObjects).values({id:object,bucket:'media-ready',object_key:key,content_type:'application/pdf',size:bytes.length,sha256:sha});
      await tx.insert(schema.media).values({id,name:'NATIVE QA readable two page PDF',type:'DOCUMENT',status:'READY',created_by:testUser.id,owner_scope:'ORGANIZATION',ready_object_id:object,width:320,height:180,page_count:2});
      await tx.insert(schema.presentations).values({id:presentation,name:'NATIVE QA readable PDF',created_by:testUser.id,owner_scope:'ORGANIZATION'});
      await tx.insert(schema.presentationItems).values([1,2].map((page,index)=>({presentation_id:presentation,media_id:id,order:index,duration_seconds:4,page_number:page})));
    });
    const current=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
    current.assets.pdf_readable={media_id:id,presentation_id:presentation,object_id:object,sha256:sha,size:bytes.length,key,pages:2,mime:'application/pdf'};
    fs.writeFileSync(manifestPath,JSON.stringify(current,null,2),{mode:0o600});
  }
  console.log(JSON.stringify({asset:JSON.parse(fs.readFileSync(manifestPath,'utf8')).assets.pdf_readable}));await closeDatabase();process.exit(0);
}
if(process.argv[2]==='seed-audio-layout'){
  const asset=manifest.assets.video_audio;
  if(!asset)throw new Error('Seed the owned audio asset first');
  await getDatabase().transaction(async tx=>{
    const used=await tx.execute(sql`SELECT 1 FROM schedule_items WHERE presentation_id=${asset.presentation_id} LIMIT 1`);
    if(used.rows.length)throw new Error('Owned audio presentation is already referenced; do not rewrite it');
    const [existing]=await tx.select().from(schema.presentationSlotItems).where(eq(schema.presentationSlotItems.presentation_id,asset.presentation_id));
    if(existing){if(!existing.audio_enabled||!existing.loop_enabled)throw new Error('Unexpected existing audio slot');return;}
    const layout=randomUUID();
    await tx.insert(schema.layouts).values({id:layout,name:'NATIVE QA audible single slot',aspect_ratio:'16:9',spec:{slots:[{id:'main',x:0,y:0,w:1,h:1,z:0,fit:'contain',audio_enabled:true}]},created_by:testUser.id,owner_scope:'ORGANIZATION'});
    await tx.update(schema.presentations).set({layout_id:layout}).where(eq(schema.presentations.id,asset.presentation_id));
    await tx.delete(schema.presentationItems).where(and(eq(schema.presentationItems.presentation_id,asset.presentation_id),eq(schema.presentationItems.media_id,asset.media_id)));
    await tx.insert(schema.presentationSlotItems).values({presentation_id:asset.presentation_id,media_id:asset.media_id,slot_id:'main',order:0,duration_seconds:8,audio_enabled:true,loop_enabled:true,fit_mode:'contain'});
  });
  const slots=await getDatabase().select({id:schema.presentationSlotItems.id,media_id:schema.presentationSlotItems.media_id,audio_enabled:schema.presentationSlotItems.audio_enabled,loop_enabled:schema.presentationSlotItems.loop_enabled}).from(schema.presentationSlotItems).where(eq(schema.presentationSlotItems.presentation_id,asset.presentation_id));
  console.log(JSON.stringify({presentation_id:asset.presentation_id,slots}));await closeDatabase();process.exit(0);
}
if(process.argv[2]==='seed-audio'){
  const latest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  if(!latest.assets.video_audio){
    const bytes=fs.readFileSync(path.join(root,'video_audio.mp4')),id=randomUUID(),object=randomUUID(),presentation=randomUUID(),key=`${latest.object_prefix}video_audio.mp4`,sha=createHash('sha256').update(bytes).digest('hex');
    await putObject('media-ready',key,bytes,'video/mp4');
    await getDatabase().transaction(async tx=>{
      await tx.insert(schema.storageObjects).values({id:object,bucket:'media-ready',object_key:key,content_type:'video/mp4',size:bytes.length,sha256:sha});
      await tx.insert(schema.media).values({id,name:'NATIVE QA quiet audio video',type:'VIDEO',status:'READY',created_by:testUser.id,owner_scope:'ORGANIZATION',ready_object_id:object,width:320,height:180,duration_seconds:2});
      await tx.insert(schema.presentations).values({id:presentation,name:'NATIVE QA video with quiet audio',created_by:testUser.id,owner_scope:'ORGANIZATION'});
      const layout=randomUUID();
      await tx.insert(schema.layouts).values({id:layout,name:'NATIVE QA audible single slot',aspect_ratio:'16:9',spec:{slots:[{id:'main',x:0,y:0,w:1,h:1,z:0,fit:'contain',audio_enabled:true}]},created_by:testUser.id,owner_scope:'ORGANIZATION'});
      await tx.update(schema.presentations).set({layout_id:layout}).where(eq(schema.presentations.id,presentation));
      await tx.insert(schema.presentationSlotItems).values({presentation_id:presentation,media_id:id,slot_id:'main',order:0,duration_seconds:8,audio_enabled:true,loop_enabled:true,fit_mode:'contain'});
    });
    // Merge only our new asset into the latest manifest; preserve concurrent
    // native operation/publication history owned by the root operator.
    const current=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
    current.assets.video_audio={media_id:id,presentation_id:presentation,object_id:object,sha256:sha,size:bytes.length,key,mime:'video/mp4',duration_seconds:2,audio:'AAC mono 440Hz quiet test tone'};
    fs.writeFileSync(manifestPath,JSON.stringify(current,null,2),{mode:0o600});
  }
  console.log(JSON.stringify({asset:JSON.parse(fs.readFileSync(manifestPath,'utf8')).assets.video_audio}));
  await closeDatabase();process.exit(0);
}
if(process.argv[2]==='seed-extra'){
  for(const spec of [{name:'pdf',extension:'pdf',type:'DOCUMENT' as const,contentType:'application/pdf',pageCount:2},
    {name:'video',extension:'mp4',type:'VIDEO' as const,contentType:'video/mp4',pageCount:null}]){
    if(manifest.assets?.[spec.name])continue;
    const bytes=fs.readFileSync(path.join(root,`${spec.name}.${spec.extension}`)),id=randomUUID(),object=randomUUID(),presentation=randomUUID(),key=`${manifest.object_prefix}${spec.name}.${spec.extension}`,sha=createHash('sha256').update(bytes).digest('hex');
    await putObject('media-ready',key,bytes,spec.contentType);
    await getDatabase().transaction(async tx=>{
      await tx.insert(schema.storageObjects).values({id:object,bucket:'media-ready',object_key:key,content_type:spec.contentType,size:bytes.length,sha256:sha});
      await tx.insert(schema.media).values({id,name:`NATIVE QA ${spec.name}`,type:spec.type,status:'READY',created_by:testUser.id,owner_scope:'ORGANIZATION',ready_object_id:object,width:320,height:180,duration_seconds:spec.type==='VIDEO'?2:null,page_count:spec.pageCount});
      await tx.insert(schema.presentations).values({id:presentation,name:`NATIVE QA ${spec.name}`,created_by:testUser.id,owner_scope:'ORGANIZATION'});
      await tx.insert(schema.presentationItems).values(Array.from({length:spec.pageCount??1},(_,index)=>({presentation_id:presentation,media_id:id,order:index,duration_seconds:spec.type==='VIDEO'?8:4,page_number:spec.pageCount?index+1:null})));
    });
    manifest.assets[spec.name]={media_id:id,presentation_id:presentation,object_id:object,sha256:sha,size:bytes.length,key,pages:spec.pageCount};
  }
  fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2),{mode:0o600});
  console.log(JSON.stringify({seeded:['pdf','video'],assets:{pdf:manifest.assets.pdf,video:manifest.assets.video}}));
  await closeDatabase();process.exit(0);
}
await seedTestData();
if(!manifest.assets){
  manifest.assets={};
  for(const name of ['A','B','default']){
    const bytes=fs.readFileSync(path.join(root,`${name}.png`)),id=randomUUID(),object=randomUUID(),presentation=randomUUID(),key=`${manifest.object_prefix}${name}.png`,sha=createHash('sha256').update(bytes).digest('hex');
    await putObject('media-ready',key,bytes,'image/png');
    await getDatabase().insert(schema.storageObjects).values({id:object,bucket:'media-ready',object_key:key,content_type:'image/png',size:bytes.length,sha256:sha});
    await getDatabase().insert(schema.media).values({id,name:`NATIVE QA ${name}`,type:'IMAGE',status:'READY',created_by:testUser.id,owner_scope:'ORGANIZATION',ready_object_id:object,width:640,height:360});
    await getDatabase().insert(schema.presentations).values({id:presentation,name:`NATIVE QA ${name}`,created_by:testUser.id,owner_scope:'ORGANIZATION'});
    await getDatabase().insert(schema.presentationItems).values({presentation_id:presentation,media_id:id,order:0,duration_seconds:30});
    manifest.assets[name]={media_id:id,presentation_id:presentation,object_id:object,sha256:sha,size:bytes.length,key};
  }
  await getDatabase().insert(schema.settings).values({key:'default_media_id',value:manifest.assets.default.media_id});
}
const issued=await generateAccessToken(testUser.id,testUser.email,testRoles.SUPER_ADMIN.id,'SUPER_ADMIN',null,{expiresInSeconds:8*3600});
await createSessionRepository().create({user_id:testUser.id,access_jti:issued.jti,expires_at:issued.expiresAt});
fs.writeFileSync(path.join(root,'admin-token'),issued.token,{mode:0o600});
const gateway=https.createServer({cert:fs.readFileSync(process.env.TLS_CERT_PATH!),key:fs.readFileSync(process.env.TLS_KEY_PATH!),minVersion:'TLSv1.2'},(request,reply)=>{
  // Local-file-only fault control, limited to this fixture's object namespace.
  // API/control TLS and all other object paths remain independent of the fault.
  let ownedMediaRequest=false;
  try {
    const pathname=decodeURIComponent(new URL(request.url??'/', 'https://native-qa.invalid').pathname);
    ownedMediaRequest=PRODUCTION_BUCKETS.some(bucket=>pathname.startsWith(`/${bucket}/${manifest.object_prefix}`));
  } catch { /* The upstream retains normal handling for malformed paths. */ }
  if(ownedMediaRequest&&fs.existsSync(path.join(root,'gateway-media-unavailable'))){
    request.resume();reply.writeHead(503,{'content-type':'text/plain','cache-control':'no-store'});
    reply.end('Owned native QA media temporarily unavailable');return;
  }
  // S3 signatures bind Host and the exact original path/query. Preserve both.
  const storageTls=ownedStorageTls==='true';
  const upstream=(storageTls?https:http).request({hostname:ownedStorageHost,port:ownedStoragePort,...(storageTls?{rejectUnauthorized:true,minVersion:'TLSv1.2' as const}:{}),method:request.method,path:request.url,headers:request.headers},response=>{reply.writeHead(response.statusCode??502,response.headers);response.pipe(reply);});
  upstream.on('error',()=>{if(!reply.headersSent)reply.writeHead(502);reply.end();});request.pipe(upstream);
});
await new Promise<void>(resolve=>gateway.listen(manifest.media_port,manifest.host,resolve));
// BEGIN owned native completion response-loss hook (fixture only)
function interruptOwnedPairingCompletion(root: string, manifest: any, request: any, reply: any, payload: any): boolean {
  if(request.method!=='POST'||request.routeOptions?.url!=='/api/v1/device-pairing/complete'||reply.statusCode!==201)return false;
  const marker=path.join(root,'drop-completion-response-once'),consumed=marker+'.consumed';
  try {
    if(path.resolve(manifest.fixture_dir)!==path.resolve(root)||!path.basename(root).startsWith('darshan-native-windows-qa-')||!fs.existsSync(marker)||fs.existsSync(consumed))return false;
    const current=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
    if(current.fixture_dir!==manifest.fixture_dir||current.fixture_id!==manifest.fixture_id||current.database!==manifest.database)return false;
    const info=fs.lstatSync(marker);
    if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.size>1024||(info.mode&0o077)!==0||typeof process.getuid==='function'&&info.uid!==process.getuid())return false;
    const fd=fs.openSync(marker,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    let intent: any;
    try { const held=fs.fstatSync(fd);if(held.ino!==info.ino||held.dev!==info.dev)return false;intent=JSON.parse(fs.readFileSync(fd,'utf8')); } finally {fs.closeSync(fd);}
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(intent.device_id)||intent.device_id===current.device_id||!Array.isArray(current.extra_owned_deviceids)||!current.extra_owned_deviceids.includes(intent.device_id))return false;
    const response=typeof payload==='string'?JSON.parse(payload):Buffer.isBuffer(payload)?JSON.parse(payload.toString('utf8')):payload;
    if(response?.success!==true||response.device_id!==intent.device_id||request.body?.device_id!==intent.device_id||typeof response.certificate!=='string'||typeof response.completion_request_id!=='string'||!reply.raw.socket||reply.raw.headersSent)return false;
    const latest=fs.lstatSync(marker);if(latest.ino!==info.ino||latest.dev!==info.dev||latest.mtimeMs!==info.mtimeMs)return false;
    // Exactly one successful committed response consumes this explicit device-owned marker.
    fs.renameSync(marker,consumed);
    const proof={schema_version:1,device_id:intent.device_id,completion_request_id:response.completion_request_id,certificate_sha256:createHash('sha256').update(response.certificate).digest('hex'),status_code:201,cut_at:new Date().toISOString(),classification:'Actual committed response lost before send; fixture-only single device'};
    fs.writeFileSync(path.join(root,'native-interrupted-completion-cut.json'),JSON.stringify(proof),{flag:'wx',mode:0o600});
    reply.hijack();reply.raw.socket.destroy();return true;
  } catch { return false; }
}
// END owned native completion response-loss hook
const server=await createServer({startOutboxDispatcher:true,startAuthorityReconciliation:true,startAvailabilityMonitor:true});
server.addHook('onSend',async(request,reply,payload)=>{interruptOwnedPairingCompletion(root,manifest,request,reply,payload);return payload;});
await server.listen({host:manifest.host,port:manifest.api_port});
manifest.pid=process.pid;manifest.started_at=new Date().toISOString();manifest.admin_token_path=path.join(root,'admin-token');
fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2),{mode:0o600});
console.log(JSON.stringify({ready:true,api:manifest.api_base,media:manifest.media_base,database:manifest.database,pid:process.pid}));
let stopping=false;
const stop=async()=>{if(stopping)return;stopping=true;await server.close();await new Promise<void>(resolve=>gateway.close(()=>resolve()));await closeDatabase();process.exit(0);};
process.on('SIGTERM',()=>void stop());process.on('SIGINT',()=>void stop());

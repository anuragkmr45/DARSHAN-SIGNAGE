#!/usr/bin/env node
// Bounded LOCAL contract: exact owned fixture subset, verified TLS, new shadow bucket only.
import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import {createHash, randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 3 || process.argv[2] !== '--run-owned-contract') throw Error('Explicit --run-owned-contract required');
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const fixture='/tmp/darshan-native-windows-qa-iwh7n1i3';
const task='/tmp/darshan-site-time-qa-20261129';
const output=path.join(repo,'docs/qa/offline-site-time-2026-11-29/s3-backup-restore-result.json');
const runId=randomUUID(), bucket='darshan-restore-qa-'+runId.replaceAll('-','');
const runRoot=path.join(task,'s3-restore-'+runId);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function jsonPrivate(filename){const s=await fs.lstat(filename);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Private owned fixture metadata required');return JSON.parse(await fs.readFile(filename,'utf8'));}
const m=await jsonPrivate(path.join(fixture,'manifest.json'));
const env=await jsonPrivate(path.join(fixture,'environment.json'));
const owned=await jsonPrivate(path.join(task,'minio-env.json'));
if(m.fixture_dir!==fixture || m.owned_minio_endpoint!=='127.0.0.1'||m.owned_minio_port!==32778||
 owned.owner!=='darshan-site-time-qa-20261129'||!/^darshan-site-time-minio-[a-f0-9]+$/.test(owned.name)||
 owned.MINIO_ENDPOINT!=='127.0.0.1'||Number(owned.MINIO_PORT)!==32778||
 m.object_prefix!==`native-qa/${m.fixture_id}/`||!/^native-qa\/[a-f0-9]{12}\/$/.test(m.object_prefix)||
 env.CA_CERT_PATH!==path.join(fixture,'ca.crt'))throw Error('Exact owned MinIO/native fixture mismatch');
try{await fs.lstat(output);throw Error('Existing public evidence preserved');}catch(e){if(e.code!=='ENOENT')throw e;}
await fs.mkdir(runRoot,{mode:0o700});
const require=createRequire(path.join(repo,'darshan-server/package.json'));
const sdk=require('@aws-sdk/client-s3');
const {NodeHttpHandler}=require('@smithy/node-http-handler');
const agent=new https.Agent({ca:await fs.readFile(env.CA_CERT_PATH),rejectUnauthorized:true,minVersion:'TLSv1.2',maxSockets:1});
const client=new sdk.S3Client({endpoint:'https://192.168.1.9:18787',region:'us-east-1',forcePathStyle:true,maxAttempts:1,
 credentials:{accessKeyId:owned.MINIO_ACCESS_KEY,secretAccessKey:owned.MINIO_SECRET_KEY},
 requestHandler:new NodeHttpHandler({httpsAgent:agent,connectionTimeout:3000,requestTimeout:10000})});
const result={schema_version:1,status:'FAIL',classification:'Actual owned S3 HTTPS backup/restore subset; not deployed six-role recovery',
 endpoint:'https://192.168.1.9:18787',tls:{rejectUnauthorized:true,minimum:'TLSv1.2',ca_sha256:sha(await fs.readFile(env.CA_CERT_PATH)),
 upstream_scope:'Existing fixed gateway terminates TLS; final same-host127.0.0.1:32778 hop is plaintext in this isolated fixture'},
 run_id:runId,started_at:new Date().toISOString(),source_fixture_id:m.fixture_id,source_prefix:m.object_prefix,
 scope:'Explicit bounded A/B/default immutable fixture objects only; source buckets/objects never modified; no PostgreSQL rehearsal repeated',
 limits:{objects:3,per_object_bytes:4*1024*1024,total_bytes:12*1024*1024,request_timeout_ms:10000,max_attempts:1,max_sockets:1},
 objects:[],cleanup:{status:'NOT_CREATED'},not_run:['All-bucket/object-version/delete-marker restoration','Storage-object DB authority/catalog restore or rewritten object IDs','Deployed six-role recovery, physical media playback or site NTP','Bucket policies/ACL/retention/object-lock/encryption-key restore']};
const state={owner:'site-time-s3-restore-contract.mjs',run_id:runId,bucket,created:false,planned_keys:[],written_keys:[]};
const persist=()=>fs.writeFile(path.join(runRoot,'ownership.json'),JSON.stringify(state,null,2)+'\n',{mode:0o600});
const sortedTags=tags=>(tags??[]).map(x=>({Key:x.Key,Value:x.Value})).sort((a,b)=>a.Key.localeCompare(b.Key));
function metadata(h){return {ContentType:h.ContentType??null,ContentEncoding:h.ContentEncoding??null,ContentDisposition:h.ContentDisposition??null,
 CacheControl:h.CacheControl??null,ContentLanguage:h.ContentLanguage??null,Expires:h.Expires?.toISOString()??null,
 Metadata:Object.fromEntries(Object.entries(h.Metadata??{}).sort(([a],[b])=>a.localeCompare(b)))};}
async function readBody(response){const chunks=[];let length=0;try{for await(const c of response.Body){length+=c.length;if(length>result.limits.per_object_bytes)throw Error('Object body exceeded budget');chunks.push(c);}return Buffer.concat(chunks);}finally{response.Body?.destroy?.();}}
const request=(Command,params)=>client.send(new Command(params),{abortSignal:AbortSignal.timeout(12000)});
try{
 const baseline=await request(sdk.ListBucketsCommand,{});
 const names=(baseline.Buckets??[]).map(x=>x.Name).sort();
 if(names.includes(bucket)||!names.includes('media-ready'))throw Error('Shadow bucket collision or missing owned source bucket');
 result.baseline={bucket_count:names.length,bucket_names_sha256:sha(JSON.stringify(names)),shadow_bucket_absent:true};
 const assets=['A','B','default'].map(label=>({label,...m.assets?.[label]}));
 if(assets.some(a=>!a.key?.startsWith(m.object_prefix)||!/^[a-f0-9]{64}$/.test(a.sha256)||!Number.isSafeInteger(a.size)||a.size<1||a.size>result.limits.per_object_bytes))throw Error('Immutable source asset manifest/budget mismatch');
 if(assets.reduce((n,a)=>n+a.size,0)>result.limits.total_bytes)throw Error('Subset exceeded total budget');
 const backups=[];
 // Snapshot and verify the entire subset BEFORE creating a shadow bucket.
 for(const asset of assets){
  const p={Bucket:'media-ready',Key:asset.key};
  const head=await request(sdk.HeadObjectCommand,p);
  if(head.ContentLength!==asset.size)throw Error('Source manifest size mismatch');
  const exact={...p,...(head.VersionId?{VersionId:head.VersionId}:{})};
  const original=await request(sdk.GetObjectCommand,exact), bytes=await readBody(original);
  if(bytes.length!==asset.size||sha(bytes)!==asset.sha256)throw Error('Source manifest digest mismatch');
  const tags=sortedTags((await request(sdk.GetObjectTaggingCommand,exact)).TagSet);
  const after=await request(sdk.HeadObjectCommand,p);
  if(after.ETag!==head.ETag||after.ContentLength!==head.ContentLength||String(after.VersionId)!==String(head.VersionId)||
    JSON.stringify(metadata(after))!==JSON.stringify(metadata(head)))throw Error('Source changed during backup; no restore claim');
  await fs.writeFile(path.join(runRoot,asset.label+'.backup'),bytes,{mode:0o600,flag:'wx'});
  backups.push({asset,head,bytes,tags,metadata:metadata(head)});
 }
 state.planned_keys=backups.map(({asset})=>'restore/'+runId+'/'+asset.label);await persist();
 await request(sdk.CreateBucketCommand,{Bucket:bucket});state.created=true;await persist();
 await request(sdk.PutBucketTaggingCommand,{Bucket:bucket,Tagging:{TagSet:[{Key:'owner',Value:state.owner},{Key:'run-id',Value:runId}]}});
 for(const backup of backups){
  const {asset,head,tags}=backup, key='restore/'+runId+'/'+asset.label;
  const bytes=await fs.readFile(path.join(runRoot,asset.label+'.backup'));
  if(sha(bytes)!==asset.sha256)throw Error('Backup bytes changed before restore');
  const upload={Bucket:bucket,Key:key,Body:bytes,ContentLength:bytes.length,Metadata:head.Metadata};
  for(const name of ['ContentType','ContentEncoding','ContentDisposition','CacheControl','ContentLanguage','Expires'])if(head[name]!==undefined)upload[name]=head[name];
  const put=await request(sdk.PutObjectCommand,upload);state.written_keys.push(key);await persist();
  if(tags.length)await request(sdk.PutObjectTaggingCommand,{Bucket:bucket,Key:key,Tagging:{TagSet:tags}});
  const target=await request(sdk.GetObjectCommand,{Bucket:bucket,Key:key}), restored=await readBody(target);
  const restoredHead=await request(sdk.HeadObjectCommand,{Bucket:bucket,Key:key});
  const restoredTags=sortedTags((await request(sdk.GetObjectTaggingCommand,{Bucket:bucket,Key:key})).TagSet);
  if(!restored.equals(bytes)||sha(restored)!==asset.sha256||JSON.stringify(metadata(restoredHead))!==JSON.stringify(backup.metadata)||JSON.stringify(restoredTags)!==JSON.stringify(tags))throw Error('Restored bytes/metadata/tags differ');
  result.objects.push({fixture_asset:asset.label,source_bucket:'media-ready',source_key:asset.key,source_object_id:asset.object_id,
   bytes:bytes.length,sha256:asset.sha256,metadata:backup.metadata,tags,source_version_id:head.VersionId??null,
   restored_version_id:put.VersionId??null,version_scope:'New shadow object IDs/version IDs, not preserved storage authority; current manifest-bound bytes only',
   bytes_equal:true,metadata_equal:true,tags_equal:true});
 }
 result.status='PASS';
}catch(error){result.failure={name:String(error.name??'Error').slice(0,80),http_status:error.$metadata?.httpStatusCode??null,
 reason:error.$metadata?'S3 request failed; no signed URL/credentials logged':String(error.message).slice(0,180)};}
finally{
 if(state.created){
  try{
   const tags=(await request(sdk.GetBucketTaggingCommand,{Bucket:bucket})).TagSet??[];
   if(!tags.some(x=>x.Key==='run-id'&&x.Value===runId)||!tags.some(x=>x.Key==='owner'&&x.Value===state.owner))throw Error('Shadow ownership tags changed; preserve unknown content');
   const listed=await request(sdk.ListObjectsV2Command,{Bucket:bucket,MaxKeys:100});
   if(listed.IsTruncated||(listed.Contents??[]).some(x=>!state.planned_keys.includes(x.Key)))throw Error('Unknown shadow objects found; preserve bucket');
   // Include planned keys: a committed PUT whose response was lost is still owned.
   for(const Key of state.planned_keys)await request(sdk.DeleteObjectCommand,{Bucket:bucket,Key:Key});
   const empty=await request(sdk.ListObjectsV2Command,{Bucket:bucket,MaxKeys:1});
   if((empty.Contents??[]).length)throw Error('Shadow bucket not empty');
   await request(sdk.DeleteBucketCommand,{Bucket:bucket});state.deleted=true;await persist();
   result.cleanup={status:'PASS',shadow_objects_removed:true,shadow_bucket_removed:true,source_objects_modified:false};
  }catch(error){result.status='FAIL';result.cleanup={status:'FAILED_PRESERVED',http_status:error.$metadata?.httpStatusCode??null,reason:error.$metadata?'S3 cleanup request failed':String(error.message).slice(0,180)};}
 }
 client.destroy();agent.destroy();result.ended_at=new Date().toISOString();
 await fs.writeFile(path.join(runRoot,'result.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});
 await fs.writeFile(output,JSON.stringify(result,null,2)+'\n',{mode:0o644,flag:'wx'});
}
console.log(JSON.stringify({status:result.status,object_count:result.objects.length,cleanup:result.cleanup.status,evidence:output}));
if(result.status!=='PASS')process.exitCode=1;

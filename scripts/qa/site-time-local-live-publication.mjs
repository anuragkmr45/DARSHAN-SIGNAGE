#!/usr/bin/env node
// Root-coordinated owned native-fixture Live publication through actual REST.
import https from 'node:https';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const resume=process.argv[2]==='--resume-owned-native-live',reuseSource=process.argv[2]==='--fresh-window-owned-native-live';
if(!resume&&!reuseSource&&process.argv[2]!=='--prepare-owned-native-live')throw Error('Explicit owned native fixture guard required');
const requestedWindowSeconds=Number(process.argv.find(x=>x.startsWith('--window-seconds='))?.split('=')[1]??(reuseSource?600:300));
if(!Number.isSafeInteger(requestedWindowSeconds)||requestedWindowSeconds<60||requestedWindowSeconds>600)throw Error('Owned independent window must be60..600seconds');
const root=resolve(process.argv[3]??'');
if(!/^\/tmp\/darshan-native-windows-qa-[a-z0-9]+$/.test(root))throw Error('Owned native fixture required');
const m=JSON.parse(await readFile(resolve(root,'manifest.json'),'utf8'));
const env=JSON.parse(await readFile(resolve(root,'environment.json'),'utf8'));
const tokenFile=resolve(root,'admin-token'),info=await stat(tokenFile);
if(info.mode&0o077)throw Error('Private admin token permissions required');
const token=(await readFile(tokenFile,'utf8')).trim(),ca=await readFile(env.CA_CERT_PATH??env.TLS_CA_PATH??env.DEVICE_CA_CERT_PATH??process.env.OWNED_NATIVE_CA_FILE??'');
const base=new URL(m.api_base);if(base.protocol!=='https:'||base.hostname!=='192.168.1.9')throw Error('Exact owned HTTPS fixture required');
const unwrap=o=>o?.success===true&&o.data!==undefined?o.data:o;
async function request(path,body){return new Promise((ok,bad)=>{const req=https.request(new URL('/api/v1'+path,base),{method:body===undefined?'GET':'POST',ca,rejectUnauthorized:true,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'}},res=>{let chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>{try{const data=JSON.parse(Buffer.concat(chunks));if(!res.statusCode||res.statusCode>=400)throw Error(`Owned API ${res.statusCode} ${data?.error?.code??'UNKNOWN'}`);ok(unwrap(data));}catch(e){bad(e);}});});req.setTimeout(15000,()=>req.destroy(Error('Owned API deadline')));req.on('error',bad);if(body!==undefined)req.write(JSON.stringify(body));req.end();});}
const candidate=execFileSync('git',['-c','safe.directory='+resolve(fileURLToPath(new URL('../..',import.meta.url))),'rev-parse','HEAD'],{cwd:resolve(fileURLToPath(new URL('../..',import.meta.url))),encoding:'utf8'}).trim();
const screenIds=[m.device_id];
try{
 const file=resolve(root,'receiver_inventory/additional-192-168-1-3.json');const metadataInfo=await stat(file);
 if((metadataInfo.mode&0o077)!==0||metadataInfo.uid!==process.getuid())throw Error('Private owned additional receiver metadata required');
 const extra=JSON.parse(await readFile(file,'utf8'));
 if(extra.fixture_id!==m.fixture_id||extra.physical_receiver!==true||extra.address!=='192.168.1.3'||extra.hostname!=='LAPTOP-U0GRIOQL'||extra.source_commit!==candidate||!/^S-1-5-21-/.test(extra.sid??'')||!Number.isInteger(extra.session_id)||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(extra.device_id??'')||extra.device_id===m.device_id)throw Error('Owned distinct physical receiver metadata mismatch');
 screenIds.push(extra.device_id);
}catch(error){if(error?.code!=='ENOENT')throw error;}
const fresh={version:1,owner:'site-time-local-live-publication.mjs',run_id:randomUUID(),created_at:new Date().toISOString(),status:'PREPARING',screen_id:m.device_id,screen_ids:screenIds};
const output=resolve(root,'owned-live-publication.json');
const prior=reuseSource?JSON.parse(await readFile(output,'utf8')):null;
if(reuseSource&&(prior.owner!=='site-time-local-live-publication.mjs'||!prior.source_id||!prior.preparation_id||!prior.publication||JSON.stringify(prior.screen_ids)!==JSON.stringify(screenIds)))throw Error('Exact prior owned published audience required for a fresh independent window');
const own=resume?JSON.parse(await readFile(output,'utf8')):reuseSource?{...fresh,source_id:prior.source_id,preparation_id:prior.preparation_id,reused_source_from_run:prior.run_id,previous_schedule_id:prior.schedule_id,previous_publish_id:prior.publication.publish_id}:fresh;
if(resume&&(own.owner!=='site-time-local-live-publication.mjs'||JSON.stringify(own.screen_ids)!==JSON.stringify(screenIds)||own.publication))throw Error('Owned unpublished exact audience state required to resume');
try{const prior=JSON.parse(await readFile(output,'utf8'));if(prior.owner!=='site-time-local-live-publication.mjs'||!prior.run_id)throw Error('Refuse overwrite of unowned Live state');await writeFile(resolve(root,'owned-live-publication-attempt-'+prior.run_id+'.json'),JSON.stringify(prior,null,2)+'\n',{mode:0o600,flag:'wx'});}catch(error){if(error?.code!=='ENOENT'&&error?.code!=='EEXIST')throw error;}
const persist=()=>writeFile(output,JSON.stringify(own,null,2)+'\n',{mode:0o600});
try{
 if(!m.device_id||!m.assets?.default?.presentation_id)throw Error('Owned paired device and default presentation required');
 for(const screenId of screenIds){const screen=await request('/screens/'+screenId);if(screen.id!==screenId)throw Error('Owned receiver API identity mismatch');}
 const me=await request('/auth/me');const actor=me.user?.id??me.id;if(!actor)throw Error('Owned actor identity absent');
 let preparation=(resume||reuseSource)?await request(`/live-fallback-preparations/${own.preparation_id}`):await request('/live-fallback-preparations',{presentation_id:m.assets.default.presentation_id});own.preparation_id=preparation.id;await persist();
 const deadline=Date.now()+90000;
 while(preparation.state!=='READY'){if(preparation.state==='FAILED'||Date.now()>deadline)throw Error('Actual fallback preparation not ready');await new Promise(r=>setTimeout(r,500));preparation=await request(`/live-fallback-preparations/${preparation.id}`);}
 const preview=await request(`/live-fallback-preparations/${preparation.id}/preview`);
 own.fallback_downloads=[];
 for(const download of preview.downloads??[]){
  const url=new URL(download.url);if(url.protocol!=='https:'||url.hostname!=='192.168.1.9'||url.port!=='18787'||url.username||url.password)throw Error('Fresh fallback download must use strict owned HTTPS18787');
  const bytes=await new Promise((ok,bad)=>{const req=https.get(url,{ca,rejectUnauthorized:true},res=>{const chunks=[];let size=0;res.on('data',b=>{size+=b.length;if(size>32*1024*1024){req.destroy(Error('Owned fallback size bound'));return;}chunks.push(b);});res.on('end',()=>res.statusCode===200?ok(Buffer.concat(chunks)):bad(Error('Owned fallback download status')));});req.on('error',bad);req.setTimeout(10000,()=>req.destroy(Error('Owned fallback download deadline')));});
  const sha=createHash('sha256').update(bytes).digest('hex');if(sha!==download.sha256||bytes.length!==download.size)throw Error('Fresh fallback bytes do not match frozen descriptor');
  own.fallback_downloads.push({asset_id:download.asset_id,origin:url.origin,sha256:sha,size:bytes.length,verified_tls:true,descriptor_match:true});
 }
 if(!own.fallback_downloads.length)throw Error('Actual fallback downloads required');
 own.preparation_status=preparation.state;own.fallback_asset_set_sha256=preparation.asset_set_sha256;own.fallback_source_fingerprint=preparation.source_fingerprint;own.fallback_asset_count=preparation.manifest?.assets?.length;await persist();
 const source=(resume||reuseSource)?{id:own.source_id}:await request('/live-sessions',{name:`OWNED local Live ${own.run_id}`,description:own.owner,presenter_user_id:actor,microphone:false,screen_share_audio:false,is_active:true});own.source_id=source.id;await persist();
 const now=Date.now();const previousSchedule=reuseSource?await request(`/schedules/${prior.schedule_id}`):null;const windowStart=now+15000;const windowEnd=windowStart+requestedWindowSeconds*1000;const schedule=resume?await request(`/schedules/${own.schedule_id}`):await request('/schedules',{name:`OWNED local Live ${own.run_id}`,description:own.owner,timezone:'Asia/Kolkata',start_at:new Date(windowStart).toISOString(),end_at:new Date(windowEnd).toISOString(),owner_scope:'ORGANIZATION'});own.schedule_id=schedule.id;own.window_start_at=schedule.start_at;own.window_end_at=schedule.end_at;await persist();
 const item=resume?{id:own.schedule_item_id}:await request(`/schedules/${schedule.id}/items`,{source_kind:'LIVE',live_session_id:source.id,presentation_id:m.assets.default.presentation_id,start_at:schedule.start_at,end_at:schedule.end_at,screen_ids:screenIds,screen_group_ids:[],priority:0});own.schedule_item_id=item.id;await persist();
 const body={schedule_id:schedule.id,fallback_preparation_ids:{[m.assets.default.presentation_id]:preparation.id}};
 const preflight=await request('/schedules/live-preflight',body);
 if(preflight.items?.length!==1||JSON.stringify([...preflight.items[0].screen_ids].sort())!==JSON.stringify([...screenIds].sort()))throw Error('Reviewed Live audience differs from exact owned physical receivers');
 const publication=await request(`/schedules/${schedule.id}/publish`,{fallback_preparation_ids:body.fallback_preparation_ids,expected_live_fingerprint:preflight.approval_fingerprint});own.publication=publication;own.actor_id=actor;const occurrences=await request(`/live-occurrences?from=${encodeURIComponent(schedule.start_at)}&until=${encodeURIComponent(schedule.end_at)}&page_size=100`);const occurrence=occurrences.items?.find(row=>row.publish_id===publication.publish_id&&row.schedule_item_id===own.schedule_item_id);if(!occurrence)throw Error('Published actual Live occurrence absent');own.occurrence_id=occurrence.id;own.status='PUBLISHED';await persist();
 console.log(JSON.stringify({status:own.status,owned_private_state:output,schedule_id:own.schedule_id,publish_id:publication.publish_id,occurrence_id:own.occurrence_id,actor_id:own.actor_id,screen_ids:screenIds}));
}catch(error){own.status='FAILED';own.error=String(error?.message??'Owned Live preparation failed').slice(0,200);await persist();console.error(own.error);process.exitCode=1;}

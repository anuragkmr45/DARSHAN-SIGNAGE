import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitForMediaSiteTime } from '../src/site-time-wait.js';
import { supervise } from '../src/supervisor.js';
const waiting={schema_version:1,status:'waiting',reason:'SOURCE_UNAVAILABLE',expected_source:'192.0.2.10',actual_source:null,offset_ms:null,error_bound_ms:null,sample_age_ms:null,utc_accuracy:'unknown',config_revision:'fixture-v1',retry_after_ms:5000};
test('media startup diagnostics stay available and stop cleanly before SFU spawn',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'darshan-owned-time-start-')),marker=path.join(root,'unexpected-sfu');const abort=new AbortController();let entered,address;const ready=new Promise(resolve=>{entered=resolve});
 const pending=supervise({env:{DARSHAN_MEDIA_AUTHORITY_MODE:'backend'},sfuCommand:[process.execPath,'-e',`require('fs').writeFileSync(${JSON.stringify(marker)},'started')`],signal:abort.signal,timeWaitOptions:{port:0,probe:()=>waiting,onListening:value=>{address=value;entered()}}});
 try{await ready;assert.equal((await fetch(address+'/api/v1/health/live')).status,200);assert.equal((await fetch(address+'/api/v1/health/ready')).status,503);const request=await fetch(address+'/internal/admissions',{method:'POST',body:'{}'});assert.equal(request.status,503);assert.equal((await request.json()).error,'TIME_SYNC_REQUIRED');assert.equal(fs.existsSync(marker),false);abort.abort();await assert.rejects(pending,error=>error.name==='AbortError');await assert.rejects(fetch(address+'/api/v1/time-health'));assert.equal(fs.existsSync(marker),false);}finally{abort.abort();await pending.catch(()=>{});fs.rmSync(root,{recursive:true});}
});
test('media waiting listener closes before healthy runtime continuation',async()=>{let healthy=false,entered,address;const ready=new Promise(resolve=>{entered=resolve});const pending=waitForMediaSiteTime({port:0,delayMs:25,random:()=>0.5,probe:()=>healthy?{...waiting,status:'healthy'}:waiting,onListening:value=>{address=value;entered()}});await ready;healthy=true;await pending;await assert.rejects(fetch(address+'/api/v1/time-health'));});

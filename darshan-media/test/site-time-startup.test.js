import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitForMediaSiteTime } from '../src/site-time-wait.js';
import { supervise } from '../src/supervisor.js';
const waiting={schema_version:1,status:'waiting',reason:'SOURCE_UNAVAILABLE',expected_source:'192.0.2.10',actual_source:null,offset_ms:null,error_bound_ms:null,sample_age_ms:null,utc_accuracy:'unknown',config_revision:'fixture-v1',retry_after_ms:5000};
test('backend media startup reaches supervision validation without waiting on a missing site-time file',async()=>{
 let probeCalled=false;
 await assert.rejects(supervise({env:{DARSHAN_MEDIA_AUTHORITY_MODE:'backend',DARSHAN_SITE_TIME_CONFIG:'/missing-owned-time.json'},timeWaitOptions:{probe:()=>{probeCalled=true;return waiting}}}),/Backend supervision configuration required/);
 assert.equal(probeCalled,false);
});
test('media waiting listener closes before healthy runtime continuation',async()=>{let healthy=false,entered,address;const ready=new Promise(resolve=>{entered=resolve});const pending=waitForMediaSiteTime({port:0,delayMs:25,random:()=>0.5,probe:()=>healthy?{...waiting,status:'healthy'}:waiting,onListening:value=>{address=value;entered()}});await ready;healthy=true;await pending;await assert.rejects(fetch(address+'/api/v1/time-health'));});

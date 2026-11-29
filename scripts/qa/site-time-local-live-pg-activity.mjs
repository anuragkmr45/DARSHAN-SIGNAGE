#!/usr/bin/env node
// Bounded read-only native PG waits/blockers. SQL text is hashed INSIDE PostgreSQL.
import fs from 'node:fs';import {createRequire} from 'node:module';
const action=process.argv[2],seconds=Number(process.argv[3]??1000);
if(!['--prepare-owned-pg-activity','--run-owned-pg-activity'].includes(action)||!Number.isInteger(seconds)||seconds<10||seconds>1800)throw Error('Explicit bounded owned recorder action required');
const base='/tmp/darshan-native-windows-qa-iwh7n1i3',root='/tmp/darshan-live-resume-20261129';
const env=JSON.parse(fs.readFileSync(base+'/environment.json'));const manifest=JSON.parse(fs.readFileSync(base+'/manifest.json'));let path;try{path=new URL(env.DATABASE_URL).pathname;}catch{throw Error('Owned database URL invalid');}
if(manifest.fixture_dir!==base||!/^darshan_native_.+_test$/.test(manifest.database??'')||path!=='/'+manifest.database)throw Error('Exact owned native database required');
const runtime=JSON.parse(fs.readFileSync('/etc/darshan/sites/owned-local-live-20261129/runtime-state.json'));if(!/^[0-9a-f]{40}$/.test(runtime.source_commit??''))throw Error('Frozen source identity required');
const {Client}=createRequire('/home/hexmon/Desktop/DARSHAN-SIGNAGE-take-down-reliability/darshan-server/package.json')('pg');
const db=new Client({connectionString:env.DATABASE_URL,ssl:{ca:fs.readFileSync(env.CA_CERT_PATH),rejectUnauthorized:true},connectionTimeoutMillis:1500,query_timeout:1500,application_name:'owned-native-pg-activity'});
if(action==='--prepare-owned-pg-activity'){console.log(JSON.stringify({status:'PREPARED_NOT_STARTED',source_commit:runtime.source_commit,interval_ms:1000,bound_seconds:seconds,strict_TLS:true,query_text:'Never exported; server-side md5 only',added_PG_connections:1,implicit_reconnect:false}));process.exit(0);}
const clock=()=>({at_utc:new Date().toISOString(),monotonic_ms:Number(process.hrtime.bigint()/1000000n),boottime_ms:Math.round(parseFloat(fs.readFileSync('/proc/uptime','utf8'))*1000)});
const codes=new Set(['08000','08001','08003','08004','08006','08007','08P01','53300','53400','57P01','57P02','57P03','57014','55P03','40P01','40001','3D000','ECONNRESET','ECONNREFUSED','ETIMEDOUT']);
const safe=e=>({error_code:codes.has(e?.code)?e.code:'UNCLASSIFIED'});
const output=root+'/native-pg-activity-'+clock().monotonic_ms+'.private.jsonl';const out=fs.createWriteStream(output,{flags:'wx',mode:0o600});let stop=false;
const write=row=>out.write(JSON.stringify({source_commit:runtime.source_commit,...clock(),...row})+'\n');
db.on('error',error=>{write({event:'observer_client_error',...safe(error),stopping:true});stop=true;process.exitCode=1;});for(const s of ['SIGTERM','SIGINT'])process.on(s,()=>stop=true);
try{
 await db.connect();console.log(JSON.stringify({status:'RUNNING_BOUNDED',pid:process.pid,output,bound_seconds:seconds}));let previous=Number(process.hrtime.bigint())/1e6;const end=previous+seconds*1000;
 while(!stop&&Number(process.hrtime.bigint())/1e6<end){const began=Number(process.hrtime.bigint())/1e6;const row={gap_ms:began-previous};previous=began;
  try{row.activity=(await db.query(`SELECT pid,application_name,backend_type,state,wait_event_type,wait_event,pg_blocking_pids(pid) AS blocker_pids,md5(query) AS statement_fingerprint,(extract(epoch FROM backend_start)*1000)::text AS backend_start_epoch_ms,(extract(epoch FROM xact_start)*1000)::text AS xact_start_epoch_ms,(extract(epoch FROM query_start)*1000)::text AS query_start_epoch_ms,(extract(epoch FROM state_change)*1000)::text AS state_change_epoch_ms FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() ORDER BY pid LIMIT 128`)).rows;row.query_status='ok';}
  catch(error){Object.assign(row,safe(error));row.query_status='unavailable';}
  row.query_elapsed_ms=Number(process.hrtime.bigint())/1e6-began;write(row);await new Promise(r=>setTimeout(r,Math.max(0,1000-(Number(process.hrtime.bigint())/1e6-began))));
 }
}catch(error){write({event:'observer_stopped_on_error',...safe(error)});process.exitCode=1;}
finally{try{await db.end();}catch(error){write({event:'observer_close_error',...safe(error)});}out.end();}

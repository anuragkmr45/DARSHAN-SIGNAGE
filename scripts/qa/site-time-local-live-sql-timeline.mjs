#!/usr/bin/env node
// Owned read-only SQL timeline; no authority mutation, implicit reconnect or raw errors.
// A Client error records unavailability and exits1; only an explicit new recording restarts it.
import fs from 'node:fs';import {createRequire} from 'node:module';
const action=process.argv[2],seconds=Number(process.argv[3]??1200);
if(!['--prepare-owned-native-sql','--run-owned-native-sql'].includes(action)||!Number.isInteger(seconds)||seconds<10||seconds>1800)throw Error('Explicit bounded owned recorder action required');
const base='/tmp/darshan-native-windows-qa-iwh7n1i3',root='/tmp/darshan-live-resume-20261129';
const env=JSON.parse(fs.readFileSync(base+'/environment.json'));
const manifest=JSON.parse(fs.readFileSync(base+'/manifest.json'));let databasePath;try{databasePath=new URL(env.DATABASE_URL).pathname;}catch{throw Error('Owned database URL invalid');}
if(manifest.fixture_dir!==base||!/^darshan_native_.+_test$/.test(manifest.database??'')||databasePath!=='/'+manifest.database)throw Error('Exact owned native database required');
const runtime=JSON.parse(fs.readFileSync('/etc/darshan/sites/owned-local-live-20261129/runtime-state.json'));if(!/^[0-9a-f]{40}$/.test(runtime.source_commit??''))throw Error('Frozen source identity required');
const {Client,types}=createRequire('/home/hexmon/Desktop/DARSHAN-SIGNAGE-take-down-reliability/darshan-server/package.json')('pg');
// This fixture stores runtime UTC in timestamp-without-zone fields. Verify the
// DB timezone before observing, then prevent the recorder host timezone shifting it.
types.setTypeParser(1114,value=>value.replace(' ','T')+'Z');
const db=new Client({connectionString:env.DATABASE_URL,ssl:{ca:fs.readFileSync(env.CA_CERT_PATH),rejectUnauthorized:true},connectionTimeoutMillis:1500,query_timeout:1500,application_name:'owned-native-live-timeline'});
if(action==='--prepare-owned-native-sql'){console.log(JSON.stringify({status:'PREPARED_NOT_STARTED',source_commit:runtime.source_commit,poll_ms:500,bound_seconds:seconds,strict_TLS:true,implicit_reconnect:false,client_error_policy:'record unavailable and exit1; explicit restart required',timestamp_policy:'Owned UTC fixture; validate DB timezone, preserve UTC independent of observer TZ'}));process.exit(0);}
const clock=()=>({source_commit:runtime.source_commit,at_utc:new Date().toISOString(),monotonic_ms:Number(process.hrtime.bigint()/1000000n),boottime_ms:Math.round(parseFloat(fs.readFileSync('/proc/uptime','utf8'))*1000)});
const safeCodes=new Set(['08000','08001','08003','08004','08006','08007','08P01','53300','53400','57P01','57P02','57P03','57014','55P03','40P01','40001','3D000','ECONNRESET','ECONNREFUSED','ETIMEDOUT','FIXTURE_DB_NOT_UTC']);
const safeError=e=>({error_code:safeCodes.has(e?.code)?e.code:'UNCLASSIFIED',error_type:['Error','DatabaseError','TypeError','TimeoutError'].includes(e?.name)?e.name:'UNCLASSIFIED'});
const file=root+'/backend-admission-timeline-'+clock().monotonic_ms+'.private.jsonl';const out=fs.createWriteStream(file,{flags:'wx',mode:0o600});let stop=false;
const write=row=>out.write(JSON.stringify({...clock(),...row})+'\n');
db.on('error',error=>{write({event:'observer_database_client_error',...safeError(error),stopping:true});stop=true;process.exitCode=1;});
for(const s of ['SIGTERM','SIGINT'])process.on(s,()=>stop=true);
try{
 await db.connect();const zone=(await db.query("SELECT current_setting('TimeZone') AS timezone")).rows[0]?.timezone;
 if(!['UTC','Etc/UTC','GMT'].includes(zone))throw Object.assign(Error(),{code:'FIXTURE_DB_NOT_UTC'});
 fs.writeFileSync(root+'/current-backend-admission-timeline.private.json',JSON.stringify({output:file,pid:process.pid,started:clock(),bound_seconds:seconds})+'\n',{mode:0o600});
 console.log(JSON.stringify({status:'RUNNING_BOUNDED',pid:process.pid,output:file,bound_seconds:seconds}));
 let previous=Number(process.hrtime.bigint())/1e6;const end=previous+seconds*1000;
 while(!stop&&Number(process.hrtime.bigint())/1e6<end){const began=Number(process.hrtime.bigint())/1e6;let row={gap_ms:began-previous};previous=began;
  try{const owned=JSON.parse(fs.readFileSync(base+'/owned-live-publication.json'));row.occurrence_id=owned.occurrence_id;
   row.runs=(await db.query('SELECT id,generation,state,operation_revision,stop_reason,started_at,stopped_at,teardown_confirmed_at FROM live_runs WHERE occurrence_id=$1 ORDER BY generation',[owned.occurrence_id])).rows;
   row.admissions=(await db.query('SELECT a.id,a.run_id,a.generation,a.role,a.participant_id,a.screen_id,a.state,a.operation_revision,a.last_authorized_at,a.created_at,a.revoked_at,a.teardown_confirmed_at,o.connection,o.subscription,o.frame,o.audio,o.fallback_ready,o.fallback_reason,o.received_at FROM live_admissions a LEFT JOIN live_admission_observations o ON o.admission_id=a.id WHERE a.run_id=ANY($1::uuid[]) ORDER BY a.created_at',[row.runs.map(r=>r.id)])).rows;
   row.operations=(await db.query('SELECT kind,state,attempts,last_error_code,count(*)::int AS count FROM live_media_operations WHERE run_id=ANY($1::uuid[]) GROUP BY kind,state,attempts,last_error_code',[row.runs.map(r=>r.id)])).rows;row.query_status='ok';
  }catch(error){Object.assign(row,safeError(error));row.query_status='unavailable';}
  row.query_elapsed_ms=Number(process.hrtime.bigint())/1e6-began;write(row);await new Promise(r=>setTimeout(r,Math.max(0,500-(Number(process.hrtime.bigint())/1e6-began))));
 }
}catch(error){write({event:'observer_stopped_on_error',...safeError(error)});process.exitCode=1;}
finally{try{await db.end();}catch(error){write({event:'observer_close_error',...safeError(error)});}out.end();}

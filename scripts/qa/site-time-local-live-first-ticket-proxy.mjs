#!/usr/bin/env node
// Owned network fault only; every authority grant originates at the real API.
import https from 'node:https';import {readFile,writeFile,stat} from 'node:fs/promises';import {randomUUID} from 'node:crypto';
if(process.argv[2]!=='--serve-owned-first-ticket-fault')throw Error('Explicit owned first-ticket network fault guard required');
const site='/etc/darshan/sites/owned-local-live-20261129',fixture='/tmp/darshan-native-windows-qa-iwh7n1i3';
const peer='192.168.1.13',bind='192.168.1.9',port=18788,upstreamOrigin='https://192.168.1.9:34443',FAULT_MS=20000,LIFETIME_MS=15*60*1000;
const env=JSON.parse(await readFile(fixture+'/environment.json','utf8')),manifest=JSON.parse(await readFile(fixture+'/manifest.json','utf8'));
const target=String(manifest.device_id??'');if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(target))throw Error('Owned paired target required');
if(!/^darshan_native_.+_test$/.test(manifest.database??'')||manifest.host!==bind||manifest.api_base!==upstreamOrigin)throw Error('Exact owned native fixture required');
if((await stat(env.TLS_KEY_PATH)).mode&0o077)throw Error('Private owned TLS key required');
const ca=await readFile(env.CA_CERT_PATH),key=await readFile(env.TLS_KEY_PATH),cert=await readFile(env.TLS_CERT_PATH);
const proof={version:1,run_id:randomUUID(),scope:'One receiver REST first-ticket response loss; verified real upstream only, no fabricated grant or signature',status:'ARMED',started_at:new Date().toISOString(),target_screen_id:target,allowed_peer:peer,origin:`https://${bind}:${port}`,upstream_origin:upstreamOrigin,fault_bound_ms:FAULT_MS,lifetime_ms:LIFETIME_MS,host_pid:process.pid,host_start_ticks:(await readFile('/proc/self/stat','utf8')).split(') ')[1].split(' ')[19],events:[]};
const proofPath=site+'/first-ticket-network-fault-'+proof.run_id+'.json';let serialWrites=Promise.resolve(),capturedAdmission,until=0,untilMono=0,closed=false;
const persist=()=>{const value=JSON.stringify(proof,null,2)+'\n';serialWrites=serialWrites.then(()=>writeFile(proofPath,value,{mode:0o600}));return serialWrites;};
const mark=(kind,fields={})=>{proof.events.push({at:new Date().toISOString(),kind,...fields});if(proof.events.length>256)proof.events.splice(0,proof.events.length-256);void persist();};
function deny(reply,status,code){reply.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});reply.end(JSON.stringify({success:false,error:{code,message:'Owned QA network fixture response unavailable.'}}));}
const uuid='[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const ticketPattern=new RegExp('^/api/v1/device/'+target+'/live-admissions/('+uuid+')/ticket$');
const devicePattern=new RegExp('^/api/v1/device/'+target+'/(?:live-authority-epoch|live-occurrences|live-state|live-admissions(?:/'+uuid+'/(?:ticket|renew|observations))?|snapshot|desired-state|default-media|revocations|pairing-status|screenshot-policy|media-cache-report|commands(?:/'+uuid+'/ack)?)$');
const generic=new Set(['/api/v1/device/heartbeat','/api/v1/device/proof-of-play','/api/v1/device/screenshot']);
const health=new Set(['/api/v1/health','/api/v1/health/live','/api/v1/health/ready','/health']);
const server=https.createServer({key,cert,minVersion:'TLSv1.2'},(request,reply)=>{
 const remote=(request.socket.remoteAddress??'').replace(/^::ffff:/,'');let url;try{url=new URL(request.url??'/','https://owned.invalid');}catch{deny(reply,400,'OWNED_QA_PATH_REJECTED');return;}
 if(url.pathname==='/owned/status'&&remote===bind&&request.method==='GET'){reply.setHeader('content-type','application/json');reply.setHeader('cache-control','no-store');reply.end(JSON.stringify(proof));return;}
 if(remote!==peer||!['GET','POST','PUT','PATCH','DELETE'].includes(request.method??'')){request.resume();deny(reply,403,'OWNED_QA_PEER_REJECTED');return;}
 const isHealth=health.has(url.pathname)&&request.method==='GET';
 const pairedBootstrapRead=request.method==='GET'&&url.pathname==='/api/v1/device-pairing/status'&&url.searchParams.getAll('device_id').length===1&&url.searchParams.get('device_id')===target;
 if(!isHealth&&!pairedBootstrapRead&&!devicePattern.test(url.pathname)&&!generic.has(url.pathname)){request.resume();mark('outside_owned_route_not_forwarded');deny(reply,503,'OWNED_QA_ROUTE_UNAVAILABLE');return;}
 // Forward normal paired bootstrap/telemetry auth exactly as supplied. The
 // production upstream, not this network fixture, validates device credentials.
 const ticket=request.method==='POST'?ticketPattern.exec(url.pathname):null;
 if(ticket&&capturedAdmission===ticket[1]&&performance.now()<untilMono){request.resume();mark('same_old_ticket_forward_suppressed',{admission_id:capturedAdmission});deny(reply,503,'OWNED_QA_FIRST_TICKET_SUPPRESSED');return;}
 const first=Boolean(ticket&&!capturedAdmission&&request.headers['x-device-signature']&&request.headers['x-device-serial']&&request.headers['x-device-auth-version']==='v1');
 if(first){capturedAdmission=ticket[1];until=Date.now()+FAULT_MS;untilMono=performance.now()+FAULT_MS;proof.status='FAULT_ACTIVE';proof.first_admission_id=capturedAdmission;proof.fault_started_at=new Date().toISOString();proof.suppression_until=new Date(until).toISOString();mark('first_ticket_real_request_forwarded',{admission_id:capturedAdmission});}
 const upstream=https.request(new URL(url.pathname+url.search,upstreamOrigin),{method:request.method,ca,rejectUnauthorized:true,minVersion:'TLSv1.2',headers:{...request.headers,host:'192.168.1.9:34443'},agent:false},response=>{
  if(first){let bytes=0;response.on('data',chunk=>{bytes+=chunk.length;});response.on('end',()=>{proof.first_upstream_status=response.statusCode;proof.first_upstream_bytes_discarded=bytes;mark('first_ticket_upstream_response_discarded',{http_status:response.statusCode,bytes_discarded:bytes});});response.on('error',()=>mark('first_ticket_upstream_response_error'));response.resume();return;}
  reply.writeHead(response.statusCode??502,response.headers);response.pipe(reply);
  if(ticket)mark('later_ticket_forwarded',{admission_id:ticket[1],http_status:response.statusCode,same_old_identity:ticket[1]===capturedAdmission});
 });
 upstream.setTimeout(10000,()=>upstream.destroy());upstream.on('error',()=>{if(first){mark('first_ticket_upstream_transport_error');return;}if(!reply.headersSent)deny(reply,502,'OWNED_QA_UPSTREAM_UNAVAILABLE');else reply.destroy();});request.pipe(upstream);
 if(first){reply.once('close',()=>mark('first_ticket_downstream_closed',{admission_id:capturedAdmission,response_finished:reply.writableFinished}));const timer=setTimeout(()=>{proof.status='FAULT_COMPLETED_PASS_THROUGH';mark('suppression_window_finished');if(!reply.destroyed&&!reply.writableEnded)deny(reply,503,'OWNED_QA_FIRST_TICKET_RESPONSE_LOST');},FAULT_MS);timer.unref();}
});
server.on('upgrade',(_request,socket)=>socket.destroy());
async function shutdown(reason){if(closed)return;closed=true;proof.status='STOPPED';mark('proxy_stopped',{reason});server.closeAllConnections();server.close();await persist();setTimeout(()=>process.exit(),50).unref();}
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>void shutdown(signal));
await persist();await new Promise((ok,bad)=>server.once('error',bad).listen(port,bind,ok));
console.log(JSON.stringify({status:'OWNED_FIRST_TICKET_PROXY_READY',origin:proof.origin,target_screen_id:target,allowed_peer:peer,proof_path:proofPath,host_pid:proof.host_pid,host_start_ticks:proof.host_start_ticks,fault_ms:FAULT_MS,lifetime_ms:LIFETIME_MS,websocket:'Must remain normal direct wss://192.168.1.9:34443'}));
const lifetime=setTimeout(()=>void shutdown('OWNED_15_MINUTE_DEADLINE'),LIFETIME_MS);lifetime.unref();

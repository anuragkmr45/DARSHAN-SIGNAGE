// Isolated real HTTPS transport contract only; no real media admission/SFU claim.
import https from 'node:https';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
if(process.argv[2]!=='--run-owned-terminal-tls-contract')throw Error('Explicit isolated real TLS contract guard required');
const fixture='/tmp/darshan-native-windows-qa-iwh7n1i3',site='/etc/darshan/sites/owned-local-live-20261129';
const e=JSON.parse(readFileSync(fixture+'/environment.json','utf8'));
const host='192.168.1.9',port=18790;
process.env.DARSHAN_LIVE_MEDIA_CONTROL_URL=`https://${host}:${port}`;
const secret=readFileSync(site+'/private/backend/control-secret','utf8').trim();
const fence={id:randomUUID(),run_id:randomUUID(),generation:1,node_instance_id:randomUUID(),authority_epoch:randomUUID(),operation_revision:1};
let mode='confirmed',terminalStatus=410;const requests:Array<{method:string;path:string;status:number;tls:string|null}>=[];
const view=()=>({protocol_version:1,admission_id:fence.id,run_id:fence.run_id,generation:fence.generation,node_instance_id:fence.node_instance_id,authority_epoch:fence.authority_epoch,state:mode==='unconfirmed'?'CONNECTED':'REVOKED',teardown_confirmed:mode!=='unconfirmed',lease_ms:mode==='unconfirmed'?5000:0});
const server=https.createServer({key:readFileSync(e.TLS_KEY_PATH),cert:readFileSync(e.TLS_CERT_PATH),minVersion:'TLSv1.2'},(req,res)=>{
 req.resume();let status=404,body:unknown={error:'unknown'};
 if(req.headers['x-darshan-media-secret']!==secret){status=401;body={error:'unauthorized'};}
 else if(req.method==='POST'&&req.url===`/internal/admissions/${fence.id}/ticket`){status=terminalStatus;body={error:'ADMISSION_EXPIRED',ticket:'synthetic-error-body-marker-never-authority'};}
 else if(req.method==='GET'&&req.url===`/internal/admissions/${fence.id}`){status=200;body={...view(),...(mode==='mismatch'?{node_instance_id:randomUUID()}:{})};}
 requests.push({method:req.method??'',path:req.url??'',status,tls:(req.socket as import('node:tls').TLSSocket).getProtocol()});res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));
});
await new Promise<void>((ok,bad)=>server.once('error',bad).listen(port,host,ok));
const bound=setTimeout(()=>{server.closeAllConnections();server.close();process.exit(1);},20000);bound.unref();
try{
 const modulePath=process.env.OWNED_CURRENT_SERVER_MODULE;if(!modulePath?.startsWith('/app/src/services/'))throw Error('Exact mounted current production transport module required');
 const {liveMediaClient}=await import(modulePath);const cases=[];
 for(const status of [410,404]){mode='confirmed';terminalStatus=status;const result=await liveMediaClient.perform('TICKET',fence);if(result.state!=='REVOKED'||!result.teardown_confirmed||result.lease_ms!==0||result.ticket)throw Error('Confirmed terminal TLS contract failed');cases.push({case:`actual_https_${status}_exact_fenced_teardown`,result:'PASS'});}
 for(const kind of ['unconfirmed','mismatch']){mode=kind;terminalStatus=410;let error:any;try{await liveMediaClient.perform('TICKET',fence);}catch(value){error=value;}if(error?.statusCode!==503||String(error).includes('synthetic-error-body-marker'))throw Error('Unknown/mismatched TLS terminal contract failed');cases.push({case:`actual_https_${kind}_fails_closed`,result:'PASS',error_code:error.code});}
 console.log(JSON.stringify({status:'PASS',scope:'Actual isolated HTTPS/TLS production media-client protocol contract; responses synthetic, no joined SFU/physical-media/authority qualification',cases,requests,all_tls:requests.every(r=>r.tls?.startsWith('TLSv1.'))}));
}finally{clearTimeout(bound);server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}

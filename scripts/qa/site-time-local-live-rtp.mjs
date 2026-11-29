#!/usr/bin/env node
// Owned offline real-SFU transport probe. Never a backend/Windows acceptance claim.
import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createConnection, createServer as createTcpServer } from 'node:net';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
if(process.argv[2]!=='--run-owned-loopback-rtp')throw Error('Explicit owned runtime flag required');
const require=createRequire(resolve(root,'darshan-cms/package.json'));
const { chromium }=require('playwright');
const id=randomUUID(),name=`darshan-owned-rtp-${id}`,room=`owned-${id}`,key=`owned-${id}`,secret=randomBytes(32).toString('hex');
const dir=await mkdtemp(resolve(tmpdir(),'darshan-local-live-'));let browser,server,started=false;
const evidence={schema_version:1,run_id:id,started_at:new Date().toISOString(),scope:'Actual loopback SFU WebRTC/RTP and generated canvas decoding only; no backend admission, protected time, Windows, TLS, multi-receiver or deployment qualification',status:'FAIL',joined_participants:0};
const docker=(args)=>execFileSync('docker',args,{stdio:['ignore','pipe','pipe'],timeout:15000});
function ticket(identity,publish){const now=Math.floor(Date.now()/1000);const b=o=>Buffer.from(JSON.stringify(o)).toString('base64url');const v=b({alg:'HS256',typ:'JWT'})+'.'+b({iss:key,sub:identity,nbf:now-5,exp:now+90,video:{roomJoin:true,room,canPublish:publish,canSubscribe:!publish,canPublishData:false}});return v+'.'+createHmac('sha256',secret).update(v).digest('base64url');}
try{
 const bytes=await readFile(resolve(root,'darshan-cms/node_modules/livekit-client/dist/livekit-client.umd.js'));
 evidence.livekit_client_umd_sha256=createHash('sha256').update(bytes).digest('hex');
 evidence.production_receiver_sha256=createHash('sha256').update(await readFile(resolve(root,'darshan-player/src/renderer/live-receiver.ts'))).digest('hex');
 for(const port of [18791,18792]){const probe=createTcpServer();await new Promise((ok,bad)=>probe.once('error',bad).listen(port,'127.0.0.1',ok));await new Promise(ok=>probe.close(ok));}
 const config=`port: 18791\nbind_addresses: [127.0.0.1]\nrtc:\n  tcp_port: 18792\n  port_range_start: 18793\n  port_range_end: 18798\n  use_external_ip: false\n  node_ip: 127.0.0.1\nkeys:\n  ${key}: ${secret}\n`;
 await writeFile(resolve(dir,'sfu.yaml'),config,{mode:0o600});
 docker(['run','--pull=never','-d','--name',name,'--network','host','--memory','256m','--cpus','0.75','--pids-limit','96','-v',`${dir}/sfu.yaml:/owned/sfu.yaml:ro`,'livekit/livekit-server:v1.13.11','--config','/owned/sfu.yaml']);started=true;
 for(let attempt=0;;attempt++){const ready=await new Promise(ok=>{const sock=createConnection({host:'127.0.0.1',port:18791});sock.setTimeout(150);sock.once('connect',()=>{sock.destroy();ok(true);});sock.once('error',()=>ok(false));sock.once('timeout',()=>{sock.destroy();ok(false);});});if(ready)break;if(attempt>=39)throw Error('Owned SFU startup deadline');await new Promise(ok=>setTimeout(ok,100));}
 evidence.sfu_image_id=docker(['image','inspect','livekit/livekit-server:v1.13.11','--format','{{.Id}}']).toString().trim();
 server=createServer((req,res)=>{if(req.url==='/client.js'){res.setHeader('content-type','application/javascript');res.end(bytes);}else{res.setHeader('content-type','text/html');res.end('<!doctype html><script src="/client.js"></script><canvas id="qa" width="640" height="360"></canvas><video id="rx" autoplay muted playsinline></video>');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true,args:['--autoplay-policy=no-user-gesture-required','--no-sandbox']});
 const context=await browser.newContext();const pub=await context.newPage(),rx=await context.newPage();await Promise.all([pub.goto(url),rx.goto(url)]);
 await pub.evaluate(async({token})=>{const L=LivekitClient;L.setLogLevel('silent');window.room=new L.Room();await room.connect('ws://127.0.0.1:18791',token,{rtcConfig:{iceServers:[]},maxRetries:0});const c=document.querySelector('canvas'),g=c.getContext('2d');let n=0;window.pattern=setInterval(()=>{g.fillStyle=n++%2?'#ff2200':'#0066ff';g.fillRect(0,0,640,360);g.fillStyle='white';g.font='32px sans-serif';g.fillText('OWNED QA '+n,40,180);},100);await room.localParticipant.publishTrack(c.captureStream(10).getVideoTracks()[0],{source:L.Track.Source.ScreenShare});}, {token:ticket('owned-presenter',true)});
 await rx.evaluate(async({token})=>{const L=LivekitClient;L.setLogLevel('silent');window.room=new L.Room();window.observed={frames:0};room.on(L.RoomEvent.TrackSubscribed,track=>{if(track.kind==='video'){window.track=track;track.attach(document.querySelector('video'));}});await room.connect('ws://127.0.0.1:18791',token,{rtcConfig:{iceServers:[]},maxRetries:0});},{token:ticket('owned-receiver',false)});
 await rx.waitForFunction(()=>{const v=document.querySelector('video');return v.videoWidth===640 && v.getVideoPlaybackQuality().totalVideoFrames>=10;},null,{timeout:20000});
 const first=await rx.evaluate(async()=>({frames:document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames,stats:await track.getRTCStatsReport().then(r=>Array.from(r.values()).filter(s=>s.type==='inbound-rtp').map(s=>({bytesReceived:s.bytesReceived,packetsReceived:s.packetsReceived,framesDecoded:s.framesDecoded})))}));
 if(!first.stats.some(s=>s.bytesReceived>0&&s.packetsReceived>0&&s.framesDecoded>=10))throw Error('Positive inbound RTP and decoded frames required');
 evidence.status='PASS';evidence.joined_participants=2;evidence.generated_pattern_only=true;evidence.receiver=first;
}catch(error){evidence.error=error instanceof Error?error.name:'Error'; evidence.failure_message=String(error?.message??'').replace(/eyJ[A-Za-z0-9_.-]+/g,'<redacted>').slice(0,240);process.exitCode=1;}
finally{await browser?.close();await new Promise(r=>server?server.close(r):r());if(started)docker(['rm','-f',name]);await rm(dir,{recursive:true,force:true});evidence.finished_at=new Date().toISOString();evidence.owned_cleanup_complete=true;const output=resolve(root,'docs/qa/offline-site-time-2026-11-29/local-live-qualification.json');await writeFile(output,JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence));}

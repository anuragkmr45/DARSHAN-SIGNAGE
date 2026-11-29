#!/usr/bin/env node
// Owned HTTPS QA shell: current production CMS modules + generated pattern.
import https from 'node:https';
import { readFile, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
if(process.argv[2]!=='--serve-owned-native-live')throw Error('Explicit owned runtime guard required');
const native=resolve(process.argv[3]??'');if(!/^\/tmp\/darshan-native-windows-qa-[a-z0-9]+$/.test(native))throw Error('Exact owned fixture required');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const m=JSON.parse(await readFile(resolve(native,'manifest.json'),'utf8')),env=JSON.parse(await readFile(resolve(native,'environment.json'),'utf8'));
if(m.host!=='192.168.1.9'||!m.api_base?.startsWith('https://192.168.1.9:'))throw Error('Owned LAN fixture required');
for(const path of [env.TLS_KEY_PATH,resolve(native,'environment.json')])if((await stat(path)).mode&0o077)throw Error('Private fixture permissions required');
const ca=await readFile(env.CA_CERT_PATH),key=await readFile(env.TLS_KEY_PATH),cert=await readFile(env.TLS_CERT_PATH);
const require=createRequire(resolve(root,'darshan-cms/package.json'));const esbuild=require('esbuild');
const bundle=esbuild.buildSync({entryPoints:[resolve(root,'scripts/qa/site-time-local-live-publisher.ts')],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',alias:{'@':resolve(root,'darshan-cms/src')},define:{'import.meta.env':JSON.stringify({VITE_API_BASE_URL:'https://192.168.1.9:18786'})},logLevel:'silent'}).outputFiles[0].contents;
const title='DARSHAN OWNED LIVE QA';
const shell='<!doctype html><title>Owned Live production publisher QA</title><h1>Owned Live production publisher</h1><p>Choose only the generated DARSHAN OWNED LIVE QA tab.</p><label><input id="captured-audio" type="checkbox">Share generated QA tab audio only when frozen policy allows</label><button id="choose">Choose QA tab</button><button id="start">Start</button><button id="stop">Stop</button><video autoplay muted playsinline width="640"></video><pre></pre><script src="/publisher.js"></script>';
const pattern='<!doctype html><title>'+title+'</title><button data-mode="dynamic">Moving pattern</button><button data-mode="lowfps">One frame per second</button><button data-mode="static">Static pattern</button><button id="qa-tone-on">Start QA tone</button><button id="qa-tone-off">Stop QA tone</button><canvas width="1280" height="720"></canvas><script src="/pattern.js"></script>';
const patternCode=await readFile(resolve(root,'scripts/qa/site-time-local-live-pattern.js'));
const server=https.createServer({key,cert,minVersion:'TLSv1.2'},(request,reply)=>{
 const target=new URL(request.url??'/','https://192.168.1.9:18786');
 if(target.pathname.startsWith('/api/v1/')){const upstream=https.request(new URL(target.pathname+target.search,m.api_base),{method:request.method,ca,rejectUnauthorized:true,headers:{...request.headers,host:new URL(m.api_base).host}},res=>{reply.writeHead(res.statusCode??502,res.headers);res.pipe(reply);});upstream.setTimeout(10000,()=>upstream.destroy());upstream.on('error',()=>{if(!reply.headersSent)reply.writeHead(502);reply.end();});request.pipe(upstream);return;}
 reply.setHeader('cache-control','no-store');
 if(target.pathname==='/pattern.js'){reply.setHeader('content-type','application/javascript');reply.end(patternCode);return;}
 if(target.pathname==='/publisher.js'){reply.setHeader('content-type','application/javascript');reply.end(bundle);return;}
 if(target.pathname==='/'||target.pathname==='/pattern'){reply.setHeader('content-type','text/html');reply.end(target.pathname==='/pattern'?pattern:shell);return;}
 reply.writeHead(404);reply.end();
});
await new Promise(r=>server.listen(18786,m.host,r));
console.log(JSON.stringify({status:'OWNED_HTTPS_SHELL_READY',origin:'https://192.168.1.9:18786',generated_pattern_path:'/pattern',production_bundle_sha256:createHash('sha256').update(bundle).digest('hex'),scope:'Production CMS modules in QA shell; actual receiver evidence remains required'}));
let stopping=false;const shutdown=()=>{if(stopping)return;stopping=true;server.closeAllConnections();server.close(()=>process.exit());setTimeout(()=>process.exit(),1000).unref();};
const timer=setTimeout(shutdown,30*60*1000);timer.unref();
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,shutdown);

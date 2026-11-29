#!/usr/bin/env node
// Owned native MinIO TLS termination; exact known private upstream only.
import https from 'node:https';import http from 'node:http';import {readFile} from 'node:fs/promises';
if(process.argv[2]!=='--serve-owned-s3-tls')throw Error('Explicit owned TLS gateway guard required');
const site='/etc/darshan/sites/owned-local-live-20261129',fixture='/tmp/darshan-native-windows-qa-iwh7n1i3';
const m=JSON.parse(await readFile(fixture+'/manifest.json','utf8'));
if(m.owned_minio_endpoint!=='127.0.0.1'||m.owned_minio_port!==32778)throw Error('Exact goal MinIO upstream required');
const key=await readFile(site+'/transports/minio/minio.key'),cert=await readFile(site+'/transports/minio/minio.crt');
const server=https.createServer({key,cert,minVersion:'TLSv1.2'},(request,reply)=>{
 // Preserve signed Host, exact path/query and content bytes. No arbitrary upstream.
 const upstream=http.request({hostname:'127.0.0.1',port:32778,method:request.method,path:request.url,headers:request.headers},res=>{reply.writeHead(res.statusCode??502,res.headers);res.pipe(reply);});
 upstream.setTimeout(15000,()=>upstream.destroy());upstream.on('error',()=>{if(!reply.headersSent)reply.writeHead(502);reply.end();});request.pipe(upstream);
});
await new Promise(r=>server.listen(18787,'192.168.1.9',r));console.log('OWNED_S3_TLS_GATEWAY_READY');
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>server.close(()=>process.exit()));

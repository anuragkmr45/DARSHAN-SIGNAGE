// Real offline OpenSSL/TLS protocol fixture. No downloads, host-clock edits, or production credentials.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const https=require('node:https');
const cp=require('node:child_process');
const crypto=require('node:crypto');
const {probe,privateIP}=require('./site-check.cjs');

test('offline production probe TLS, authentication, readiness and recipient transfer contract',async t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'darshan-site-check-owned-'));
 let server;
 t.after(async()=>{if(server)await new Promise(resolve=>server.close(resolve));fs.rmSync(temp,{recursive:true,force:true});});
 const lan=Object.values(os.networkInterfaces()).flat().find(x=>x&&!x.internal&&x.family==='IPv4'&&privateIP(x.address))?.address;
 const sans=['IP:127.0.0.1','IP:::1',...(lan?['IP:'+lan]:[])].join(',');
 for(const name of ['trusted','untrusted'])cp.execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(temp,name+'.key'),'-out',path.join(temp,name+'.crt'),'-subj','/CN=owned-offline-fixture','-days','1','-addext','subjectAltName='+sans],{timeout:15000,stdio:'pipe'});
 const token=crypto.randomBytes(24).toString('hex');
 const tokenFile=path.join(temp,'token');fs.writeFileSync(tokenFile,token,{mode:0o600});
 const bytes=Buffer.from([0,1,2,3,255,128,64,10,13,0,99]);
 const digest=crypto.createHash('sha256').update(bytes).digest('hex');
 const calls=[];
 server=https.createServer({key:fs.readFileSync(path.join(temp,'trusted.key')),cert:fs.readFileSync(path.join(temp,'trusted.crt'))},(req,res)=>{
  const u=new URL(req.url,'https://fixture');calls.push({path:u.pathname,authenticated:req.headers.authorization==='Bearer '+token});
  if(u.pathname==='/auth'){
   if(req.headers.authorization!=='Bearer '+token){res.writeHead(401);return res.end('{}');}
   res.setHeader('content-type','application/json');return res.end(JSON.stringify({authorized:true,user:{role:'OPERATOR'}}));
  }
  if(u.pathname==='/ready'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({ready:true,application:{revision:7}}));}
  if(u.pathname==='/media'&&u.searchParams.get('sig')==='owned-test-signature'){return res.end(bytes);}
  if(u.pathname==='/wrong-media'){return res.end(Buffer.alloc(bytes.length,77));}
  res.writeHead(404);res.end('{}');
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'::',resolve);});
 const port=server.address().port;
 const base={schema_version:1,approved_hosts:['127.0.0.1','[::1]',...(lan?[lan]:[])],ca_file:path.join(temp,'trusted.crt'),token_file:tokenFile,timeout_ms:3000};
 await t.test('trusted actual TLS plus authenticated200 and unsigned401',async()=>{
  const r=await probe('tls_auth',{...base,auth_url:`https://127.0.0.1:${port}/auth`,auth_expected_json:{authorized:true,'user.role':'OPERATOR'}});
  assert.equal(r.status,'PASS');assert.equal(r.tls_verified,true);assert.equal(r.authentication_verified,true);
  assert.deepEqual(calls.filter(x=>x.path==='/auth').map(x=>x.authenticated),[true,false]);
 });
 await t.test('untrusted certificate handshake fails before HTTP request',async()=>{
  const before=calls.length;
  await assert.rejects(probe('tls_auth',{...base,ca_file:path.join(temp,'untrusted.crt'),auth_url:`https://127.0.0.1:${port}/auth`}),e=>/CERT|SELF_SIGNED/.test(e.code||''));
  assert.equal(calls.length,before);
 });
 await t.test('readiness checks real nested JSON and preserves physical boundary',async()=>{
  const c={...base,readiness_url:`https://127.0.0.1:${port}/ready`,readiness_expected_json:{ready:true,'application.revision':7}};
  const r=await probe('application_readiness',c);
  assert.equal(r.application_ready,true);assert.equal(r.renderer_ready,false);assert.match(r.physical_display,/NOT RUN/);
  await assert.rejects(probe('application_readiness',{...c,readiness_expected_json:{'application.revision':8}}),{code:'READINESS_ASSERTION_FAILED'});
  await assert.rejects(probe('application_readiness',{...c,readiness_expected_json:{}}),{code:'READINESS_ASSERTIONS_REQUIRED'});
 });
 const jobFile=path.join(temp,'media-job.json');
 const job=(url,hash=digest,size=bytes.length)=>{fs.writeFileSync(jobFile,JSON.stringify({url,expected_sha256:hash,expected_bytes:size}));return {...base,recipient_id:'owned-recipient',signed_media_job_file:jobFile};};
 await t.test('IPv6 loopback never qualifies as site media recipient transfer',async()=>{
  await assert.rejects(probe('signed_media_transfer',job(`https://[::1]:${port}/media?sig=owned-test-signature`)),{code:'RECIPIENT_MUST_FETCH_SITE_MEDIA'});
 });
 await t.test('actual recipient fetch proves binary byte count and SHA256',{skip:!lan},async()=>{
  const r=await probe('signed_media_transfer',job(`https://${lan}:${port}/media?sig=owned-test-signature`));
  assert.equal(r.status,'PASS');assert.equal(r.recipient_local,true);assert.equal(r.bytes,bytes.length);assert.equal(r.sha256,digest);assert.equal(r.tls_verified,true);
  await assert.rejects(probe('signed_media_transfer',job(`https://${lan}:${port}/wrong-media`)),{code:'SIGNED_MEDIA_BYTES_MISMATCH'});
  await assert.rejects(probe('signed_media_transfer',job(`https://${lan}:${port}/media?sig=owned-test-signature`,digest,bytes.length+1)),{code:'SIGNED_MEDIA_BYTES_MISMATCH'});
 });
});

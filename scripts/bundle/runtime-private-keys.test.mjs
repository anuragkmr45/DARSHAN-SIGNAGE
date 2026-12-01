import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import test from 'node:test';
const source=fs.readFileSync(new URL('./build-production-bundle.mjs',import.meta.url),'utf8');
const body=source.slice(source.indexOf("  if (files.some(({ relative }) => relative.endsWith('transport-ca.key')))"),source.indexOf('  const cmsConfig = JSON.parse'));
const verify=new Function('files','config','fs','fail',body);
for(const item of [
 {name:'provided single-VM Media leaf',relative:'production/media/tls/media.key',topology:'single-vm',live:'true',mode:0o600,accepted:true},
 {name:'split-VM Media key remains external',relative:'production/media/tls/media.key',topology:'split-vm',live:'true',mode:0o600},
 {name:'disabled Media cannot carry a key',relative:'production/media/tls/media.key',topology:'single-vm',live:'false',mode:0o600},
 {name:'unexpected Media key refused',relative:'production/media/other.key',topology:'single-vm',live:'true',mode:0o600},
 {name:'transport CA key always refused',relative:'production/media/tls/transport-ca.key',topology:'single-vm',live:'true',mode:0o600},
 {name:'group-readable leaf refused',relative:'production/media/tls/media.key',topology:'single-vm',live:'true',mode:0o640},
])test(item.name,()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'darshan-key-contract-'));try{const key=path.join(dir,'fixture.key');fs.writeFileSync(key,'not secret fixture');fs.chmodSync(key,item.mode);const run=()=>verify([{relative:item.relative,absolute:key}],{DEPLOYMENT_TOPOLOGY:item.topology,INCLUDE_LIVE_MEDIA:item.live},fs,message=>{throw Error(message)});if(item.accepted)assert.doesNotThrow(run);else assert.throws(run);}finally{fs.rmSync(dir,{recursive:true,force:true})}});

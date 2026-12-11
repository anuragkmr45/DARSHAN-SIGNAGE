import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {renderUpdateRestartPolicy} from './render-update-restart-policy.mjs';
test('all cohort roles/overlays retain normal defaults and can tighten restart before creation',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'darshan-restart-fixture-'));
 try {
  for(const role of ['data','valkey','backend','cms','media','observability']){
   fs.mkdirSync(path.join(root,role));
   fs.writeFileSync(path.join(root,role,'start.sh'),'#!/usr/bin/env bash\nset -euo pipefail\nprintf original\n');
   fs.writeFileSync(path.join(root,role,'docker-compose.yml'),'services:\n  app:\n    image: fixture:1\n    restart: unless-stopped\n  media:\n    image: fixture:1\n    restart: "no"\n');
   fs.writeFileSync(path.join(root,role,'docker-compose.live.yml'),'services:\n  app:\n    restart: unless-stopped\n');
  }
  renderUpdateRestartPolicy(root);
  for(const role of ['data','valkey','backend','cms','media','observability']){
   const file=path.join(root,role,'docker-compose.yml');
   for(const policy of ['no','unless-stopped','always']){
    const r=spawnSync('bash',[path.join(root,role,'start.sh')],{env:{...process.env,DARSHAN_UPDATE_RESTART_POLICY:policy},encoding:'utf8'});
    assert.equal(r.status,policy==='always'?2:0);assert.equal(r.stdout,policy==='always'?'':'original');
   }
   assert.match(fs.readFileSync(file,'utf8'),/restart: "no"/);
   for(const policy of [undefined,'no']){
    const env={...process.env};delete env.DARSHAN_UPDATE_RESTART_POLICY;if(policy)env.DARSHAN_UPDATE_RESTART_POLICY=policy;
    const r=spawnSync('docker',['compose','-f',file,'-f',path.join(root,role,'docker-compose.live.yml'),'config','--format','json'],{env,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);const model=JSON.parse(r.stdout);assert.equal(model.services.app.restart,policy??'unless-stopped');assert.equal(model.services.media.restart,'no');
   }
  }
  const before=fs.readFileSync(path.join(root,'data','docker-compose.yml'),'utf8');renderUpdateRestartPolicy(root);assert.equal(fs.readFileSync(path.join(root,'data','docker-compose.yml'),'utf8'),before);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

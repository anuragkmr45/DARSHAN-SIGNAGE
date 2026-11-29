#!/usr/bin/env node
// Uses only locked/cached dependencies and an already validated Windows base installer.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const repo=path.resolve(__dirname,'../..'),player=path.join(repo,'darshan-player');
const {assertPlayerPatchSourceBranch}=require('./player-patch-source-branch.cjs');
const args=process.argv.slice(2);function arg(n){const i=args.indexOf(n);if(i<0||!args[i+1])throw Error('Required '+n);return path.resolve(args[i+1]);}
const installer=arg('--base-installer'),out=arg('--output'),stage=arg('--stage');
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function run(argv,cwd=repo){const r=cp.spawnSync(argv[0],argv.slice(1),{cwd,stdio:'inherit',env:{...process.env,NODE_OPTIONS:process.env.NODE_OPTIONS||'--max-old-space-size=768',npm_config_offline:'true',ELECTRON_SKIP_BINARY_DOWNLOAD:'1'}});if(r.status!==0)throw Error('Offline command failed: '+argv[0]);}
function optional(n){const i=args.indexOf(n);return i<0?null:args[i+1];}
function git(...argv){return cp.execFileSync('git',argv,{cwd:repo,encoding:'utf8'}).trim();}
function walk(dir,prefix=''){return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)).flatMap(d=>{const rel=prefix?prefix+'/'+d.name:d.name;const p=path.join(dir,d.name);if(d.isSymbolicLink())throw Error('Linked payload refused '+rel);return d.isDirectory()?walk(p,rel):[{path:rel,sha256:sha(p),bytes:fs.statSync(p).size}];});}
(async()=>{
 assertPlayerPatchSourceBranch(repo);
 if(git('status','--porcelain','--','darshan-player/src','darshan-player/scripts','darshan-player/package.json','darshan-player/package-lock.json'))throw Error('Commit player source before release build; do not label dirty source with HEAD');
 if(sha(installer)!=='3f69f91ad6a51546e8e3ce89b94ba331a33de4baac7432efd1d3262dd5f911da')throw Error('Unknown base installer');
 if(fs.existsSync(out)||fs.existsSync(stage))throw Error('Existing artifact/stage preserved');fs.mkdirSync(out,{recursive:true});fs.mkdirSync(stage,{recursive:true});
 const commit=git('rev-parse','HEAD'),asar=require(path.join(player,'node_modules/@electron/asar'));
 const seven=path.join(player,'node_modules/7zip-bin/linux/x64/7za');fs.chmodSync(seven,0o700);
 run([seven,'x',installer,'resources/app.asar*','-o'+stage,'-y']);const base=path.join(stage,'resources/app.asar');if(sha(base)!=='48d2d739e8f694dc1dc378ef156e92754312d1b849479b7aed4301b22032d9ee')throw Error('Base ASAR mismatch');
 const app=path.join(stage,'app');asar.extractAll(base,app);
 const omittedNonruntimeFiles=require('./player-patch-nonruntime.cjs').prunePlayerPatchNonruntimeFixtures(stage);
 // Required build exactly once after the frozen source; no npm install/npx/network.
 run(['npm','run','build'],player);
 fs.rmSync(path.join(app,'dist'),{recursive:true,force:true});fs.cpSync(path.join(player,'dist'),path.join(app,'dist'),{recursive:true});
 const sourceFiles=walk(path.join(player,'src'));const release='site-time-'+commit.slice(0,12);fs.writeFileSync(path.join(app,'release-manifest.json'),JSON.stringify({schema_version:1,release_id:release,source_commit:commit,source_files:sourceFiles,omitted_nonruntime_files:omittedNonruntimeFiles},null,2)+'\n');
 const native='node_modules/@napi-rs/canvas/node_modules/@napi-rs/canvas-win32-x64-msvc';await asar.createPackageWithOptions(app,path.join(out,'app.asar'),{unpackDir:native});
 const nativeBefore=walk(path.join(stage,'resources/app.asar.unpacked')),nativeAfter=walk(path.join(out,'app.asar.unpacked'));
 if(JSON.stringify(nativeBefore)!==JSON.stringify(nativeAfter))throw Error('Native Windows dependency set changed; cannot qualify with base runtime');
 const previousFile=optional('--previous-manifest'),previousDigest=optional('--previous-manifest-sha256');let previous=null;if(previousFile){if(!previousDigest||sha(path.resolve(previousFile))!==previousDigest)throw Error('Approved previous manifest checksum required');previous=JSON.parse(fs.readFileSync(previousFile,'utf8'));if(previous.schema_version!==1||previous.site_time_contract!==1||JSON.stringify(previous.unpacked_files)!==JSON.stringify(nativeAfter))throw Error('Previous release is not compatible with this time contract/native runtime');}
 const manifest={schema_version:1,release_id:release,source_commit:commit,site_time_contract:1,asar_sha256:sha(path.join(out,'app.asar')),supported_from_asar_sha256:[sha(base),...(previous?[previous.asar_sha256]:[])],supported_exe_sha256:['d359941549ce6f9bd1aca2de1e70d4f42bf5b749e531ee1828aa5bc6bb2e8f3d'],compatible_rollback_asar_sha256:previous&&!args.includes('--upgrade-only-previous')?[previous.asar_sha256]:[],previous_manifest_sha256:previousDigest,previous_release_policy:args.includes('--upgrade-only-previous')?'upgrade-only; previous candidate is not approved for rollback':'explicit compatible predecessor',unpacked_files:nativeAfter,base_installer_sha256:sha(installer),base_version:'1.0.0',runtime_dependency_policy:'Exact retained Windows Electron/native dependencies; no downloads',source_files:sourceFiles,omitted_nonruntime_files:omittedNonruntimeFiles,release_decision:'CANDIDATE ONLY: deployment/native-clock/fleet qualification remains'};
 fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
 for(const n of ['Apply-PlayerPatch.ps1','Install-OfflinePlayerRelease.ps1','Provision-SiteTime.ps1','Collect-SiteTime.ps1','Test-SiteTime.ps1','site-time.example.json'])fs.copyFileSync(path.join(__dirname,n),path.join(out,n));
 fs.writeFileSync(path.join(out,'SHA256SUMS'),walk(out).filter(f=>f.path!=='SHA256SUMS').map(f=>f.sha256+'  '+f.path).join('\n')+'\n');
 console.log(JSON.stringify({status:'PASS',source_commit:commit,release_id:release,asar_sha256:manifest.asar_sha256,output:out,unified_nsis:'NOT RUN: offline NSIS compiler/resources unavailable; use validated base installer plus this patch'},null,2));
})().catch(e=>{console.error(e.message);process.exitCode=1});

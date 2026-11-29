#!/usr/bin/env python3
"""Offline handoff assembler. Dry-run is default; bulk export requires --execute.
No package/image downloads, source-history export, private QA data or deployments.
"""
import argparse,hashlib,json,os,pathlib,re,shutil,stat,subprocess,sys,tarfile,tempfile

ROOT=pathlib.Path(__file__).resolve().parents[2]
BRANCH='codex/take-down-reliability'
PUBLIC_DOCS=pathlib.Path('docs/qa/offline-site-time-2026-11-29')
PRIVATE_PEM=re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----\s*[A-Za-z0-9+/=\s]{64,}')
JWT=re.compile(rb'\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{20,}\b')
SECRET_KEYS={'access_token','refresh_token','pairing_credential','receipt_token','jwt_secret','minio_secret_key','private_key','client_key','authorization'}
CANDIDATE_NAMES={'manifest.json','SHA256SUMS','app.asar','base-installer-77441dd.exe','Apply-PlayerPatch.ps1','Install-OfflinePlayerRelease.ps1','Collect-SiteTime.ps1','Provision-SiteTime.ps1','Test-SiteTime.ps1','Test-PlayerReadiness.ps1','site-time.example.json','site-time-contract-v1.md','INSTALL.txt'}
class GuardError(Exception):pass

def run(argv,cwd=ROOT):
    p=subprocess.run(argv,cwd=cwd,capture_output=True,text=True,timeout=600)
    if p.returncode:raise GuardError('COMMAND_FAILED:'+pathlib.Path(argv[0]).name)
    return p.stdout.strip()
def git(*args,repo=ROOT):return run(['git',*args],repo)
def sha(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for part in iter(lambda:f.read(1024*1024),b''):h.update(part)
    return h.hexdigest()
def relative(value):
    p=pathlib.PurePosixPath(value)
    if not value or '\\' in value or ':' in value or p.is_absolute() or any(x in ('','..','.') for x in value.split('/')):raise GuardError('UNSAFE_RELATIVE_PATH')
    return p

def regular(p):
    if p.is_symlink() or not p.is_file() or p.stat().st_nlink<1:raise GuardError('REGULAR_NONLINK_FILE_REQUIRED:'+p.name)
    return p

def scan(p,structured=False):
    regular(p)
    public_test_state=p.as_posix().endswith('/darshan-player/test/fixtures/device-state.json') and sha(p)=='9842e508ab81bdae11fafd4136aaa5df9e381510783cf339cca5cda0c9782430'
    if not public_test_state and (p.name in {'.npmrc','environment.json','admin-token','cert-meta.json','device-state.json','last-snapshot.json','client.key','client.crt','client.csr'} or p.name.startswith('.env') and not p.name.endswith(('.example','.template'))):raise GuardError('PRIVATE_FILE_NAME_REFUSED:'+p.name)
    tail=b''
    with p.open('rb') as f:
        for data in iter(lambda:f.read(1024*1024),b''):
            data=tail+data;normal=data.replace(b'\\n',b'\n')
            if PRIVATE_PEM.search(normal) or JWT.search(normal):raise GuardError('PRIVATE_MATERIAL_REFUSED:'+p.name)
            tail=data[-16384:]
    if structured and p.suffix.lower()=='.json':
        value=json.loads(p.read_text())
        def check(v):
            if isinstance(v,dict):
                for k,item in v.items():
                    if k.lower() in SECRET_KEYS and item not in (None,'','[REDACTED]','[SECRET_REDACTED]'):raise GuardError('SECRET_FIELD_REFUSED:'+p.name)
                    check(item)
            elif isinstance(v,list):
                for item in v:check(item)
            elif isinstance(v,str):
                if re.search(r'(?:postgres(?:ql)?|https?)://[^/\s]+:[^/@\s]+@',v) or re.search(r'[?&](?:X-Amz-Signature|access_token|token)=',v,re.I):raise GuardError('CREDENTIAL_URL_REFUSED:'+p.name)
        check(value)

def tree_files(root,include_git=False):
    for p in sorted(root.rglob('*')):
        if not include_git and '.git' in p.relative_to(root).parts:continue
        if p.is_symlink():raise GuardError('LINKED_PUBLIC_TREE_REFUSED:'+p.name)
        if p.is_file():yield p

def copy_public(source,destination,hardlink=False,structured=False):
    scan(source,structured);destination.parent.mkdir(parents=True,exist_ok=True)
    if hardlink:
        if source.stat().st_dev!=destination.parent.stat().st_dev:raise GuardError('HARDLINK_REQUIRES_SAME_FILESYSTEM')
        os.link(source,destination)
    else:shutil.copyfile(source,destination)
    destination.chmod(stat.S_IMODE(source.stat().st_mode)) if not hardlink else None

def image_inventory(refs):
    items=[]
    for ref in refs:
        if not re.fullmatch(r'[A-Za-z0-9_./:@-]+',ref):raise GuardError('INVALID_IMAGE_REFERENCE')
        try:
            p=subprocess.run(['docker','image','inspect',ref],capture_output=True,text=True,timeout=15)
            value=json.loads(p.stdout)[0] if p.returncode==0 else None
        except (OSError,subprocess.SubprocessError):value=None
        items.append({'reference':ref,'cached_image_id':value['Id'] if value else None,'repo_digests':value.get('RepoDigests',[]) if value else [],'archive_status':'NOT_EXPORTED','qualification':'Cached dependency only; not proof of current application build','missing_prerequisite':'Offline image archive with exact approved digest is required before a host without this cache can run it'})
    return items

def archive_tree(source,destination,label):
    """Single-process gzip1; only explicitly opted-in existing offline payloads."""
    source=source.resolve()
    for p in source.rglob('*'):
        if p.is_symlink():
            if not p.resolve().is_relative_to(source):raise GuardError('EXTERNAL_ARCHIVE_LINK_REFUSED')
        elif p.is_file():scan(p)
        elif not p.is_dir():raise GuardError('SPECIAL_ARCHIVE_MEMBER_REFUSED')
    destination.parent.mkdir(parents=True,exist_ok=True)
    with tarfile.open(destination,'w:gz',compresslevel=1) as archive:archive.add(source,arcname=label,recursive=True)
    return {'file':str(destination.name),'sha256':sha(destination),'bytes':destination.stat().st_size,'kind':'Installed cached Linux dependency snapshot; not a Windows build cache'}

def build_plan(args):
    repo=args.repo.resolve();candidate=args.candidate.resolve()
    if repo!=ROOT.resolve():raise GuardError('USE_THIS_AUTHORIZED_WORKTREE')
    head=git('rev-parse','HEAD',repo=repo);branch=git('branch','--show-current',repo=repo)
    if branch!=BRANCH:raise GuardError('WRONG_BRANCH')
    m=json.loads(regular(candidate/'manifest.json').read_text());scan(candidate/'manifest.json',True)
    if not re.fullmatch(r'[A-Za-z0-9_.-]+',m.get('release_id','')) or not re.fullmatch('[a-f0-9]{40}',m.get('source_commit','')):raise GuardError('CANDIDATE_IDENTITY_INVALID')
    name=m['release_id']+'-handoff-'+head[:12]
    parent=args.output_parent.resolve();destination=parent/name
    if destination==repo or repo.is_relative_to(destination) or destination.is_relative_to(candidate) or destination.is_relative_to(repo) and not destination.is_relative_to(repo/'qa-artifacts'):raise GuardError('UNSAFE_OUTPUT_PATH')
    blockers=[]
    if destination.exists():blockers.append('Existing versioned output preserved; choose a new parent/version, never overwrite')
    if args.source_commit and args.source_commit!=head:blockers.append('Expected source commit differs from actual HEAD')
    if git('status','--porcelain','--untracked-files=no',repo=repo):blockers.append('Tracked worktree changes must be frozen/committed before source export')
    untracked=git('ls-files','--others','--exclude-standard',repo=repo).splitlines()
    pending=[p for p in untracked if not p.startswith('qa-artifacts/') and '/__pycache__/' not in p]
    if pending:blockers.append('Untracked intended source/docs require lead review and commit before export')
    runtime_delta=git('diff','--name-only',m['source_commit'],head,'--','darshan-player/src','darshan-player/scripts','darshan-player/package.json','darshan-player/package-lock.json',repo=repo)
    if runtime_delta:blockers.append('Candidate player runtime differs from source HEAD; rebuild candidate')
    base=args.base_installer.resolve() if args.base_installer else candidate/'base-installer-77441dd.exe'
    if not base.is_file():blockers.append('Exact approved retained base installer path required')
    for required in ('HANDOFF.md','CONTINUATION.md','STAGING_REQUIRED.md','case-location-matrix.json','evidence-matrix.json','offline-artifact-manifest.json'):
        if not (repo/PUBLIC_DOCS/required).is_file():blockers.append('Required public document missing:'+required)
    if args.local_decision=='CANDIDATE_ONLY':
        if not args.qualification_json:raise GuardError('QUALIFICATION_REQUIRED_FOR_LOCAL_CANDIDATE')
        scan(args.qualification_json,True);qualification=json.loads(args.qualification_json.read_text())
        if qualification.get('status')!='PASS' or qualification.get('source_commit')!=m['source_commit'] or qualification.get('asar_sha256')!=m['asar_sha256'] or not qualification.get('scope'):raise GuardError('EXACT_NATIVE_QUALIFICATION_REQUIRED')
    for row in m.get('unpacked_files',[]):relative(row['path'])
    if not isinstance(m.get('unpacked_files'),list) or not m['unpacked_files']:raise GuardError('NATIVE_UNPACKED_MANIFEST_REQUIRED')
    return {'schema_version':1,'source_head':head,'source_branch':branch,'candidate_source':m['source_commit'],'candidate_asar_sha256':m['asar_sha256'],'release_id':m['release_id'],'output':str(destination),'execute_requested':args.execute,'ready_for_execute':not blockers,'blockers':blockers,'release_decision':args.local_decision,'native_qualification':'PENDING until final lead evidence' if args.local_decision=='NO-GO' else 'PASS_SCOPED_LEAD_EVIDENCE','base_installer':str(base),'optional_payloads':{'linux_node_prefixes':args.include_node_runtimes,'locked_linux_node_modules':args.include_locked_deps},'docker_exports':'Never automatic; exact cached IDs and missing archive requirements inventoried only'}

def execute(args,plan):
    if not args.source_commit:raise GuardError('EXECUTION_REQUIRES_EXPLICIT_FROZEN_SOURCE_COMMIT')
    if not plan['ready_for_execute']:raise GuardError('FREEZE_BLOCKERS_PRESENT')
    repo=args.repo.resolve();candidate=args.candidate.resolve();m=json.loads((candidate/'manifest.json').read_text());destination=pathlib.Path(plan['output']);destination.parent.mkdir(parents=True,exist_ok=True)
    if repo.stat().st_dev!=destination.parent.stat().st_dev:raise GuardError('OUTPUT_MUST_SHARE_ARTIFACT_FILESYSTEM')
    expected={candidate/'app.asar':m['asar_sha256'],pathlib.Path(plan['base_installer']):m['base_installer_sha256']}
    for row in m['unpacked_files']:expected[candidate/'app.asar.unpacked'/str(relative(row['path']))]=row['sha256']
    for p,digest in expected.items():
        if sha(regular(p))!=digest:raise GuardError('ARTIFACT_HASH_MISMATCH:'+p.name)
    destination.mkdir(mode=0o755);state={'schema_version':1,'state':'BUILDING','release_decision':args.local_decision,'native_qualification':'PENDING' if args.local_decision=='NO-GO' else 'PASS_SCOPED_LEAD_EVIDENCE','source_commit':plan['source_head'],'runtime_candidate_source':m['source_commit'],'whole_goal_complete':False}
    state_path=destination/'HANDOFF_MANIFEST.json';state_path.write_text(json.dumps(state,indent=2)+'\n')
    try:
        source=destination/'source'
        run(['git','-c','pack.threads=1','-c','core.compression=1','clone','--depth','1','--single-branch','--no-tags','--branch',BRANCH,'--no-hardlinks',repo.as_uri(),str(source)])
        if git('rev-parse','HEAD',repo=source)!=plan['source_head'] or git('rev-list','--count','HEAD',repo=source)!='1' or git('rev-parse','--is-shallow-repository',repo=source)!='true':raise GuardError('SHALLOW_SOURCE_BINDING_FAILED')
        git('remote','remove','origin',repo=source)
        reachable={line.split()[0] for line in git('rev-list','--objects','HEAD',repo=source).splitlines()}
        stored=set(git('cat-file','--batch-all-objects','--batch-check=%(objectname)',repo=source).splitlines())
        if stored-reachable:raise GuardError('UNREACHABLE_GIT_OBJECTS_REFUSED')
        for p in tree_files(source):scan(p)
        release=destination/'player-release'
        for p in tree_files(candidate):
            rel=p.relative_to(candidate)
            if len(rel.parts)==1 and rel.name in CANDIDATE_NAMES or rel.parts[0]=='app.asar.unpacked':copy_public(p,release/rel,True,p.suffix=='.json')
            else:raise GuardError('UNREVIEWED_CANDIDATE_MEMBER:'+str(rel))
        if not (release/'base-installer-77441dd.exe').exists():copy_public(pathlib.Path(plan['base_installer']),release/'base-installer-77441dd.exe',True)
        public=destination/'public-evidence'
        for p in tree_files(repo/PUBLIC_DOCS):
            if p.suffix not in ('.json','.md'):raise GuardError('UNREVIEWED_PUBLIC_EVIDENCE_TYPE')
            copy_public(p,public/p.relative_to(repo/PUBLIC_DOCS),structured=True)
        for name in ('HANDOFF.md','CONTINUATION.md','STAGING_REQUIRED.md'):copy_public(repo/PUBLIC_DOCS/name,destination/name)
        state['component_artifacts']=[]
        for item in args.component_artifact:
            name,sep,value=item.partition('=')
            if not sep or not re.fullmatch(r'[a-z0-9_-]+',name):raise GuardError('COMPONENT_ARTIFACT_NAME_REQUIRED')
            p=pathlib.Path(value).resolve();target=destination/'component-artifacts'/name
            if p==destination or p.is_relative_to(destination) or destination.is_relative_to(p):raise GuardError('COMPONENT_PATH_OVERLAP')
            if p.is_dir():
                for file in tree_files(p):copy_public(file,target/file.relative_to(p),True,file.suffix=='.json')
            else:copy_public(p,target/p.name,True,p.suffix=='.json')
            state['component_artifacts'].append({'name':name,'provenance':'Caller-selected public verified artifact; hash inventory below, qualification belongs to supplied evidence'})
        state['offline_payloads']=[];missing=[]
        for version in ('20.20.2','22.23.2'):
            prefix=pathlib.Path.home()/'.nvm/versions/node'/('v'+version)
            if args.include_node_runtimes and prefix.is_dir():state['offline_payloads'].append(archive_tree(prefix,destination/'offline'/('node-installed-linux-'+version+'.tar.gz'),'node-v'+version))
            else:missing.append({'requirement':'Node'+version+' target runtime','available_cached_prefix':str(prefix) if prefix.is_dir() else None,'required_action':'Provide approved offline target-OS distribution/signatures or explicitly archive reviewed cached prefix; not automatically exported'})
        for name in ('darshan-player','darshan-server','darshan-cms','darshan-media'):
            modules=repo/name/'node_modules';lock=repo/name/'package-lock.json'
            if args.include_locked_deps and modules.is_dir():
                packed=archive_tree(modules,destination/'offline'/(name+'-node_modules-linux.tar.gz'),'node_modules');packed.update(component=name,package_lock_sha256=sha(lock),platform='linux-x64; no Windows native/build cache claim');state['offline_payloads'].append(packed)
            else:missing.append({'requirement':name+' locked offline dependency payload','lock_sha256':sha(lock),'available_local_node_modules':modules.is_dir(),'required_action':'Supply offline cache/snapshot matching lock and targetOS; npm ci --offline --ignore-scripts only; no fetch'})
        state['images']=image_inventory(args.image_ref or ['node:20-bookworm','postgres:16','darshan-minio:RELEASE.2025-10-15T17-29-55Z'])
        missing.extend({'requirement':'Offline image archive '+x['reference'],'cached_image_id':x['cached_image_id'],'required_action':'Review exact digest then explicitly export with docker image save; cached ID is not a supplied archive/current application qualification'} for x in state['images'])
        missing.extend([{'requirement':'Current server/CMS/media/OBS/Valkey six-role runtime artifacts and image archives','required_action':'Supply source-bound verified role exports/current application image digests; historical cached application images are not promoted automatically'}, {'requirement':'Site facts and protected deployment secrets','required_action':'Supply privately at site: approved source/CIDR/revision/domain, peer pins/private keys, TLS/auth, role inventory, maintenance/clock-restoration/restore authority'}, {'requirement':'Windows offline build cache if rebuilding there','required_action':'Supply approved cached Electron33/electron-builder25/native module and Windows Node resources matching package-lock; installed player payload already contains required runtime native bytes; never infer Linux node_modules are Windows compatible'}])
        state['missing_offline_prerequisites']=missing
        if args.qualification_json:
            scan(args.qualification_json,True);copy_public(args.qualification_json,public/'lead-qualification.json',structured=True)
            state['lead_qualification']={'file':'public-evidence/lead-qualification.json','sha256':sha(args.qualification_json),'note':'Read supplied scoped lead result; builder does not promote release or claim whole-goal acceptance'}
        if git('rev-parse','HEAD')!=plan['source_head'] or git('status','--porcelain','--untracked-files=no'):raise GuardError('SOURCE_CHANGED_DURING_EXPORT')
        state['state']='ASSEMBLED_NOT_RELEASE_APPROVED';state['source_history_policy']='One shallow commit only; no ancestor objects/remote URL/private fixture-key history'
        state_path.write_text(json.dumps(state,indent=2)+'\n')
        files=list(tree_files(destination,include_git=True));sums=destination/'SHA256SUMS';sums.write_text(''.join(sha(p)+'  '+p.relative_to(destination).as_posix()+'\n' for p in files if p!=sums))
        for line in sums.read_text().splitlines():
            digest,name=line.split('  ',1)
            if sha(destination/str(relative(name)))!=digest:raise GuardError('FINAL_CHECKSUM_FAILED')
        return {'status':'ASSEMBLED_NOT_RELEASE_APPROVED','output':str(destination),'source_commit':plan['source_head'],'release_decision':args.local_decision,'checksum_file_sha256':sha(sums),'missing_prerequisites':len(missing)}
    except BaseException:
        state['state']='FAILED_PRESERVE_FOR_REVIEW';state_path.write_text(json.dumps(state,indent=2)+'\n');raise

def self_test():
    for value in ('../escape','/absolute','C:/Windows/key','a\\b','a/../b','a//b'):
        try:relative(value)
        except GuardError:pass
        else:raise GuardError('SELFTEST_PATH_ACCEPTED')
    with tempfile.TemporaryDirectory(prefix='darshan-handoff-guards-') as folder:
        p=pathlib.Path(folder)/'proof.json';p.write_text('{"status":"PASS","reason":"public scoped result"}');scan(p,True)
        p.write_text('{"access_token":"actual-secret-value"}')
        try:scan(p,True)
        except GuardError:pass
        else:raise GuardError('SELFTEST_SECRET_ACCEPTED')
        p.write_text('-----BEGIN PRIVATE KEY-----\n'+'A'*96+'\n-----END PRIVATE KEY-----')
        try:scan(p)
        except GuardError:pass
        else:raise GuardError('SELFTEST_PRIVATE_KEY_ACCEPTED')
        link=pathlib.Path(folder)/'linked';link.symlink_to(p)
        try:regular(link)
        except GuardError:pass
        else:raise GuardError('SELFTEST_LINK_ACCEPTED')
        # Tiny two-commit fixture proves removed historical objects are not exported.
        history=pathlib.Path(folder)/'history';history.mkdir();git('init','-b',BRANCH,repo=history)
        sample=history/'sample.txt';sample.write_text('removed historical fixture marker')
        git('add','sample.txt',repo=history);git('-c','user.name=Owned Fixture','-c','user.email=fixture@example.invalid','commit','-m','old fixture',repo=history)
        old_blob=git('rev-parse','HEAD:sample.txt',repo=history)
        sample.write_text('public current source');git('add','sample.txt',repo=history);git('-c','user.name=Owned Fixture','-c','user.email=fixture@example.invalid','commit','-m','remove old fixture',repo=history)
        clone=pathlib.Path(folder)/'clone';run(['git','-c','pack.threads=1','clone','--depth','1','--single-branch','--no-tags','--branch',BRANCH,'--no-hardlinks',history.as_uri(),str(clone)])
        if git('rev-list','--count','HEAD',repo=clone)!='1':raise GuardError('SELFTEST_HISTORY_EXPORTED')
        check=subprocess.run(['git','cat-file','-e',old_blob],cwd=clone,capture_output=True)
        if check.returncode==0:raise GuardError('SELFTEST_OLD_BLOB_EXPORTED')
    return {'status':'PASS','scope':'Path/private-key/credential/symlink and tiny shallow-history guards; no bulk export'}

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--repo',type=pathlib.Path,default=ROOT);p.add_argument('--candidate',type=pathlib.Path,default=ROOT/'qa-artifacts/site-time-final-2026-11-29/candidate');p.add_argument('--output-parent',type=pathlib.Path,default=ROOT/'qa-artifacts/offline-handoffs');p.add_argument('--source-commit');p.add_argument('--base-installer',type=pathlib.Path);p.add_argument('--execute',action='store_true');p.add_argument('--dry-run',action='store_true');p.add_argument('--self-test',action='store_true');p.add_argument('--include-node-runtimes',action='store_true');p.add_argument('--include-locked-deps',action='store_true');p.add_argument('--component-artifact',action='append',default=[]);p.add_argument('--image-ref',action='append',default=[]);p.add_argument('--qualification-json',type=pathlib.Path);p.add_argument('--local-decision',choices=['NO-GO','CANDIDATE_ONLY'],default='NO-GO');a=p.parse_args()
    if a.execute and a.dry_run:raise GuardError('SELECT_DRY_RUN_OR_EXECUTE')
    result=self_test() if a.self_test else build_plan(a)
    if a.execute and not a.self_test:result=execute(a,result)
    print(json.dumps(result,indent=2))
if __name__=='__main__':
    try:main()
    except (GuardError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as error:
        # Never print subprocess argv/env/stdout containing private input material.
        print(json.dumps({'status':'FAIL','reason':str(error) if isinstance(error,GuardError) else type(error).__name__,'release_decision':'NO-GO'}));sys.exit(2)

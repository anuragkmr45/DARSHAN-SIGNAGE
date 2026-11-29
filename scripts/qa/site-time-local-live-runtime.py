#!/usr/bin/env python3
"""Prepare-first owned strict Live runtime. Root coordinates API restart/Windows."""
import argparse,hashlib,json,os,pathlib,shutil,signal,ssl,subprocess,sys,time,urllib.request,uuid
REPO=pathlib.Path(__file__).resolve().parents[2]
FIXTURE=pathlib.Path('/tmp/darshan-native-windows-qa-iwh7n1i3')
SITE=pathlib.Path('/etc/darshan/sites/owned-local-live-20261129')
STATE=SITE/'runtime-state.json'
LABEL='com.darshan.qa.owner=site-time-local-live-20261129'
def run(args,cwd=None):
    p=subprocess.run([str(x) for x in args],cwd=cwd,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=40)
    if p.returncode:
        if SITE.exists():
            log=SITE/'last-command-failure.private.log';log.write_bytes(p.stdout+b'\n'+p.stderr);log.chmod(0o600)
        raise RuntimeError('Owned command failed: '+pathlib.Path(str(args[0])).name)
    return p.stdout.decode().strip()
def save(value):
    tmp=STATE.with_suffix('.tmp');tmp.write_text(json.dumps(value,indent=2)+'\n');tmp.chmod(0o600);tmp.replace(STATE)
def private(path,value,uid=0):
    path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
    with open(path,'x') as f:f.write(value)
    os.chmod(path,0o600);os.chown(path,uid,uid)
def copy_private(source,target,uid=0):private(target,pathlib.Path(source).read_text(),uid)
def envfile(path,values):
    if any('\n' in str(v) or '\r' in str(v) for v in values.values()):raise RuntimeError('Multiline env rejected')
    private(path,''.join(str(k)+'='+str(v)+'\n' for k,v in sorted(values.items())))
def mount(args,source,target=None,ro=True):args+=['-v',str(source)+':'+str(target or source)+(':ro' if ro else ':rw')]
def public(s):return {k:s.get(k) for k in ['status','source_commit','private_root','api_environment_patch','media_container_id','worker_container_id','api_container_id','instance_id','cleanup_complete','backend_node_env','scope']}
def prepare():
    if SITE.exists():raise RuntimeError('Owned namespace already exists; inspect state instead of overwrite')
    baseline={'site_existed':False,'run_directory_existed':pathlib.Path('/run/darshan-owned-local-live-20261129').exists(),'proc_net':{name:pathlib.Path('/proc/net/'+name).read_text() for name in ['tcp','tcp6','udp','udp6']}}
    if baseline['run_directory_existed']:raise RuntimeError('Owned run namespace already exists')
    SITE.mkdir(mode=0o755,parents=True);os.chmod(SITE,0o755)
    e=json.loads((FIXTURE/'environment.json').read_text());m=json.loads((FIXTURE/'manifest.json').read_text())
    s={'version':1,'status':'PREPARING','baseline':baseline,'source_commit':run(['git','-c','safe.directory='+str(REPO),'rev-parse','HEAD'],REPO),'private_root':str(SITE/'private'),'fixture':str(FIXTURE),'instance_id':str(uuid.uuid4()),'containers':[],'host_processes':[],'backend_node_env':e['NODE_ENV'],'scope':'Actual production source/strict TLS and signature paths against isolated native fixture; SIMULATED site-time only; one physical Windows receiver; no deployed production/NTP/fleet qualification'};save(s)
    frozen=SITE/'frozen';frozen.mkdir(mode=0o755)
    archive=subprocess.Popen(['git','-c','safe.directory='+str(REPO),'archive','HEAD','darshan-server','darshan-media','deploy/production/media','scripts/site-time'],cwd=REPO,stdout=subprocess.PIPE)
    subprocess.run(['tar','-x','-C',str(frozen)],stdin=archive.stdout,check=True);archive.stdout.close()
    if archive.wait()!=0:raise RuntimeError('Frozen source archive failed')
    host=SITE/'host-tools';host.mkdir(mode=0o755)
    for source in ['darshan-media/host-watchdog.py','deploy/production/media/host-witness.py','deploy/production/media/provision-private.py']:
        shutil.copy2(frozen/source,host/pathlib.Path(source).name)
    for name in ['site-time-local-live-transports.py','site-time-local-live-s3-gateway.mjs']:
        shutil.copy2(REPO/'scripts/qa'/name,host/name)
    private_root=SITE/'private';private_root.mkdir(mode=0o755);meta=SITE/'metadata.json'
    private(meta,json.dumps({'private_root':str(private_root),'backend_effective_uid':1000,'mediaOrigin':'https://192.168.1.9:18784','control_url':'https://192.168.1.9:18784','witness_url':m['api_base']+'/api/v1/internal/live-media-witness'}))
    run(['python3',host/'provision-private.py','backend','--metadata',meta])
    imports=SITE/'imports';imports.mkdir(mode=0o700)
    for name in ['authority.json','control-secret','witness-secret']:copy_private(private_root/'backend'/name,imports/name)
    working=SITE/'provision-cwd';working.mkdir(mode=0o700)
    private(working/'.env.production','MEDIA_RTC_TCP_PORT=18782\nMEDIA_RTC_UDP_PORT=18783\nMEDIA_BIND_ADDRESS=192.168.1.9\nMEDIA_PRIVATE_HOST=192.168.1.9\n')
    run(['python3',host/'provision-private.py','media','--metadata',meta,'--authority-import',imports/'authority.json','--control-import',imports/'control-secret','--witness-import',imports/'witness-secret'],working)
    for role,uid in [('backend',1000),('media',1000),('host',0)]:copy_private(e['CA_CERT_PATH'],private_root/role/'site-ca.crt',uid)
    # Sign the production provisioner's role-specific CSR; retain its private key.
    run(['openssl','x509','-req','-in',private_root/'media/media.csr','-CA',e['CA_CERT_PATH'],'-CAkey',e['CA_KEY_PATH'],'-set_serial','0x'+uuid.uuid4().hex,'-out',private_root/'media/media.crt','-days','3','-copy_extensions','copy'])
    os.chown(private_root/'media/media.crt',1000,1000);os.chmod(private_root/'media/media.crt',0o600)
    patch={'DARSHAN_LIVE_RUNTIME_ENABLED':'true','DARSHAN_LIVE_AUTHORITY_FILE':str(private_root/'backend/authority.json'),'DARSHAN_LIVE_MEDIA_CONTROL_URL':'https://192.168.1.9:18784','DARSHAN_LIVE_MEDIA_CA_CERT_PATH':str(private_root/'backend/site-ca.crt'),'DARSHAN_LIVE_MEDIA_CONTROL_SECRET_FILE':str(private_root/'backend/control-secret'),'DARSHAN_LIVE_NODE_WITNESS_SECRET_FILE':str(private_root/'backend/witness-secret'),'DEVICE_DESIRED_STATE_ENABLED':'true','COMMAND_OUTBOX_WRITE_ENABLED':'true'}
    private(SITE/'api-environment-patch.json',json.dumps(patch,indent=2));s['api_environment_patch']=str(SITE/'api-environment-patch.json')
    copy_private(FIXTURE/'environment.json',SITE/'api-environment-before.json')
    tpath=pathlib.Path(e['DARSHAN_SITE_TIME_CONFIG']);tc=json.loads(tpath.read_text());health=pathlib.Path(tc['health_file'])
    if not str(tpath).startswith('/run/') or not str(health).startswith('/run/'):raise RuntimeError('Expected protected /run QA time inputs')
    s['time_mounts']=sorted({str(tpath.parent),str(health.parent)})
    runroot=pathlib.Path('/run/darshan-owned-local-live-20261129');runroot.mkdir(mode=0o755)
    heartbeat=runroot/'heartbeat';heartbeat.mkdir(mode=0o700);os.chown(heartbeat,1000,1000)
    lease_parent=pathlib.Path('/run/darshan-media-host-lease');s['lease_parent_existed']=lease_parent.exists();lease_parent.mkdir(mode=0o755,exist_ok=True);lease=lease_parent/s['instance_id'];lease.mkdir(mode=0o755);s['lease_directory']=str(lease);s['heartbeat_directory']=str(heartbeat)
    # Production code itself checks actual tmpfs, ancestor ownership and mount RO.
    run(['python3',host/'site-time-local-live-transports.py','prepare'])
    production=json.loads((SITE/'production-environment-patch.json').read_text())
    base={**e,**patch,**production['set'],'DARSHAN_RELEASE_ID':'owned-local-live-0229433','HOST':'192.168.1.9','PORT':'34443','APP_PUBLIC_BASE_URL':'https://192.168.1.9:18786','CORS_ORIGINS':'https://192.168.1.9:18786'}
    for key in production['remove']:base.pop(key,None)
    envfile(SITE/'api.env',{**base,'DARSHAN_PROCESS_ROLE':'api','DARSHAN_RUNTIME_CONTAINER':'true','PATH':'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'})
    worker={**base,'DARSHAN_PROCESS_ROLE':'worker','DARSHAN_RUNTIME_CONTAINER':'true','FFMPEG_PATH':'/usr/bin/ffmpeg'}
    # PATH supplied by fixture host must not hide image executables.
    worker['PATH']='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
    envfile(SITE/'worker.env',worker)
    media={'NODE_ENV':'production','DARSHAN_MEDIA_AUTHORITY_MODE':'backend','DARSHAN_MEDIA_AUTHORITY_FILE':'/private/authority.json','DARSHAN_MEDIA_CONTROL_SECRET_FILE':'/private/control-secret','DARSHAN_MEDIA_BACKEND_AUTHORITY_URL':m['api_base']+'/api/v1/internal/live-authority','DARSHAN_MEDIA_BACKEND_CA_FILE':'/private/site-ca.crt','DARSHAN_MEDIA_TLS_CERT_FILE':'/private/media.crt','DARSHAN_MEDIA_TLS_KEY_FILE':'/private/media.key','DARSHAN_MEDIA_SIGNAL_URL':'wss://192.168.1.9:18780','DARSHAN_MEDIA_ALLOWED_ORIGINS':'https://192.168.1.9:18786,null,file://','DARSHAN_MEDIA_CONTROL_HOST':'0.0.0.0','DARSHAN_MEDIA_CONTROL_PORT':'18784','DARSHAN_MEDIA_SIGNAL_HOST':'0.0.0.0','DARSHAN_MEDIA_SIGNAL_PORT':'18780','DARSHAN_MEDIA_SFU_URL':'http://127.0.0.1:18781','DARSHAN_MEDIA_SFU_CONFIG_FILE':'/private/livekit.yaml','DARSHAN_MEDIA_SFU_CONTAINER_WILDCARD_BIND':'true','DARSHAN_MEDIA_NODE_INSTANCE_ID':s['instance_id'],'DARSHAN_MEDIA_SUPERVISOR_STATE_FILE':'/run/darshan-media-watchdog/supervisor.json','DARSHAN_MEDIA_HOST_LEASE_FILE':'/run/darshan-media-host-lease/lease.json','DARSHAN_SITE_TIME_CONFIG':str(tpath)}
    media.update(dict(line.split('=',1) for line in (private_root/'media/signing.env').read_text().splitlines()));envfile(SITE/'media.env',media)
    config_preflight(s)
    s['source_sha256']={str(p.relative_to(frozen)):hashlib.sha256(p.read_bytes()).hexdigest() for p in frozen.rglob('*') if p.is_file()}
    s['backend_node_env']='production';s['status']='PREPARED_TRANSPORT_ACTIVATION_AND_NATIVE_STOP_PENDING';save(s);print(json.dumps(public(s)))
def config_preflight(s):
    frozen=pathlib.Path(s.get('frozen_root',str(SITE/'frozen')));private_root=SITE/'private'
    (frozen/'darshan-server/node_modules').mkdir(mode=0o755,exist_ok=True)
    if 'time_mounts' not in s:
        e=json.loads((FIXTURE/'environment.json').read_text());t=pathlib.Path(e['DARSHAN_SITE_TIME_CONFIG']);health=pathlib.Path(json.loads(t.read_text())['health_file']);s['time_mounts']=sorted({str(t.parent),str(health.parent)})
    save(s)
    # Actual frozen config-only CLI: no network/listener/DB mutation.
    s['production_config_preflight']={}
    for role in ['api','worker']:
        argv=['docker','run','--pull=never','--rm','--network=none','--user','1000:1000','--cpus=0.2','--memory=256m','--pids-limit=64','--read-only','--tmpfs','/tmp:mode=1777,size=16m','--env-file',SITE/(role+'.env'),'--entrypoint','node','-w','/app']
        mount(argv,frozen/'darshan-server','/app');mount(argv,REPO/'darshan-server/node_modules','/app/node_modules');mount(argv,FIXTURE);mount(argv,private_root/'backend')
        for path in s['time_mounts']:mount(argv,path)
        argv+=['darshan-server-api:latest','--import','tsx','scripts/live-runtime-preflight.ts']
        result=run(argv)
        if not any('"valid":true' in line and '"enabled":true' in line for line in result.splitlines()):raise RuntimeError('Frozen production '+role+' config-only preflight did not confirm valid enabled inputs')
        s['production_config_preflight'][role]='PASS_ACTUAL_FROZEN_CONFIG_ONLY'
        save(s)
def adopt_admin():
    import base64
    s=json.loads(STATE.read_text())
    t=json.loads((SITE/'transport-state.json').read_text())
    if t['status']!='TLS_TRANSPORTS_READY':raise RuntimeError('Strict TLS transports required for normal adoption CLI')
    token=(FIXTURE/'admin-token').read_text().strip();claims=json.loads(base64.urlsafe_b64decode(token.split('.')[1]+'==='));email=claims.get('email')
    if not isinstance(email,str) or '\n' in email or '@' not in email:raise RuntimeError('Existing private native admin identity unavailable')
    owned_account=SITE/'private/backend/owned-bootstrap-account.json'
    if owned_account.exists():email=json.loads(owned_account.read_text())['email']
    release='owned-local-live-0229433'
    for role in ['api','worker']:
        path=SITE/(role+'.env');lines=path.read_text().splitlines();lines=[line for line in lines if not line.startswith('DARSHAN_RELEASE_ID=')];path.write_text('\n'.join(lines)+'\nDARSHAN_RELEASE_ID='+release+'\n');path.chmod(0o600)
    args_path=SITE/'private/backend/bootstrap-adoption-superadmin-args.json' if owned_account.exists() else SITE/'private/backend/bootstrap-adoption-args.json'
    private(args_path,json.dumps(['--email',email,'--release-id',release,'--ticket','owned-local-live-20261129-reviewed-fixture-adoption','--json']),1000)
    argv=['docker','run','--pull=never','--rm','--network=host','--user','1000:1000','--cpus=0.25','--memory=256m','--pids-limit=64','--read-only','--tmpfs','/tmp:mode=1777,size=16m','--env-file',SITE/'api.env','--entrypoint','node','-w','/app']
    mount(argv,SITE/'frozen/darshan-server','/app');mount(argv,REPO/'darshan-server/node_modules','/app/node_modules');mount(argv,FIXTURE);mount(argv,SITE/'private/backend')
    for path in s['time_mounts']:mount(argv,path)
    wrapper="const fs=require('fs');process.argv=['node','scripts/production-bootstrap-adopt.ts',...JSON.parse(fs.readFileSync(process.env.OWNED_ADOPTION_ARGS,'utf8'))];import('./scripts/production-bootstrap-adopt.ts');"
    # Only a protected argument-file path crosses Docker argv; actual ordinary CLI validates the admin.
    argv.insert(argv.index('--entrypoint'),'--env');argv.insert(argv.index('--entrypoint'),'OWNED_ADOPTION_ARGS='+str(args_path))
    argv+=['darshan-server-api:latest','--import','tsx','-e',wrapper]
    output=run(argv);private(SITE/('bootstrap-adoption-superadmin-result.private.json' if owned_account.exists() else 'bootstrap-adoption-result.private.json'),output)
    result=None
    for line in output.splitlines():
        try:
            value=json.loads(line)
            if value.get('code','').startswith('PRODUCTION_BOOTSTRAP_'):result=value
        except (ValueError,AttributeError):pass
    if not result or result.get('status') not in ['created','already_initialized']:raise RuntimeError('Normal production bootstrap adoption did not confirm success')
    s['production_bootstrap_adoption']={'status':result['status'],'code':result['code'],'release_id':release,'ordinary_cli':True};save(s);print(json.dumps(s['production_bootstrap_adoption']))
def create_owned_admin():
    import secrets
    s=json.loads(STATE.read_text())
    if json.loads((SITE/'transport-state.json').read_text())['status']!='TLS_TRANSPORTS_READY':raise RuntimeError('Actual TLS transports required')
    account=SITE/'private/backend/owned-bootstrap-account.json'
    if account.exists():raise RuntimeError('Owned production account already exists; do not duplicate')
    email='owned-live-'+uuid.uuid4().hex[:12]+'@qa.invalid';password_file=SITE/'private/backend/owned-bootstrap-password'
    private(password_file,'Aa1!'+secrets.token_hex(24),1000)
    args_path=SITE/'private/backend/create-admin-args.json'
    private(args_path,json.dumps(['create-admin','--email',email,'--password-file',str(password_file),'--ticket','owned-local-live-20261129-approved-account','--role','SUPER_ADMIN','--first-name','Owned','--last-name','LiveQA','--json']),1000)
    argv=['docker','run','--pull=never','--rm','--network=host','--user','1000:1000','--cpus=0.25','--memory=256m','--pids-limit=64','--read-only','--tmpfs','/tmp:mode=1777,size=16m','--env-file',SITE/'api.env','--env','OWNED_ADMIN_ARGS='+str(args_path),'--entrypoint','node','-w','/app']
    mount(argv,SITE/'frozen/darshan-server','/app');mount(argv,REPO/'darshan-server/node_modules','/app/node_modules');mount(argv,FIXTURE);mount(argv,SITE/'private/backend')
    for path in s['time_mounts']:mount(argv,path)
    wrapper="const fs=require('fs');process.argv=['node','scripts/admin-cli.ts',...JSON.parse(fs.readFileSync(process.env.OWNED_ADMIN_ARGS,'utf8'))];import('./scripts/admin-cli.ts');"
    argv+=['darshan-server-api:latest','--import','tsx','-e',wrapper]
    output=run(argv);private(SITE/'create-admin-result.private.json',output)
    result=None
    for line in output.splitlines():
        try:
            value=json.loads(line)
            if value.get('status')=='created' and value.get('account',{}).get('roleName')=='SUPER_ADMIN':result=value
        except (ValueError,AttributeError):pass
    if not result:raise RuntimeError('Normal production administrator create CLI failed')
    private(account,json.dumps({'email':email,'account_id':result['account']['id'],'password_file':str(password_file),'owner':'site-time-local-live-20261129','cleanup':'Owned disposable fixture database final cleanup; preserve prior ADMIN identity'}),1000)
    s['owned_production_super_admin']={'account_id':result['account']['id'],'ordinary_cli':True,'private_metadata':str(account)};save(s)
    print(json.dumps({'status':'OWNED_SUPER_ADMIN_CREATED','account_id':result['account']['id'],'ordinary_cli':True}))
    adopt_admin()
def reset_stopped_attempt():
    s=json.loads(STATE.read_text())
    if s['status']!='STOPPED_EVIDENCE_RETAINED':raise RuntimeError('Exact stopped attempt required')
    attempts=s.setdefault('closed_attempts',[]);number=len(attempts)+1
    for cid in s['containers']:
        info=json.loads(run(['docker','inspect',cid]))[0]
        if info['State']['Running'] or info['Config']['Labels'].get('com.darshan.qa.owner')!='site-time-local-live-20261129':raise RuntimeError('Stopped exact-owned container fence required')
        run(['docker','rename',cid,info['Name'].lstrip('/')+'-closed-attempt'+str(number)])
    record={k:s.get(k) for k in ['source_commit','frozen_root','host_tools','release_id','instance_id','containers','host_processes','api_container_id','worker_container_id','media_container_id','witness_death_acknowledged']}
    for name in ['watchdog.log','witness.log','s3-gateway.log']:
        path=SITE/name
        if path.exists():path.rename(SITE/(name+'.closed-attempt'+str(number)))
    attempts.append(record);s['instance_id']=str(uuid.uuid4());s['containers']=[];s['host_processes']=[]
    for key in ['api_container_id','worker_container_id','media_container_id']:s[key]=None
    rr=pathlib.Path('/run/darshan-owned-local-live-20261129');heartbeat=rr/('heartbeat-'+s['instance_id']);heartbeat.mkdir(mode=0o700);os.chown(heartbeat,1000,1000)
    parent=pathlib.Path('/run/darshan-media-host-lease');s['lease_parent_existed']=parent.exists();parent.mkdir(mode=0o755,exist_ok=True);lease=parent/s['instance_id'];lease.mkdir(mode=0o755)
    s['heartbeat_directory']=str(heartbeat);s['lease_directory']=str(lease)
    env=SITE/'media.env';lines=env.read_text().splitlines();lines=[line for line in lines if not line.startswith('DARSHAN_MEDIA_NODE_INSTANCE_ID=')];env.write_text('\n'.join(lines)+'\nDARSHAN_MEDIA_NODE_INSTANCE_ID='+s['instance_id']+'\n');env.chmod(0o600)
    metadata=SITE/'metadata.json';value=json.loads(metadata.read_text());value['control_url']='https://192.168.1.9:18784';metadata.write_text(json.dumps(value));metadata.chmod(0o600)
    s['status']='PREPARED_TRANSPORT_ACTIVATION_AND_NATIVE_STOP_PENDING';s['cleanup_complete']=False;save(s);print(json.dumps({'status':s['status'],'closed_attempts':len(attempts),'instance_id':s['instance_id']}))
def refresh_frozen_source():
    s=json.loads(STATE.read_text())
    if s['status'] not in ['STOPPED_EVIDENCE_RETAINED','PREPARED_TRANSPORT_ACTIVATION_AND_NATIVE_STOP_PENDING']:raise RuntimeError('Stopped or reset owned runtime required for source refresh')
    for cid in s['containers']:
        info=json.loads(run(['docker','inspect',cid]))[0]
        if info['State']['Running'] or info['Config']['Labels'].get('com.darshan.qa.owner')!='site-time-local-live-20261129':raise RuntimeError('Exact owned services must be stopped before source refresh')
    run(['git','-c','safe.directory='+str(REPO),'diff','--quiet','HEAD','--','darshan-server/src','darshan-server/scripts','darshan-server/package.json','darshan-server/package-lock.json','darshan-server/tsconfig.json','darshan-server/tsconfig.production.json','darshan-server/tsconfig.production-cli.json','darshan-server/tsconfig.scripts.json','darshan-server/drizzle','darshan-server/config','darshan-media/src','darshan-media/host-watchdog.py','darshan-media/package.json','darshan-media/package-lock.json','deploy/production/media',':(glob)scripts/site-time/*.ps1',':(glob)scripts/site-time/*.cjs',':(glob)scripts/site-time/*.py',':(glob)scripts/site-time/*.sh'],REPO)
    commit=run(['git','-c','safe.directory='+str(REPO),'rev-parse','HEAD'],REPO);frozen=SITE/('frozen-current-'+commit[:12])
    if frozen.exists():raise RuntimeError('Current source freeze already exists; inspect rather than overwrite')
    frozen.mkdir(mode=0o755)
    archive=subprocess.Popen(['git','-c','safe.directory='+str(REPO),'archive','HEAD','darshan-server','darshan-media','deploy/production/media','scripts/site-time'],cwd=REPO,stdout=subprocess.PIPE)
    subprocess.run(['tar','-x','-C',str(frozen)],stdin=archive.stdout,check=True);archive.stdout.close()
    if archive.wait()!=0:raise RuntimeError('Current candidate archive failed')
    (frozen/'darshan-server/node_modules').mkdir(mode=0o755)
    tools=SITE/('host-tools-'+commit[:12]);tools.mkdir(mode=0o755)
    for source in ['darshan-media/host-watchdog.py','deploy/production/media/host-witness.py','deploy/production/media/provision-private.py']:shutil.copy2(frozen/source,tools/pathlib.Path(source).name)
    for name in ['site-time-local-live-s3-gateway.mjs','site-time-local-live-transports.py']:shutil.copy2(REPO/'scripts/qa'/name,tools/name)
    s.setdefault('source_candidates',[]).append({'source_commit':s['source_commit'],'frozen_root':s.get('frozen_root',str(SITE/'frozen')),'source_sha256':s.get('source_sha256',{})})
    s['source_commit']=commit;s['frozen_root']=str(frozen);s['host_tools']=str(tools)
    release='owned-local-live-'+commit[:7]
    for role in ['api','worker']:
        path=SITE/(role+'.env');lines=[line for line in path.read_text().splitlines() if not line.startswith('DARSHAN_RELEASE_ID=')];path.write_text('\n'.join(lines)+'\nDARSHAN_RELEASE_ID='+release+'\n');path.chmod(0o600)
    s['release_id']=release;s['source_sha256']={str(p.relative_to(frozen)):hashlib.sha256(p.read_bytes()).hexdigest() for p in frozen.rglob('*') if p.is_file()};save(s)
    config_preflight(s);save(s);print(json.dumps({'status':'CURRENT_IMMUTABLE_SOURCE_AND_PRODUCTION_CONFIG_READY','source_commit':commit,'frozen_root':str(frozen),'release_id':release,'source_files':len(s['source_sha256']),'production_config_preflight':s['production_config_preflight']}))
def terminal_tls_contract():
    s=json.loads(STATE.read_text());current=run(['git','-c','safe.directory='+str(REPO),'rev-parse','HEAD'],REPO)
    if current!=s['source_commit']:raise RuntimeError('Freeze current committed source before actual TLS contract')
    frozen=pathlib.Path(s.get('frozen_root',str(SITE/'frozen')))
    argv=['docker','run','--pull=never','--rm','--label',LABEL,'--network=host','--user','1000:1000','--cpus=0.25','--memory=256m','--pids-limit=64','--read-only','--tmpfs','/tmp:mode=1777,size=16m','--env-file',SITE/'api.env','--env','OWNED_CURRENT_SERVER_MODULE=/app/src/services/live-media-client.ts','--env','TSX_TSCONFIG_PATH=/app/tsconfig.json','--entrypoint','node','-w','/app']
    mount(argv,frozen/'darshan-server','/app');mount(argv,REPO/'darshan-server/node_modules','/app/node_modules');mount(argv,FIXTURE);mount(argv,SITE/'private/backend');mount(argv,REPO/'scripts/qa/site-time-local-live-terminal-tls-contract.ts','/owned/terminal-contract.mts')
    argv+=['darshan-server-api:latest','--import','tsx','/owned/terminal-contract.mts','--run-owned-terminal-tls-contract']
    output=run(argv);result=None
    for line in output.splitlines():
        try:
            value=json.loads(line)
            if value.get('scope','').startswith('Actual isolated HTTPS/TLS production media-client protocol contract'):result=value
        except (ValueError,AttributeError):pass
    if not result or result.get('status')!='PASS' or result.get('all_tls') is not True:raise RuntimeError('Actual isolated TLS terminal contract did not pass')
    path=SITE/('terminal-real-tls-contract-'+current[:12]+'.json');private(path,json.dumps(result,indent=2));s['terminal_real_tls_contract']={'status':'PASS','source_commit':current,'private_proof':str(path),'scope':result['scope']};save(s);print(json.dumps(s['terminal_real_tls_contract']))
def launch_monitor(s,name,args):
    log=open(SITE/(name+'.log'),'ab');p=subprocess.Popen([str(x) for x in args],stdout=log,stderr=log,start_new_session=True);log.close()
    ticks=pathlib.Path('/proc/'+str(p.pid)+'/stat').read_text().split(') ',1)[1].split()[19]
    s['host_processes'].append({'name':name,'pid':p.pid,'start_ticks':ticks});save(s)
def start():
    s=json.loads(STATE.read_text());e=json.loads((FIXTURE/'environment.json').read_text());patch=json.loads((SITE/'api-environment-patch.json').read_text())
    if s['status']!='PREPARED_TRANSPORT_ACTIVATION_AND_NATIVE_STOP_PENDING':raise RuntimeError('Prepared state required')
    transport=json.loads((SITE/'transport-state.json').read_text())
    if transport['status']!='TLS_TRANSPORTS_READY':raise RuntimeError('Activate actual TLS transports before production API/worker')
    import socket
    probe=socket.socket()
    try:probe.bind(('192.168.1.9',34443))
    except OSError:raise RuntimeError('Root must stop exact native fixture API first; production API port occupied')
    finally:probe.close()
    current=run(['git','-c','safe.directory='+str(REPO),'rev-parse','HEAD'],REPO)
    if current!=s['source_commit']:raise RuntimeError('Candidate changed since frozen preparation')
    s['status']='STARTING';save(s)
    host=pathlib.Path(s.get('host_tools',str(SITE/'host-tools')));frozen=pathlib.Path(s.get('frozen_root',str(SITE/'frozen')));private_root=SITE/'private';rr=pathlib.Path('/run/darshan-owned-local-live-20261129');heartbeat=pathlib.Path(s['heartbeat_directory']);lease=pathlib.Path(s['lease_directory'])
    node=shutil.which('node')
    if not node:raise RuntimeError('Owned helper Node executable unavailable')
    launch_monitor(s,'s3-gateway',[node,host/'site-time-local-live-s3-gateway.mjs','--serve-owned-s3-tls'])
    deadline=time.monotonic()+5
    while True:
        try:
            with socket.create_connection(('192.168.1.9',18787),timeout=.5):break
        except OSError:
            if time.monotonic()>deadline:raise RuntimeError('Owned S3 TLS gateway startup deadline')
            time.sleep(.1)
    api=['docker','run','--pull=never','-d','--name','darshan-owned-live-api-20261129','--label',LABEL,'--restart=no','--user','1000:1000','--network=host','--cpus=0.75','--memory=512m','--pids-limit=128','--read-only','--tmpfs','/tmp:mode=1777,size=64m','--env-file',SITE/'api.env','--entrypoint','node','-w','/app']
    mount(api,frozen/'darshan-server','/app');mount(api,REPO/'darshan-server/node_modules','/app/node_modules');mount(api,FIXTURE);mount(api,private_root/'backend')
    for path in s['time_mounts']:mount(api,path)
    api+=['darshan-server-api:latest','--import','tsx','src/index.ts','--role=api'];aid=run(api);s['api_container_id']=aid;s['containers'].append(aid);save(s)
    # Mounted current tracked source plus locked installed host dependencies; cached image supplies tools only.
    worker=['docker','run','--pull=never','-d','--name','darshan-owned-live-worker-20261129','--label',LABEL,'--restart=no','--user','1000:1000','--network=host','--cpus=0.75','--memory=512m','--pids-limit=160','--read-only','--tmpfs','/tmp:mode=1777,size=96m','--env-file',SITE/'worker.env','--entrypoint','node','-w','/app']
    mount(worker,frozen/'darshan-server','/app');mount(worker,REPO/'darshan-server/node_modules','/app/node_modules');mount(worker,FIXTURE);mount(worker,private_root/'backend');
    for path in s['time_mounts']:mount(worker,path)
    worker+=['darshan-server-api:latest','--import','tsx','src/index.ts','--role=worker'];wid=run(worker);s['worker_container_id']=wid;s['containers'].append(wid);save(s)
    media=['docker','run','--pull=never','-d','--name','darshan-owned-live-media-20261129','--label',LABEL,'--label','com.darshan.media.managed=1','--label','com.darshan.media.role=media-node','--label','com.darshan.media.instance='+s['instance_id'],'--restart=no','--user','1000:1000','--cpus=1','--memory=512m','--pids-limit=128','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges:true','--tmpfs','/tmp:mode=1777,size=32m','--env-file',SITE/'media.env','--entrypoint','node']
    for port,proto in [(18780,'tcp'),(18784,'tcp'),(18782,'tcp'),(18783,'udp')]:media+=['-p','192.168.1.9:'+str(port)+':'+str(port)+'/'+proto]
    mount(media,frozen/'darshan-media/src','/app/src');mount(media,private_root/'media','/private');mount(media,heartbeat,'/run/darshan-media-watchdog',False);mount(media,lease,'/run/darshan-media-host-lease')
    for path in s['time_mounts']:mount(media,path)
    media+=['darshan-media:2026-11-17-r1','/app/src/supervisor.js'];cid=run(media);s['media_container_id']=cid;s['containers'].append(cid);save(s)
    image=run(['docker','inspect','--format','{{.Image}}',cid]);s['media_image_id']=image;save(s)
    launch_monitor(s,'watchdog',['python3',host/'host-watchdog.py','--container-id',cid,'--instance-id',s['instance_id'],'--heartbeat',heartbeat/'supervisor.json','--heartbeat-uid','1000','--host-lease-file',lease/'lease.json','--witness-ready-file',lease/'witness.json'])
    launch_monitor(s,'witness',['python3',host/'host-witness.py','watch','--metadata',SITE/'metadata.json','--outbox',private_root/'host/witness-outbox','--container-id',cid,'--image-id',image,'--instance-id',s['instance_id'],'--heartbeat',heartbeat/'supervisor.json','--readiness-directory',lease])
    deadline=time.monotonic()+20
    while True:
        try:run(['python3',host/'provision-private.py','check-backend','--metadata',SITE/'metadata.json']);break
        except RuntimeError:
            if time.monotonic()>deadline:raise RuntimeError('Owned strict media readiness deadline; preserve state/logs and stop exact owned IDs')
            time.sleep(.5)
    deadline=time.monotonic()+30
    ctx=ssl.create_default_context(cafile=e['CA_CERT_PATH'])
    while True:
        info=json.loads(run(['docker','inspect',wid]))[0]
        if not info['State']['Running']:raise RuntimeError('Owned production-source worker exited; inspect private logs')
        try:
            with urllib.request.urlopen('https://192.168.1.9:34443/api/v1/health/ready',context=ctx,timeout=3) as reply:
                readiness=json.loads(reply.read())
                if reply.status==200 and readiness.get('ready') is True and readiness.get('checks',{}).get('worker')=='ok':break
        except Exception:pass
        if time.monotonic()>deadline:raise RuntimeError('Actual production API and worker heartbeat readiness deadline')
        time.sleep(.5)
    s['production_readiness']=readiness
    pg_proof=json.loads(run([node,REPO/'scripts/qa/site-time-local-live-pg-transports.mjs','--verify-owned-all-pg-tls']))
    if pg_proof.get('status')!='PASS':raise RuntimeError('Actual all-client PostgreSQL TLS verification failed')
    s['all_pg_clients_tls']=pg_proof
    s['status']='PRODUCTION_TLS_API_MEDIA_AND_WORKER_READY';save(s);print(json.dumps(public(s)))
def stop():
    s=json.loads(STATE.read_text())
    # Root must first perform normal presenter Stop/publication Take Down.
    ordered=([s['media_container_id']] if s.get('media_container_id') else [])+[cid for cid in reversed(s['containers']) if cid!=s.get('media_container_id')]
    for cid in ordered:
        info=json.loads(run(['docker','inspect',cid]))[0]
        if info['Config']['Labels'].get('com.darshan.qa.owner')!='site-time-local-live-20261129':raise RuntimeError('Cleanup ownership fence failed')
        run(['docker','stop','--time','2',cid])
        if cid==s.get('media_container_id'):
            deadline=time.monotonic()+4
            outbox=SITE/'private/host/witness-outbox'
            ack=outbox/(s['instance_id']+'.ack')
            while time.monotonic()<deadline and not ack.exists():time.sleep(.1)
            s['witness_death_acknowledged']=ack.exists();save(s)
    for p in s['host_processes']:
        try:
            ticks=pathlib.Path('/proc/'+str(p['pid'])+'/stat').read_text().split(') ',1)[1].split()[19]
            if ticks!=p['start_ticks']:raise RuntimeError('Host process identity changed; cleanup refused')
            os.kill(p['pid'],signal.SIGTERM)
        except FileNotFoundError:pass
    s['status']='STOPPED_EVIDENCE_RETAINED';s['cleanup_complete']=True;save(s);print(json.dumps(public(s)))
if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('action',choices=['prepare','validate-prepared-config','adopt-existing-owned-admin','create-owned-super-admin','reset-stopped-attempt','refresh-frozen-current-source','run-owned-terminal-tls-contract','start-owned-runtime','stop-owned-runtime','status']);a=parser.parse_args()
    if os.geteuid()!=0:raise SystemExit('Root-owned preparation/runtime required; root coordinator supplies privileged execution')
    try:
        if a.action=='prepare':prepare()
        elif a.action=='validate-prepared-config':
            s=json.loads(STATE.read_text());config_preflight(s);s['backend_node_env']='production';s['api_environment_patch']=str(SITE/'api-environment-patch.json');current_frozen=pathlib.Path(s.get('frozen_root',str(SITE/'frozen')));s['source_sha256']={str(p.relative_to(current_frozen)):hashlib.sha256(p.read_bytes()).hexdigest() for p in current_frozen.rglob('*') if p.is_file()};s['status']='PREPARED_TRANSPORT_ACTIVATION_AND_NATIVE_STOP_PENDING';save(s);print(json.dumps(public(s)))
        elif a.action=='adopt-existing-owned-admin':adopt_admin()
        elif a.action=='create-owned-super-admin':create_owned_admin()
        elif a.action=='reset-stopped-attempt':reset_stopped_attempt()
        elif a.action=='refresh-frozen-current-source':refresh_frozen_source()
        elif a.action=='run-owned-terminal-tls-contract':terminal_tls_contract()
        elif a.action=='start-owned-runtime':start()
        elif a.action=='stop-owned-runtime':stop()
        else:print(json.dumps(public(json.loads(STATE.read_text()))))
    except Exception as error:
        if a.action=='start-owned-runtime' and STATE.exists():
            try:stop()
            except Exception:pass
        # Exceptions from dependencies can include credentials: expose only own fixed errors.
        print(json.dumps({'status':'FAILED','code':str(error) if isinstance(error,RuntimeError) else type(error).__name__,'private_state':str(STATE)}));sys.exit(1)

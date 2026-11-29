#!/usr/bin/env python3
"""Goal-owned LAN HTTPS fixture; NATIVE_QA_PG_CONTAINER/BIND_HOST select owned infrastructure."""
import argparse,datetime,hashlib,json,os,pathlib,re,shutil,signal,ssl,stat,struct,subprocess,sys,tempfile,time,urllib.parse,urllib.request,uuid,zlib
REPO=pathlib.Path(__file__).resolve().parents[2]; SERVER=REPO/'darshan-server'
NODE='/home/hexmon/.nvm/versions/node/v20.20.2/bin/node'; PG=os.environ.get('NATIVE_QA_PG_CONTAINER','darshan-takedown-outbox-test-20261128')
def run(args,**kw):
    try:return subprocess.run(args,check=True,capture_output=True,**kw)
    except subprocess.CalledProcessError:raise RuntimeError('Fixture command failed; inspect owned logs ('+pathlib.Path(args[0]).name+')') from None

def private_input(file):
    p=pathlib.Path(file)
    if not p.is_absolute():raise RuntimeError('Absolute owned dependency input required')
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        before=os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or before.st_mode&0o077 or before.st_nlink!=1 or not 0<before.st_size<=16384:raise RuntimeError('Owned dependency input must be private, regular, single-link and current-user owned')
        raw=os.read(fd,16385);after=os.fstat(fd)
        if len(raw)!=before.st_size or (before.st_ino,before.st_mtime_ns,before.st_ctime_ns)!=(after.st_ino,after.st_mtime_ns,after.st_ctime_ns):raise RuntimeError('Owned dependency input changed during read')
        value=json.loads(raw)
        if not isinstance(value,dict):raise RuntimeError('Owned dependency input object required')
        return value,hashlib.sha256(raw).hexdigest()
    finally:os.close(fd)

def dependency_inputs():
    pg_file=os.environ.get('NATIVE_QA_PG_ENV_FILE');minio_file=os.environ.get('NATIVE_QA_MINIO_ENV_FILE')
    if bool(pg_file)!=bool(minio_file):raise RuntimeError('Select both owned PostgreSQL and MinIO input files')
    if not pg_file:
        return {'database_url':'postgresql://fixture:fixture@127.0.0.1:32769/owned_legacy_test','pg_container':PG,'pg_user':'fixture','minio':{'MINIO_ENDPOINT':'127.0.0.1','MINIO_PORT':'32770','MINIO_ACCESS_KEY':'fixtureminio','MINIO_SECRET_KEY':'fixture-minio-password','MINIO_USE_SSL':'false'},'evidence':{'mode':'legacy-owned-fixture'}}
    pg,pg_sha=private_input(pg_file);storage,storage_sha=private_input(minio_file)
    try:
        url=urllib.parse.urlsplit(pg['DATABASE_URL']);user=urllib.parse.unquote(url.username or '');port=url.port
        if url.scheme not in ('postgres','postgresql') or url.hostname!='127.0.0.1' or not port or url.fragment or not url.path.endswith('_test') or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}',user):raise ValueError()
        container=pg['PG_CONTAINER'];name=pg['PG_NAME']
        if not isinstance(container,str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}',container) or not isinstance(name,str) or not name.startswith('darshan-'):raise ValueError()
        if os.environ.get('NATIVE_QA_PG_CONTAINER') not in (None,container,name):raise ValueError()
        minio={k:str(storage[k]) for k in ('MINIO_ENDPOINT','MINIO_PORT','MINIO_ACCESS_KEY','MINIO_SECRET_KEY','MINIO_USE_SSL')}
        if minio['MINIO_ENDPOINT']!='127.0.0.1' or not 1<=int(minio['MINIO_PORT'])<=65535 or minio['MINIO_USE_SSL'] not in ('true','false') or not all(0<len(minio[k])<=512 for k in ('MINIO_ACCESS_KEY','MINIO_SECRET_KEY')):raise ValueError()
        if not isinstance(storage.get('container'),str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}',storage['container']):raise ValueError()
        if not isinstance(storage.get('name'),str) or not storage['name'].startswith('darshan-') or not storage.get('owner'):raise ValueError()
    except (ValueError,KeyError,TypeError):raise RuntimeError('Invalid owned loopback dependency profile') from None
    return {'database_url':pg['DATABASE_URL'],'pg_container':container,'pg_name':name,'pg_user':user,'minio':minio,'minio_container':storage['container'],'minio_name':storage['name'],'evidence':{'mode':'explicit-owned-inputs','pg_input_sha256':pg_sha,'minio_input_sha256':storage_sha,'pg_name':name,'minio_name':storage['name'],'owner':storage['owner']}}

def selected_time_config():
    file=os.environ.get('DARSHAN_SITE_TIME_CONFIG')
    if not file:return None
    p=pathlib.Path(file)
    if os.environ.get('NATIVE_QA_SIMULATED_SITE_TIME')!='1' or not str(p.parent).startswith('/run/darshan-site-time-qa-'):raise RuntimeError('Explicit owned SIMULATED site-time opt-in required')
    if not p.is_absolute():raise RuntimeError('Absolute protected simulated time configuration required')
    for node in (p,*p.parents):
        info=node.lstat()
        if stat.S_ISLNK(info.st_mode) or info.st_uid!=0 or info.st_mode&0o022:raise RuntimeError('Fixture time configuration must retain production protected-path checks')
    if not p.is_file() or p.stat().st_nlink!=1 or not 0<p.stat().st_size<=16384:raise RuntimeError('Protected regular fixture time configuration required')
    return str(p)

def time_ready(root,m):
    if not m.get('site_time_config'):return True
    try:
        with urllib.request.urlopen(m['api_base']+'/api/v1/time-health',context=context(root),timeout=3) as response:health=json.load(response)
        return health.get('status')=='healthy'
    except (OSError,ValueError):return False

def save(root,m):(root/'manifest.json').write_text(json.dumps(m,indent=2))
def envfile(root):return json.loads((root/'environment.json').read_text())
def context(root):return ssl.create_default_context(cafile=str(root/'ca.crt'))
def request(root,m,method,path,payload=None,idempotency_key=None):
    headers={'Authorization':'Bearer '+(root/'admin-token').read_text(),'Content-Type':'application/json','Idempotency-Key':idempotency_key or str(uuid.uuid4())}
    body=None if payload is None else json.dumps(payload).encode();req=urllib.request.Request(m['api_base']+path,data=body,method=method,headers=headers)
    try:
        with urllib.request.urlopen(req,context=context(root),timeout=20) as response:return json.load(response)
    except urllib.error.HTTPError as error:raise RuntimeError(str(error.code)+' '+error.read().decode())
def clear_owned_emergencies(root,m):
    results=[]
    for row in m.get('owned_emergencies',[]):
        if row.get('cleared'):continue
        emergency_id=str(uuid.UUID(row['id']))
        if row.get('fixture_id')!=m['fixture_id']:raise RuntimeError('Emergency ownership mismatch')
        result=request(root,m,'POST','/api/v1/emergency/'+emergency_id+'/clear',{'clear_reason':'Owned native QA '+m['fixture_id']+' cleanup'})
        if result.get('id')!=emergency_id:raise RuntimeError('Emergency clear response identity mismatch')
        row['cleared']=True;row['clear_result']=result;save(root,m);results.append(result)
    return results

def trigger_owned_emergency(root,m):
    if not m.get('device_id'):raise RuntimeError('Confirm the actual player pairing code first')
    owned=m.setdefault('owned_emergencies',[])
    if any(not row.get('cleared') for row in owned):raise RuntimeError('Clear the existing owned emergency before creating another')
    intent=m.get('emergency_intent')
    if not intent or intent.get('completed'):
        expires=(datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(seconds=120)).isoformat().replace('+00:00','Z')
        intent={'idempotency_key':'native-qa-'+m['fixture_id']+'-'+str(uuid.uuid4()),'payload':{'message':'NATIVE QA EMERGENCY '+m['fixture_id'],'severity':'HIGH','screen_ids':[m['device_id']],'screen_group_ids':[],'target_all':False,'expires_at':expires,'audit_note':'Owned native QA '+m['fixture_id']}}
        m['emergency_intent']=intent;save(root,m)
    # Save the exact request first: response-loss retries reuse its key/body.
    result=request(root,m,'POST','/api/v1/emergency/trigger',intent['payload'],idempotency_key=intent['idempotency_key'])
    emergency_id=str(uuid.UUID(result['id']))
    owned.append({'id':emergency_id,'fixture_id':m['fixture_id'],'cleared':False,'result':result})
    intent['completed']=True;save(root,m);return result

def png(rgb):
    def chunk(k,b):return struct.pack('!I',len(b))+k+b+struct.pack('!I',zlib.crc32(k+b)&0xffffffff)
    raw=b''.join(b'\0'+bytes(rgb)*640 for _ in range(360))
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('!2I5B',640,360,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b'')
def load(root):
    root=root.resolve();m=json.loads((root/'manifest.json').read_text())
    if not root.name.startswith('darshan-native-windows-qa-') or m['fixture_dir']!=str(root) or not m['database'].startswith('darshan_native_') or not m['database'].endswith('_test'):raise RuntimeError('Refusing non-owned fixture')
    return root,m
def docker_cli(root,env,action,*extra):
    args=['docker','run','--pull=never','--rm','--memory','256m','--cpus','0.5','--pids-limit','128','--network','host','-v',str(REPO)+':/app:ro','-v',str(root)+':/fixture:rw','-w','/app/darshan-server']
    mapped={**env,'DARSHAN_PLAYBACK_AUTHORITY_FILE':'/fixture/authority/witness.json'}
    for key in ['NODE_ENV','DATABASE_URL','JWT_SECRET','MINIO_ACCESS_KEY','MINIO_SECRET_KEY']:args+=['-e',key+'='+mapped[key]]
    return run(args+['node:20-bookworm','node','--import','tsx','scripts/ordinary-authority-witness.ts','--action',action,'--file','/fixture/authority/witness.json',*extra])
def setup(host):
    dependencies=dependency_inputs();time_config=selected_time_config()
    if dependencies.get('pg_name'):
        actual=run(['docker','inspect','--format','{{.Name}}',dependencies['pg_container']]).stdout.decode().strip().lstrip('/')
        if actual!=dependencies['pg_name']:raise RuntimeError('Selected PostgreSQL container ownership mismatch')
    if dependencies.get('minio_name'):
        actual=run(['docker','inspect','--format','{{.Name}}',dependencies['minio_container']]).stdout.decode().strip().lstrip('/')
        if actual!=dependencies['minio_name']:raise RuntimeError('Selected MinIO container ownership mismatch')
    root=pathlib.Path(tempfile.mkdtemp(prefix='darshan-native-windows-qa-'));root.chmod(0o700);suffix=uuid.uuid4().hex[:12]
    m={'fixture_dir':str(root),'fixture_id':suffix,'host':os.environ.get('NATIVE_QA_BIND_HOST',host),'advertised_host':host,'api_port':34443,'media_port':34444,'api_base':f'https://{host}:34443','media_base':f'https://{host}:34444','database':'darshan_native_'+suffix+'_test','object_prefix':'native-qa/'+suffix+'/','owned_pg_container':dependencies['pg_container'],'owned_pg_user':dependencies['pg_user'],'owned_minio_endpoint':dependencies['minio']['MINIO_ENDPOINT'],'owned_minio_use_ssl':dependencies['minio']['MINIO_USE_SSL'],'owned_minio_port':int(dependencies['minio']['MINIO_PORT']),'dependency_inputs':dependencies['evidence'],'site_time_config':time_config,'site_time_classification':'SIMULATED protected source measurement; real runtime guard; no actual NTP qualification' if time_config else 'NOT CONFIGURED','source_commit':run(['git','rev-parse','HEAD'],cwd=REPO).stdout.decode().strip(),'source_diff_sha256':hashlib.sha256(run(['git','diff'],cwd=REPO).stdout).hexdigest(),'created_at':datetime.datetime.now(datetime.timezone.utc).isoformat()}
    save(root,m)
    run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','3','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign','-subj','/CN=DARSHAN Native QA '+suffix,'-keyout',str(root/'ca.key'),'-out',str(root/'ca.crt')])
    run(['openssl','req','-newkey','rsa:2048','-nodes','-subj','/CN='+host,'-keyout',str(root/'server.key'),'-out',str(root/'server.csr')])
    (root/'server.ext').write_text('basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:'+host+',IP:127.0.0.1,DNS:localhost\n')
    run(['openssl','x509','-req','-days','3','-in',str(root/'server.csr'),'-CA',str(root/'ca.crt'),'-CAkey',str(root/'ca.key'),'-CAcreateserial','-extfile',str(root/'server.ext'),'-out',str(root/'server.crt')])
    for name in ['ca.key','server.key']:(root/name).chmod(0o600)
    for name,color in [('A',(220,35,45)),('B',(20,180,70)),('default',(30,75,220))]:(root/(name+'.png')).write_bytes(png(color))
    database_url=urllib.parse.urlsplit(dependencies['database_url'])._replace(path='/'+m['database']).geturl()
    env={**os.environ,'PATH':str(pathlib.Path(NODE).parent)+':'+os.environ['PATH'],'NODE_ENV':'test','DATABASE_URL':database_url,'JWT_SECRET':'native-qa-'+uuid.uuid4().hex+uuid.uuid4().hex,'JWT_EXPIRY':'28800',**dependencies['minio'],'MINIO_PUBLIC_ENDPOINT':m['media_base'],'SERVER_TLS_ENABLED':'true','TLS_CERT_PATH':str(root/'server.crt'),'TLS_KEY_PATH':str(root/'server.key'),'CA_CERT_PATH':str(root/'ca.crt'),'CA_KEY_PATH':str(root/'ca.key'),'DARSHAN_PLAYBACK_AUTHORITY_FILE':str(root/'authority/witness.json'),'DEVICE_AUTH_MODE':'signature','DEVICE_SOCKET_SIGNED_AUTH_ENABLED':'true','DEVICE_SOCKET_LEGACY_AUTH_ALLOWED':'false','NATIVE_WINDOWS_QA':'1','NATIVE_QA_DIR':str(root),'LOG_LEVEL':'warn','REALTIME_BUS_PROVIDER':'memory','COMMAND_OUTBOX_WRITE_ENABLED':'true','DEVICE_DESIRED_STATE_ENABLED':'true','OUTBOX_DISPATCH_ENABLED':'true','DARSHAN_REALTIME_SYNC_ENABLED':'true','SIGNHEX_DEPLOYMENT_ID':'native-qa-'+suffix,'SIGNHEX_SERVER_ID':'native-qa-api-'+suffix}
    if time_config:env['DARSHAN_SITE_TIME_CONFIG']=time_config
    # Store only fixture-required env, never an inherited developer secret.
    keys=set(env)-set(os.environ)|{'PATH','NODE_ENV','DATABASE_URL','JWT_SECRET','MINIO_ACCESS_KEY','MINIO_SECRET_KEY','MINIO_ENDPOINT','MINIO_PORT','MINIO_USE_SSL','MINIO_PUBLIC_ENDPOINT','LOG_LEVEL','DARSHAN_SITE_TIME_CONFIG'}
    stored={key:env[key] for key in keys if key in env};(root/'environment.json').write_text(json.dumps(stored));(root/'environment.json').chmod(0o600)
    run(['docker','exec',m['owned_pg_container'],'createdb','-U',m['owned_pg_user'],m['database']]);m['database_created']=True;save(root,m)
    run([NODE,'--import','tsx','scripts/test-database.ts','reset'],cwd=SERVER,env={**env,'TEST_DATABASE_URL':env['DATABASE_URL']})
    run(['docker','run','--pull=never','--rm','--memory','64m','--cpus','0.1','--pids-limit','64','--network','none','-v',str(root)+':/fixture:rw','node:20-bookworm','node','-e',"const fs=require('fs');fs.mkdirSync('/fixture/authority',{mode:0o755});fs.chmodSync('/fixture/authority',0o755)"])
    docker_cli(root,env,'write','--maintenance-confirmed','--deployment','native-qa-'+suffix,'--generation','1','--epoch',str(uuid.uuid4()))
    docker_cli(root,env,'reconcile','--maintenance-confirmed');docker_cli(root,env,'check')
    log=open(root/'backend.log','ab');process=subprocess.Popen([NODE,'--import','tsx','test/fixtures/native-windows-qa.fixture.ts'],cwd=SERVER,env=env,stdout=log,stderr=log,start_new_session=True)
    m['launcher_pid']=process.pid;save(root,m)
    for _ in range(120):
        time.sleep(.5);latest=json.loads((root/'manifest.json').read_text())
        if latest.get('pid') and time_ready(root,m):
            config={'apiBase':m['api_base'],'wsUrl':m['api_base'].replace('https:','wss:'),'deviceId':'','runtime':{'mode':'production'},'transportTls':{'enabled':True,'caPath':'REPLACE_WITH_WINDOWS_FIXTURE_CA_PATH','strictCertificateValidation':True},'realtime':{'enabled':True,'signedAuthEnabled':True},'mtls':{'enabled':False,'strictCertificateValidation':True}}
            (root/'player-config.fragment.json').write_text(json.dumps(config,indent=2))
            print(json.dumps({'ready':True,'fixture_dir':str(root),'api_base':m['api_base'],'media_base':m['media_base'],'ca_cert':str(root/'ca.crt'),'manifest':str(root/'manifest.json'),'pid':latest['pid'],'colors':{'A':'red','B':'green','default':'blue'}}));return
        if process.poll() is not None:raise RuntimeError('Fixture failed; inspect owned backend log: '+str(root/'backend.log'))
    raise RuntimeError('Startup timeout; inspect '+str(root/'backend.log'))
def start_existing(root,m):
    m.pop('pid',None);save(root,m)
    log=open(root/'backend.log','ab');process=subprocess.Popen([NODE,'--import','tsx','test/fixtures/native-windows-qa.fixture.ts'],cwd=SERVER,env={**os.environ,**envfile(root)},stdout=log,stderr=log,start_new_session=True)
    m['launcher_pid']=process.pid;save(root,m)
    for _ in range(80):
        time.sleep(.25);latest=json.loads((root/'manifest.json').read_text())
        if latest.get('pid') and time_ready(root,m):print(json.dumps({'ready':True,'fixture_dir':str(root),'pid':latest['pid']}));return
        if process.poll() is not None:raise RuntimeError('Restart failed; inspect owned backend log: '+str(root/'backend.log'))
    raise RuntimeError('Restart timeout')
def seed_extra(root,m):
    # Seven-object, two-page PDF with real xref offsets; no external PDF tool.
    objects=[b'<< /Type /Catalog /Pages 2 0 R >>',b'<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>']
    for index in [1,2]:
        content=('BT /F1 28 Tf 45 120 Td (NATIVE PDF PAGE '+str(index)+') Tj ET').encode()
        objects.extend([('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 180] /Resources << /Font << /F1 7 0 R >> >> /Contents '+str(4 if index==1 else 6)+' 0 R >>').encode(),b'<< /Length '+str(len(content)).encode()+b' >>\nstream\n'+content+b'\nendstream'])
    objects.append(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    pdf=b'%PDF-1.4\n';offsets=[0]
    for index,item in enumerate(objects,1):offsets.append(len(pdf));pdf+=str(index).encode()+b' 0 obj\n'+item+b'\nendobj\n'
    xref=len(pdf);pdf+=b'xref\n0 8\n0000000000 65535 f \n'+b''.join(('%010d 00000 n \n'%offset).encode() for offset in offsets[1:])+b'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n'+str(xref).encode()+b'\n%%EOF\n';(root/'pdf.pdf').write_bytes(pdf)
    if not (root/'video.mp4').exists():run(['docker','run','--pull=never','--rm','--network','none','--cpus','0.5','--memory','192m','-v',str(root)+':/fixture:rw','--entrypoint','ffmpeg','darshan-server-api:latest','-hide_banner','-loglevel','error','-filter_threads','1','-f','lavfi','-i','testsrc=size=320x180:rate=12','-t','2','-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-profile:v','baseline','-movflags','+faststart','-y','/fixture/video.mp4'])
    result=run([NODE,'--import','tsx','test/fixtures/native-windows-qa.fixture.ts','seed-extra'],cwd=SERVER,env={**os.environ,**envfile(root)})
    print(result.stdout.decode().strip())
def seed_audio(root,m):
    if not (root/'video_audio.mp4').exists():run(['docker','run','--pull=never','--rm','--network','none','--cpus','0.5','--memory','192m','-v',str(root)+':/fixture:rw','--entrypoint','ffmpeg','darshan-server-api:latest','-hide_banner','-loglevel','error','-filter_threads','1','-f','lavfi','-i','testsrc=size=320x180:rate=12','-f','lavfi','-i','sine=frequency=440:sample_rate=44100:duration=2','-t','2','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-profile:v','baseline','-c:a','aac','-b:a','48k','-af','volume=0.5','-movflags','+faststart','-y','/fixture/video_audio.mp4'])
    result=run([NODE,'--import','tsx','test/fixtures/native-windows-qa.fixture.ts','seed-audio'],cwd=SERVER,env={**os.environ,**envfile(root)})
    print(result.stdout.decode().strip())
def seed_readable_pdf(root,m):
    objects=[b'<< /Type /Catalog /Pages 2 0 R >>',b'<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>']
    for index in [1,2]:
        content=('BT /F1 28 Tf 80 90 Td (PAGE '+str(index)+') Tj ET').encode()
        objects.extend([('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 180] /Resources << /Font << /F1 7 0 R >> >> /Contents '+str(4 if index==1 else 6)+' 0 R >>').encode(),b'<< /Length '+str(len(content)).encode()+b' >>\nstream\n'+content+b'\nendstream'])
    objects.append(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
    pdf=b'%PDF-1.4\n';offsets=[0]
    for index,item in enumerate(objects,1):offsets.append(len(pdf));pdf+=str(index).encode()+b' 0 obj\n'+item+b'\nendobj\n'
    xref=len(pdf);pdf+=b'xref\n0 8\n0000000000 65535 f \n'+b''.join(('%010d 00000 n \n'%offset).encode() for offset in offsets[1:])+b'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n'+str(xref).encode()+b'\n%%EOF\n';(root/'pdf_readable.pdf').write_bytes(pdf)
    result=run([NODE,'--import','tsx','test/fixtures/native-windows-qa.fixture.ts','seed-readable-pdf'],cwd=SERVER,env={**os.environ,**envfile(root)})
    print(result.stdout.decode().strip())
def main():
    parser=argparse.ArgumentParser();parser.add_argument('action',choices=['setup','status','confirm','publish','withdraw','default','seed-extra','seed-audio','seed-readable-pdf','emergency','emergency-clear','capabilities','offline','online','media-offline','media-online','stop','restart','cleanup']);parser.add_argument('--host',default='192.168.1.9');parser.add_argument('--fixture',type=pathlib.Path);parser.add_argument('--code');parser.add_argument('--content',choices=['A','B','default','none','pdf','pdf_readable','video','video_audio'],default='A');parser.add_argument('--window-seconds',type=int,help='Publish end offset from command start,5..120seconds; default8hours');args=parser.parse_args()
    if args.window_seconds is not None:
        if args.action!='publish':parser.error('--window-seconds is only valid for publish')
        if not 5<=args.window_seconds<=120:parser.error('--window-seconds must be between5 and120')
    if args.action=='setup':return setup(args.host)
    if not args.fixture:parser.error('--fixture required')
    root,m=load(args.fixture)
    if args.action in ['media-offline','media-online']:
        marker=root/'gateway-media-unavailable'
        if args.action=='media-offline':
            marker.write_text('Owned fixture media-only fault\n');marker.chmod(0o600)
        else:marker.unlink(missing_ok=True)
        print(json.dumps({'action':args.action,'media_unavailable':marker.exists(),'object_prefix':m['object_prefix']}));return
    if args.action=='seed-extra':return seed_extra(root,m)
    if args.action=='seed-audio':return seed_audio(root,m)
    if args.action=='seed-readable-pdf':return seed_readable_pdf(root,m)
    if args.action=='capabilities':
        if not m.get('device_id'):raise RuntimeError('Confirm the actual player pairing code first')
        device=str(uuid.UUID(m['device_id']))
        query="""BEGIN READ ONLY; SET LOCAL statement_timeout='5s';
SELECT json_build_object('device_id',id,'features',device_info->'player_capabilities'->'features',
 'trusted',device_info->'player_capabilities_trusted','source',device_info->>'player_capabilities_source',
 'observed_at',device_info->>'player_capabilities_observed_at',
 'runtime_session_sha256',device_info->>'player_capabilities_runtime_session_hash',
 'last_heartbeat_at_db_utc',last_heartbeat_at::text)
FROM screens WHERE id='%s'::uuid; COMMIT;""" % device
        result=run(['docker','exec','-i',m['owned_pg_container'],'psql','-U',m.get('owned_pg_user','fixture'),'-d',m['database'],'-qAt','-v','ON_ERROR_STOP=1'],input=query.encode())
        text=result.stdout.decode().strip()
        if not text:raise RuntimeError('Owned paired screen is not present')
        print(json.dumps(json.loads(text),indent=2));return
    if args.action=='emergency':print(json.dumps(trigger_owned_emergency(root,m),indent=2));return
    if args.action=='emergency-clear':print(json.dumps({'cleared':clear_owned_emergencies(root,m)},indent=2));return
    if args.action=='cleanup':clear_owned_emergencies(root,m)
    if args.action in ['offline','online','stop','restart','cleanup']:
        pid=m.get('pid') or m.get('launcher_pid');owned=False
        if pid:
            try:owned=('NATIVE_QA_DIR='+str(root)).encode() in pathlib.Path(f'/proc/{pid}/environ').read_bytes().split(b'\0')
            except FileNotFoundError:pass
        if owned:
            os.kill(pid,signal.SIGCONT)
            if args.action=='offline':os.kill(pid,signal.SIGSTOP)
            elif args.action in ['stop','restart','cleanup']:
                os.kill(pid,signal.SIGTERM)
                for _ in range(40):
                    time.sleep(.1)
                    if not pathlib.Path(f'/proc/{pid}').exists():break
                if pathlib.Path(f'/proc/{pid}').exists():
                    try:
                        if ('NATIVE_QA_DIR='+str(root)).encode() in pathlib.Path(f'/proc/{pid}/environ').read_bytes().split(b'\0'):os.kill(pid,signal.SIGKILL)
                    except FileNotFoundError:pass
        if args.action=='restart':return start_existing(root,m)
        if args.action!='cleanup':print(json.dumps({'action':args.action,'owned_process_found':owned}));return
        run([NODE,'--import','tsx','test/fixtures/native-windows-qa.fixture.ts','cleanup-objects'],cwd=SERVER,env={**os.environ,**envfile(root)})
        run(['docker','exec',m['owned_pg_container'],'dropdb','-U',m.get('owned_pg_user','fixture'),'--force',m['database']])
        run(['docker','run','--pull=never','--rm','--memory','64m','--cpus','0.1','--pids-limit','64','--network','none','-v',str(root)+':/fixture:rw','node:20-bookworm','node','-e',"require('fs').rmSync('/fixture/authority',{recursive:true,force:true})"])
        shutil.rmtree(root);print(json.dumps({'cleaned':str(root),'database':m['database'],'windows_cleanup_required':True}));return
    if args.action=='status':
        output={'fixture':str(root),'database':m['database'],'api_base':m['api_base'],'media_base':m['media_base'],'device_id':m.get('device_id'),'last_publish':m.get('last_publish')}
        if m.get('device_id'):output['snapshot']=request(root,m,'GET','/api/v1/device/'+m['device_id']+'/snapshot?include_urls=true')
        withdrawal=m.get('last_withdrawal') or {}
        # A completed withdrawal remains correlated to its actual parent even
        # after a newer publication becomes current. Never query A under B.
        parent=withdrawal.get('publish_id') or withdrawal.get('id') or m.get('last_withdrawal_publish_id')
        if withdrawal.get('operation_id') and parent:
            output['operation_parent_publish_id']=parent
            output['operation']=request(root,m,'GET','/api/v1/publishes/'+parent+'/playback-transitions/'+withdrawal['operation_id'])
        output['withdrawal_history']=m.get('withdrawal_history') or []
        def redact(value):
            if isinstance(value,dict):return {key:('[REDACTED]' if key in ['receipt_token','pairing_credential'] else redact(item)) for key,item in value.items()}
            if isinstance(value,list):return [redact(item) for item in value]
            if isinstance(value,str) and 'X-Amz-Signature=' in value:return '[SIGNED_URL_REDACTED]'
            return value
        print(json.dumps(redact(output),indent=2));return
    if args.action=='confirm':
        if not args.code:parser.error('--code required')
        result=request(root,m,'POST','/api/v1/device-pairing/confirm',{'pairing_code':args.code,'name':'NATIVE QA '+m['fixture_id'],'location':'Owned Windows fixture'})
        m['device_id']=result['pairing']['device_id'];save(root,m);print(json.dumps(result,indent=2));return
    if args.action=='default':
        result=request(root,m,'PUT','/api/v1/settings/default-media',{'media_id':None if args.content=='none' else m['assets'][args.content]['media_id']});print(json.dumps({'default_content':args.content,'media_id':result.get('media_id')}));return
    if not m.get('device_id'):raise RuntimeError('Confirm the actual player pairing code first')
    if args.action=='publish':
        if args.content not in ['A','B','pdf','pdf_readable','video','video_audio']:parser.error('publish --content must be A/B/pdf/pdf_readable/video/video_audio')
        now=datetime.datetime.now(datetime.timezone.utc);start=(now-datetime.timedelta(seconds=10)).isoformat().replace('+00:00','Z');end=(now+(datetime.timedelta(seconds=args.window_seconds) if args.window_seconds is not None else datetime.timedelta(hours=8))).isoformat().replace('+00:00','Z')
        schedule=request(root,m,'POST','/api/v1/schedules',{'name':'NATIVE QA '+args.content+' '+str(uuid.uuid4())[:8],'start_at':start,'end_at':end,'owner_scope':'ORGANIZATION'})
        start,end=schedule['start_at'],schedule['end_at']
        request(root,m,'POST','/api/v1/schedules/'+schedule['id']+'/items',{'presentation_id':m['assets'][args.content]['presentation_id'],'start_at':start,'end_at':end,'screen_ids':[m['device_id']]})
        result=request(root,m,'POST','/api/v1/schedules/'+schedule['id']+'/publish',{'screen_ids':[m['device_id']]});m['last_publish']=result;m['last_content']=args.content
        window={'requested_seconds':args.window_seconds,'requested_at':now.isoformat().replace('+00:00','Z'),'schedule_id':schedule['id'],'start_at':start,'end_at':end,'publish_completed_at':datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')}
        m['last_publish_window']=window;save(root,m);print(json.dumps({**result,'fixture_window':window},indent=2));return
    if args.action=='withdraw':
        publication=(m.get('last_publish') or {}).get('publish_id')
        if not publication:raise RuntimeError('Publish fixture content first')
        result=request(root,m,'POST','/api/v1/publishes/'+publication+'/take-down',{'reason':'Native Windows QA observed withdrawal'})
        # Preserve previous operation evidence before replacing the latest slot.
        history=m.setdefault('withdrawal_history',[])
        prior=m.get('last_withdrawal') or {}
        prior_parent=prior.get('publish_id') or prior.get('id') or m.get('last_withdrawal_publish_id')
        if prior.get('operation_id') and prior_parent and not any(row.get('operation_id')==prior['operation_id'] for row in history):history.append({'publish_id':prior_parent,'operation_id':prior['operation_id'],'result':prior})
        if not any(row.get('operation_id')==result.get('operation_id') for row in history):history.append({'publish_id':publication,'operation_id':result.get('operation_id'),'result':result})
        m['last_withdrawal']=result;m['last_withdrawal_publish_id']=publication;save(root,m);print(json.dumps(result,indent=2))
if __name__=='__main__':main()

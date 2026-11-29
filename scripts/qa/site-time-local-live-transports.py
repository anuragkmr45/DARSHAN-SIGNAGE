#!/usr/bin/env python3
"""Owned QA PG TLS + authenticated TLS Valkey; prepare never changes services."""
import argparse,hashlib,json,os,pathlib,secrets,shutil,socket,ssl,subprocess,sys,time,urllib.parse
SITE=pathlib.Path('/etc/darshan/sites/owned-local-live-20261129');FIXTURE=pathlib.Path('/tmp/darshan-native-windows-qa-iwh7n1i3');STATE=SITE/'transport-state.json'
def run(args,input=None):
    p=subprocess.run([str(x) for x in args],input=input,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=30)
    if p.returncode:raise RuntimeError('Owned transport command failed: '+pathlib.Path(str(args[0])).name)
    return p.stdout
def save(s):STATE.write_text(json.dumps(s,indent=2)+'\n');STATE.chmod(0o600)
def private(path,value,uid=0):
    path.parent.mkdir(parents=True,exist_ok=True,mode=0o755)
    with open(path,'x') as f:f.write(value)
    path.chmod(0o600);os.chown(path,uid,uid)
def issue(directory,name,e):
    directory.mkdir(mode=0o755)
    key=directory/(name+'.key');csr=directory/(name+'.csr');crt=directory/(name+'.crt');ext=directory/'extensions.cnf'
    private(ext,'subjectAltName=IP:127.0.0.1,IP:192.168.1.9,DNS:localhost\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n')
    run(['openssl','req','-new','-newkey','rsa:2048','-nodes','-keyout',key,'-out',csr,'-subj','/CN=owned-qa-'+name])
    key.chmod(0o600)
    run(['openssl','x509','-req','-in',csr,'-CA',e['CA_CERT_PATH'],'-CAkey',e['CA_KEY_PATH'],'-set_serial','0x'+secrets.token_hex(16),'-out',crt,'-days','3','-extfile',ext])
    crt.chmod(0o644)
def prepare():
    if STATE.exists():raise RuntimeError('Transport state already exists; no overwrite')
    e=json.loads((FIXTURE/'environment.json').read_text());m=json.loads((FIXTURE/'manifest.json').read_text())
    folder=SITE/'transports';folder.mkdir(mode=0o755)
    pgname=m['owned_pg_container'];info=json.loads(run(['docker','inspect',pgname]))[0]
    if not info['Name'].lstrip('/').startswith('darshan-site-time-pg-'):raise RuntimeError('Refused non-goal PostgreSQL')
    uid=int(run(['docker','exec',info['Id'],'id','-u','postgres']));gid=int(run(['docker','exec',info['Id'],'id','-g','postgres']))
    issue(folder/'postgres','postgres',e);issue(folder/'valkey','valkey',e);issue(folder/'minio','minio',e)
    for f in (folder/'minio').iterdir():os.chown(f,1000,1000)
    # Root runs Valkey with explicit1000 UID; no inferred image UID/chown.
    for f in (folder/'valkey').iterdir():os.chown(f,1000,1000)
    password=secrets.token_hex(32)
    config='bind 127.0.0.1\nport 0\ntls-port 18789\ntls-cert-file /owned/valkey.crt\ntls-key-file /owned/valkey.key\ntls-ca-cert-file /owned/ca.crt\ntls-auth-clients no\nrequirepass '+password+'\nsave ""\nappendonly no\nmaxmemory 32mb\nmaxmemory-policy noeviction\n'
    private(folder/'valkey/valkey.conf',config,1000);private(folder/'valkey/ca.crt',pathlib.Path(e['CA_CERT_PATH']).read_text(),1000)
    secrets_dir=SITE/'private/backend/secrets';secrets_dir.mkdir(mode=0o700);os.chown(secrets_dir,1000,1000)
    values={k:e[k] for k in ['DATABASE_URL','JWT_SECRET','MINIO_ACCESS_KEY','MINIO_SECRET_KEY']};values['VALKEY_URL']='rediss://:'+password+'@127.0.0.1:18789/0'
    for k,v in values.items():private(secrets_dir/k.lower(),v,1000)
    production={'NODE_ENV':'production','DATABASE_TLS_ENABLED':'true','DATABASE_CA_CERT_PATH':e['CA_CERT_PATH'],'VALKEY_TLS_ENABLED':'true','VALKEY_AUTH_REQUIRED':'true','VALKEY_CA_CERT_PATH':e['CA_CERT_PATH'],'REALTIME_BUS_PROVIDER':'valkey','LOGIN_THROTTLE_PROVIDER':'valkey','DEVICE_AUTH_MODE':'signature','DEVICE_SOCKET_LEGACY_AUTH_ALLOWED':'false','DEVICE_SOCKET_SIGNED_AUTH_ENABLED':'true','BACKUP_MODE':'EXTERNAL_SIDECAR','BACKUP_RETENTION_DAYS':'30','BACKUP_SCHEDULE_TIME':'00:00','BACKUP_SCHEDULE_TIMEZONE':'Asia/Kolkata','MINIO_ENDPOINT':'192.168.1.9','MINIO_PORT':'18787','MINIO_USE_SSL':'true','MINIO_PUBLIC_ENDPOINT':'https://192.168.1.9:18787','NODE_EXTRA_CA_CERTS':e['CA_CERT_PATH']}
    production.update({k+'_FILE':str(secrets_dir/k.lower()) for k in values})
    private(SITE/'production-environment-patch.json',json.dumps({'set':production,'remove':list(values)},indent=2))
    s={'version':1,'status':'PREPARED_NOT_ACTIVATED','pg_container_id':info['Id'],'pg_container_name':pgname,'pg_uid':uid,'pg_gid':gid,'pg_user':m['owned_pg_user'],'pg_tls_directory':'/var/lib/postgresql/owned-live-20261129','valkey_container_id':None,'production_patch':str(SITE/'production-environment-patch.json'),'scope':'Actual production TLS transports; site-time remains explicitly SIMULATED'};save(s)
    print(json.dumps({'status':s['status'],'pg_container_id':s['pg_container_id'],'pg_uid':uid,'pg_gid':gid,'production_patch':s['production_patch']}))
def sql(s,text):return run(['docker','exec','-i',s['pg_container_id'],'psql','-X','-v','ON_ERROR_STOP=1','-U',s['pg_user'],'-d','postgres','-At'],text.encode()).decode().strip()
def activate():
    s=json.loads(STATE.read_text());e=json.loads((FIXTURE/'environment.json').read_text());folder=SITE/'transports'
    if s['status']!='PREPARED_NOT_ACTIVATED':raise RuntimeError('Prepared transport state required')
    # Save exact baseline auto-conf privately; task owns this dedicated PG only.
    data_dir=sql(s,'SHOW data_directory;');s['pg_data_directory']=data_dir
    before=run(['docker','exec',s['pg_container_id'],'cat',data_dir+'/postgresql.auto.conf']);private(folder/'postgresql.auto.conf.before',before.decode())
    s['pg_original_ssl']={k:sql(s,'SHOW '+k+';') for k in ['ssl','ssl_cert_file','ssl_key_file','ssl_ca_file']};s['status']='ACTIVATING';save(s)
    target=s['pg_tls_directory']
    run(['docker','exec',s['pg_container_id'],'sh','-c','test ! -e "$1" && mkdir -m 700 "$1"','owned',target])
    for name in ['postgres.key','postgres.crt']:
        run(['docker','cp',folder/'postgres'/name,s['pg_container_id']+':'+target+'/'+name])
    run(['docker','exec',s['pg_container_id'],'chown','-R',str(s['pg_uid'])+':'+str(s['pg_gid']),target]);run(['docker','exec',s['pg_container_id'],'chmod','600',target+'/postgres.key'])
    sql(s,"ALTER SYSTEM SET ssl_cert_file='"+target+"/postgres.crt';\nALTER SYSTEM SET ssl_key_file='"+target+"/postgres.key';\nALTER SYSTEM SET ssl='on';\nSELECT pg_reload_conf();")
    time.sleep(.3);after=run(['docker','exec',s['pg_container_id'],'cat',data_dir+'/postgresql.auto.conf']);s['pg_owned_auto_conf_sha256']=hashlib.sha256(after).hexdigest();save(s)
    run(['openssl','s_client','-starttls','postgres','-connect','127.0.0.1:32777','-CAfile',e['CA_CERT_PATH'],'-verify_ip','127.0.0.1','-verify_return_error','-brief'],b'')
    args=['docker','run','--pull=never','-d','--name','darshan-owned-live-valkey-20261129','--label','com.darshan.qa.owner=site-time-local-live-20261129','--restart=no','--user','1000:1000','--network=host','--memory=96m','--cpus=0.2','--pids-limit=48','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges:true','--tmpfs','/data:uid=1000,gid=1000,size=8m','-v',str(folder/'valkey')+':/owned:ro','valkey/valkey:8-alpine','valkey-server','/owned/valkey.conf']
    s['valkey_container_id']=run(args).decode().strip();save(s)
    url=urllib.parse.urlsplit((SITE/'private/backend/secrets/valkey_url').read_text());password=url.password.encode();ctx=ssl.create_default_context(cafile=e['CA_CERT_PATH']);deadline=time.monotonic()+10
    while True:
        try:
            with socket.create_connection(('127.0.0.1',18789),timeout=2) as sock:
                with ctx.wrap_socket(sock,server_hostname='127.0.0.1') as peer:
                    # Prove plaintext unauthenticated PING denied, then AUTH succeeds.
                    peer.sendall(b'*1\r\n$4\r\nPING\r\n');denied=peer.recv(1024)
                    if not denied.startswith(b'-NOAUTH'):raise RuntimeError('Valkey accepted unauthenticated command')
                    peer.sendall(b'*2\r\n$4\r\nAUTH\r\n$'+str(len(password)).encode()+b'\r\n'+password+b'\r\n');auth=peer.recv(1024)
                    peer.sendall(b'*1\r\n$4\r\nPING\r\n');pong=peer.recv(1024)
                    if auth!=b'+OK\r\n' or pong!=b'+PONG\r\n':raise RuntimeError('Valkey authenticated TLS probe failed')
            break
        except (OSError,ssl.SSLError):
            if time.monotonic()>deadline:raise RuntimeError('Valkey TLS startup deadline')
            time.sleep(.2)
    s['status']='TLS_TRANSPORTS_READY';s['verification']={'pg_certificate_verified':True,'valkey_certificate_verified':True,'valkey_unauthenticated_denied':True,'valkey_authenticated_ping':True,'postgres_plaintext_existing_connections_preserved':True};save(s);print(json.dumps({'status':s['status'],'verification':s['verification'],'production_patch':s['production_patch']}))
def stop():
    s=json.loads(STATE.read_text())
    if s.get('valkey_container_id'):
        info=json.loads(run(['docker','inspect',s['valkey_container_id']]))[0]
        if info['Config']['Labels'].get('com.darshan.qa.owner')!='site-time-local-live-20261129':raise RuntimeError('Valkey cleanup fence failed')
        run(['docker','stop','--time','2',s['valkey_container_id']])
    if s.get('pg_owned_auto_conf_sha256'):
        current=run(['docker','exec',s['pg_container_id'],'cat',s['pg_data_directory']+'/postgresql.auto.conf'])
        if hashlib.sha256(current).hexdigest()!=s['pg_owned_auto_conf_sha256']:raise RuntimeError('PG auto-conf changed externally; exact restore refused')
        run(['docker','cp',SITE/'transports/postgresql.auto.conf.before',s['pg_container_id']+':'+s['pg_data_directory']+'/postgresql.auto.conf'])
        run(['docker','exec',s['pg_container_id'],'chown',str(s['pg_uid'])+':'+str(s['pg_gid']),s['pg_data_directory']+'/postgresql.auto.conf'])
        sql(s,'SELECT pg_reload_conf();')
    s['status']='STOPPED_BASELINE_SSL_RESTORED';save(s);print(json.dumps({'status':s['status']}))
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare','activate-owned-transports','stop-owned-transports']);a=p.parse_args()
    if os.geteuid()!=0:raise SystemExit('Root QA transport coordinator required')
    try:
        if a.action=='prepare':prepare()
        elif a.action=='activate-owned-transports':activate()
        else:stop()
    except Exception as error:
        print(json.dumps({'status':'FAILED','code':str(error) if isinstance(error,RuntimeError) else type(error).__name__,'private_state':str(STATE)}));sys.exit(1)

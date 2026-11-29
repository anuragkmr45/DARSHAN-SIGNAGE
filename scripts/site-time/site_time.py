#!/usr/bin/env python3
"""Offline-only site-time measurement/provisioning. No package installation or public peers."""
import argparse, datetime as dt, hashlib, ipaddress, json, math, os, pathlib, re, shutil, socket, stat, struct, subprocess, sys, tempfile, time
NTP_EPOCH=2208988800
class TimeFault(Exception): pass

def config_check(c):
    if isinstance(c.get('schema_version'),bool) or c.get('schema_version')!=1: raise TimeFault('CONFIG_VERSION')
    for k in ('revision','site_id','expected_source','health_file'):
        if not isinstance(c.get(k),str) or not c[k].strip() or 'REPLACE_' in c[k]: raise TimeFault('CONFIG_MISSING_'+k)
    if not pathlib.Path(c['health_file']).is_absolute(): raise TimeFault('HEALTH_PATH_NOT_ABSOLUTE')
    if not re.fullmatch(r'[A-Za-z0-9_.:-]+',c['expected_source']): raise TimeFault('INVALID_SOURCE')
    for k in ('max_offset_ms','max_error_bound_ms','max_sample_age_ms'):
        v=c.get(k)
        if isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) or v<=0: raise TimeFault('CONFIG_BOUND_'+k)
    peers=c.get('dependencies',[])
    if not isinstance(peers,list) or len(peers)>32:raise TimeFault('DEPENDENCIES_INVALID')
    ids=set()
    for peer in peers:
        if not isinstance(peer,dict) or any(not isinstance(peer.get(k),str) or not peer[k] for k in ('id','role','health_url','certificate_file')) or peer['id'] in ids:raise TimeFault('DEPENDENCIES_INVALID')
        ids.add(peer['id'])
        if not pathlib.Path(peer['certificate_file']).is_absolute():raise TimeFault('PEER_CERTIFICATE_PATH_INVALID')
    required=c.get('required_dependency_roles',[])
    if not isinstance(required,list) or not set(required)<={p['role'] for p in peers}:raise TimeFault('REQUIRED_DEPENDENCY_ROLES_MISSING')
    return c

def protected(p):
    p=pathlib.Path(p)
    for node in (p,*p.parents):
        s=node.lstat()
        if stat.S_ISLNK(s.st_mode) or s.st_uid!=0 or s.st_mode & 0o022: raise TimeFault('UNPROTECTED_PATH')
    return p

def load_config(p,trust=True):
    p=protected(p) if trust else pathlib.Path(p)
    return config_check(json.loads(p.read_text()))

def atomic_json(p,value):
    p=pathlib.Path(p);p.parent.mkdir(parents=True,exist_ok=True,mode=0o755)
    fd,tmp=tempfile.mkstemp(prefix='.'+p.name+'.',dir=p.parent)
    try:
        with os.fdopen(fd,'w') as f: json.dump(value,f,indent=2,allow_nan=False);f.write('\n');f.flush();os.fsync(f.fileno())
        os.chmod(tmp,0o644);os.replace(tmp,p)
        d=os.open(p.parent,os.O_RDONLY);os.fsync(d);os.close(d)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)

def ntp_stamp(value):
    n=value+NTP_EPOCH;sec=math.floor(n);frac=int((n-sec)*2**32)
    return struct.pack('!II',sec & 0xffffffff,frac)

def ntp_seconds(b):
    sec,frac=struct.unpack('!II',b);return sec-NTP_EPOCH+frac/2**32

def private_addresses(host,allow_loopback=False):
    result=[]
    for family,kind,protocol,_,addr in socket.getaddrinfo(host,123,type=socket.SOCK_DGRAM):
        ip=ipaddress.ip_address(addr[0])
        # Loopback is restricted to explicit local protocol tests, never production config.
        if ip.is_loopback and allow_loopback: pass
        elif ip.is_loopback or ip.is_unspecified or ip.is_multicast or not ip.is_private: raise TimeFault('SOURCE_NOT_APPROVED_LAN')
        if (family,addr[0]) not in result: result.append((family,addr[0]))
    if not result: raise TimeFault('SOURCE_DNS_EMPTY')
    return result

def ntp_probe(host,port=123,timeout=2,wall=time.time,mono=time.monotonic,allow_loopback=False):
    family,address=private_addresses(host,allow_loopback)[0]
    packet=bytearray(48);packet[0]=0x23;t1=wall();m1=mono();packet[40:48]=ntp_stamp(t1)
    with socket.socket(family,socket.SOCK_DGRAM) as s:
        s.settimeout(timeout);s.connect((address,port));s.send(packet);data=s.recv(512)
    m4=mono();t4=wall();elapsed=m4-m1
    if elapsed<0 or abs((t4-t1)-elapsed)>0.250: raise TimeFault('CLOCK_CHANGED_DURING_SAMPLE')
    if len(data)<48 or data[0]&7!=4 or (data[0]>>3)&7 not in (3,4): raise TimeFault('NTP_INVALID_PACKET')
    if data[0]>>6==3 or not 1<=data[1]<=15: raise TimeFault('NTP_UNSYNCHRONIZED')
    if data[24:32]!=packet[40:48] or data[32:40]==bytes(8) or data[40:48]==bytes(8): raise TimeFault('NTP_ORIGIN_OR_TIMESTAMP')
    t2=ntp_seconds(data[32:40]);t3=ntp_seconds(data[40:48])
    if t3<t2: raise TimeFault('NTP_SERVER_TIME_REVERSED')
    delay=elapsed-(t3-t2)
    if delay<-.002: raise TimeFault('NTP_IMPOSSIBLE_DELAY')
    return {'offset_ms':((t2-t1)+(t3-t4))*500,'error_bound_ms':max(0,delay)*500+1,'round_trip_ms':elapsed*1000,'reference_dispersion_ms':struct.unpack('!I',data[8:12])[0]/65536*1000,'source_ip':address,'stratum':data[1]}

def evaluate(c,h,boot,uptime,wall_now=None):
    config_check(c)
    if isinstance(uptime,bool) or not isinstance(uptime,(int,float)) or not math.isfinite(uptime) or uptime<0:raise TimeFault('CURRENT_UPTIME_INVALID')
    if not isinstance(boot,str) or not boot:raise TimeFault('CURRENT_BOOT_INVALID')
    if not isinstance(h,dict):raise TimeFault('HEALTH_OBJECT_REQUIRED')
    if isinstance(h.get('schema_version'),bool) or h.get('schema_version')!=1 or h.get('config_revision')!=c['revision']: raise TimeFault('HEALTH_VERSION_OR_REVISION')
    if h.get('host_boot_id')!=boot: raise TimeFault('HEALTH_BOOT_MISMATCH')
    stamp=h.get('sampled_uptime_ms')
    if isinstance(stamp,bool) or not isinstance(stamp,(int,float)) or not math.isfinite(stamp): raise TimeFault('HEALTH_UPTIME_INVALID')
    age=uptime-stamp
    if age<0 or age>c['max_sample_age_ms']: raise TimeFault('HEALTH_STALE_OR_FUTURE')
    try:
        sample_wall=dt.datetime.fromisoformat(h['sampled_at_utc'].replace('Z','+00:00'))
        if sample_wall.tzinfo is None:raise ValueError('timezone required')
    except (KeyError,ValueError,TypeError,AttributeError):raise TimeFault('HEALTH_WALL_TIMESTAMP_INVALID')
    if abs(((time.time() if wall_now is None else wall_now)-sample_wall.timestamp())*1000-age)>min(500,c['max_offset_ms']):raise TimeFault('CLOCK_CHANGE_REQUIRES_FRESH_SAMPLE')
    if h.get('expected_source')!=c['expected_source'] or h.get('actual_source')!=c['expected_source']: raise TimeFault('HEALTH_WRONG_SOURCE')
    if h.get('status')!='healthy': raise TimeFault(h.get('reason') or 'TIME_UNAVAILABLE')
    for field,bound in [('offset_ms','max_offset_ms'),('error_bound_ms','max_error_bound_ms')]:
        v=h.get(field)
        if isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) or (field=='error_bound_ms' and v<0) or abs(v)>c[bound]: raise TimeFault('HEALTH_'+field.upper())
    if abs(h['offset_ms'])+h['error_bound_ms']>c['max_offset_ms']:raise TimeFault('HEALTH_OFFSET_UNCERTAIN')
    if h.get('utc_accuracy') not in ('site-relative','verified','unknown'): raise TimeFault('UTC_ACCURACY_INVALID')
    return {**h,'sample_age_ms':age}

def execute(args):
    p=subprocess.run(args,capture_output=True,text=True,timeout=15)
    if p.returncode: raise TimeFault('DEPENDENCY_FAILED_'+pathlib.Path(args[0]).name)
    return p.stdout

def boot_id(): return pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip()
def uptime_ms(): return float(pathlib.Path('/proc/uptime').read_text().split()[0])*1000

def collect(c,probe=ntp_probe,command=execute,boot=boot_id,uptime=uptime_ms):
    h={'schema_version':1,'config_revision':c['revision'],'expected_source':c['expected_source'],'actual_source':None,'offset_ms':None,'error_bound_ms':None,'sampled_at_utc':dt.datetime.now(dt.timezone.utc).isoformat(),'host_boot_id':boot(),'sampled_uptime_ms':uptime(),'status':'unavailable','reason':'SOURCE_UNAVAILABLE','utc_accuracy':'unknown'}
    try:
        tracking=command(['chronyc','-n','tracking'])
        if c.get('role')=='reference':
            if not re.search(r'Reference ID\s*:\s*7F7F0101',tracking,re.I) or not re.search(r'Leap status\s*:\s*Normal',tracking,re.I): raise TimeFault('REFERENCE_NOT_ACTIVE')
        else:
            rows=command(['chronyc','-n','sources'])
            selected=re.search(r'^\^\*\s+(\S+)',rows,re.M)
            if not selected: raise TimeFault('OS_NOT_SYNCHRONIZED')
            allowed={x[1] for x in private_addresses(c['expected_source'])}
            if selected.group(1) not in allowed: raise TimeFault('OS_SOURCE_MISMATCH')
        measured=probe(c['expected_source']);h.update(measured);h['actual_source']=c['expected_source'];h['status']='healthy';h['reason']='SITE_AGREEMENT_MEASURED';h['utc_accuracy']='site-relative'
        h['sampled_uptime_ms']=uptime();h['sampled_at_utc']=dt.datetime.now(dt.timezone.utc).isoformat()
        evaluate(c,h,boot(),uptime())
    except (TimeFault,OSError,subprocess.SubprocessError) as e:
        h['status']='waiting' if isinstance(e,TimeFault) else 'unavailable';h['reason']=str(e) if isinstance(e,TimeFault) else type(e).__name__;h['utc_accuracy']='unknown'
    return h

def provision_linux(c,role,allow_cidr,apply=False):
    config_check(c);c={**c,'role':role};source=c['expected_source'];private_addresses(source)
    if role not in ('client','reference'):raise TimeFault('PROVISION_ROLE_INVALID')
    if role=='reference':
        if not allow_cidr:raise TimeFault('REFERENCE_ALLOW_CIDR_REQUIRED')
        network=ipaddress.ip_network(allow_cidr,strict=False)
        if not network.is_private:raise TimeFault('PUBLIC_REFERENCE_NETWORK_REFUSED')
        chrony='local stratum 10 orphan\nallow '+str(network)+'\n'
    else:chrony='server '+source+' iburst minpoll 4 maxpoll 6\n'
    chrony+='driftfile /var/lib/chrony/chrony.drift\nrtcsync\nmakestep 1.0 3\n'
    settings=c.get('health_server')
    if 'health_server' in c:
        if not isinstance(settings,dict) or any(not isinstance(settings.get(k),str) or not settings[k].strip() for k in ('id','role','bind','private_key_file','certificate_file')):raise TimeFault('HEALTH_SERVER_CONFIG_REQUIRED')
        port=settings.get('port')
        if isinstance(port,bool) or not isinstance(port,int) or not 1<=port<=65535:raise TimeFault('HEALTH_SERVER_PORT_INVALID')
        private_addresses(settings['bind'])
        for name in ('private_key_file','certificate_file'):
            p=pathlib.Path(settings[name])
            if not p.is_absolute() or not p.is_file() or p.stat().st_size>1048576:raise TimeFault('HEALTH_SERVER_KEY_OR_CERTIFICATE_REQUIRED')
            protected(p)
        if pathlib.Path(settings['private_key_file']).stat().st_mode&0o077:raise TimeFault('HEALTH_SERVER_PRIVATE_KEY_PERMISSIONS')
    requirements=['python3','chronyc','chronyd','systemctl']+(['openssl'] if settings else [])
    manifest={'schema_version':1,'role':role,'chrony_config':chrony,'config':c,'downloads':False,'requirements':requirements,'utc_accuracy':'site-relative','apply':apply}
    if not apply:return manifest
    if os.geteuid()!=0:raise TimeFault('ROOT_PROVISIONING_REQUIRED')
    for binary in requirements:
        if not shutil.which(binary):raise TimeFault('OFFLINE_DEPENDENCY_MISSING_'+binary)
    candidates=[pathlib.Path(p) for p in ('/etc/chrony/chrony.conf','/etc/chrony.conf') if pathlib.Path(p).is_file()]
    if len(candidates)!=1:raise TimeFault('CHRONY_CONFIG_AMBIGUOUS')
    target=candidates[0];cfg=pathlib.Path('/etc/darshan/site-time.json');lib=pathlib.Path('/usr/local/lib/darshan/site-time');units=pathlib.Path('/etc/systemd/system')
    unit='[Unit]\nDescription=DARSHAN measured site time health\nAfter=network-online.target chrony.service\n[Service]\nType=oneshot\nExecStart=/usr/bin/python3 /usr/local/lib/darshan/site-time/site_time.py collect --config /etc/darshan/site-time.json\nUser=root\n'
    timer='[Unit]\nDescription=DARSHAN site time measurement\n[Timer]\nOnBootSec=5s\nOnUnitInactiveSec=30s\nRandomizedDelaySec=5s\n[Install]\nWantedBy=timers.target\n'
    outputs=[(target,chrony.encode(),0o644),(cfg,(json.dumps(c,indent=2,allow_nan=False)+'\n').encode(),0o644),
             (lib/'site_time.py',pathlib.Path(__file__).read_bytes(),0o755),
             (lib/'site_time_peer.py',pathlib.Path(__file__).with_name('site_time_peer.py').read_bytes(),0o755),
             (units/'darshan-site-time.service',unit.encode(),0o644),(units/'darshan-site-time.timer',timer.encode(),0o644)]
    if settings:
        unit='[Unit]\nDescription=DARSHAN signed local time health\nAfter=network-online.target\n[Service]\nType=simple\nExecStart=/usr/bin/python3 /usr/local/lib/darshan/site-time/site_time_peer.py serve --config /etc/darshan/site-time.json\nUser=root\nRestart=on-failure\nRestartSec=5s\nMemoryMax=128M\nTasksMax=16\nNoNewPrivileges=true\n[Install]\nWantedBy=multi-user.target\n'
        outputs.append((units/'darshan-site-time-health.service',unit.encode(),0o644))
    backup_root=pathlib.Path('/var/lib/darshan/site-time/backups')
    health_paths=[pathlib.Path(c['health_file']),pathlib.Path(c.get('local_health_file',str(pathlib.Path(c['health_file']).with_name('local-health.json'))))]
    def safe_path(p,directory=False):
        if p.is_symlink():raise TimeFault('UNPROTECTED_PATH')
        if p.exists():
            protected(p)
            if directory and not p.is_dir() or not directory and not p.is_file():raise TimeFault('PROVISION_PATH_TYPE_INVALID')
        else:
            existing=next(parent for parent in p.parents if parent.exists() or parent.is_symlink());protected(existing)
            if not existing.is_dir():raise TimeFault('PROVISION_PATH_TYPE_INVALID')
    # No directory, file, unit or service changes until every input/destination passes.
    for p,_,_ in outputs:safe_path(p);safe_path(p.parent,True)
    for p in health_paths:safe_path(p);safe_path(p.parent,True)
    safe_path(backup_root,True)
    for peer in c.get('dependencies',[]):
        p=protected(peer['certificate_file'])
        if not p.is_file():raise TimeFault('PEER_CERTIFICATE_PATH_INVALID')
    if settings:
        public_key=execute(['openssl','pkey','-in',settings['private_key_file'],'-pubout']).strip()
        public_cert=execute(['openssl','x509','-in',settings['certificate_file'],'-pubkey','-noout']).strip()
        if not public_key or public_key!=public_cert:raise TimeFault('HEALTH_SERVER_KEY_CERTIFICATE_MISMATCH')
    services={}
    for name in ('chrony','darshan-site-time.timer','darshan-site-time-health.service'):
        services[name]={}
        for query in ('is-active','is-enabled'):
            result=subprocess.run(['systemctl',query,name],capture_output=True,text=True,timeout=15)
            services[name][query]={'exit_code':result.returncode,'value':result.stdout.strip()[:256]}
    created=[]
    def ensure_directory(p):
        missing=[]
        while not p.exists():missing.append(p);p=p.parent
        for node in reversed(missing):node.mkdir(mode=0o755);node.chmod(0o755);created.append(str(node))
    for p,_,_ in outputs:ensure_directory(p.parent)
    for p in health_paths:ensure_directory(p.parent)
    ensure_directory(backup_root)
    backup=pathlib.Path(tempfile.mkdtemp(prefix=dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ-'),dir=backup_root))
    def atomic_file(p,data,mode):
        fd,tmp=tempfile.mkstemp(prefix='.'+p.name+'.',dir=p.parent)
        try:
            with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
            os.chmod(tmp,mode);os.replace(tmp,p)
            directory=os.open(p.parent,os.O_RDONLY)
            try:os.fsync(directory)
            finally:os.close(directory)
        finally:
            if os.path.exists(tmp):os.unlink(tmp)
    record={'schema_version':1,'state':'PREPARED','files':[],'created_directories':created,'service_state_before':services,'written_files':[],'service_actions':[]}
    for p,data,mode in outputs:
        entry={'path':str(p),'existed_before':p.exists(),'mode_after':mode,'sha256_after':hashlib.sha256(data).hexdigest(),'backup_file':None}
        if p.exists():
            previous=p.read_bytes();metadata=p.stat();copy=backup/p.name
            atomic_file(copy,previous,stat.S_IMODE(metadata.st_mode))
            entry.update(backup_file=str(copy),mode_before=stat.S_IMODE(metadata.st_mode),uid_before=metadata.st_uid,gid_before=metadata.st_gid,mtime_ns_before=metadata.st_mtime_ns,sha256_before=hashlib.sha256(previous).hexdigest())
        record['files'].append(entry)
    record_path=backup/'manifest.json';atomic_json(record_path,record)
    try:
        record['state']='APPLYING';atomic_json(record_path,record)
        for p,data,mode in outputs:
            record['pending_file']=str(p);atomic_json(record_path,record)
            atomic_file(p,data,mode);record['written_files'].append(str(p));record.pop('pending_file',None);atomic_json(record_path,record)
        actions=[['systemctl','daemon-reload'],['systemctl','restart','chrony'],['systemctl','enable','--now','darshan-site-time.timer']]
        if settings:actions.append(['systemctl','enable','--now','darshan-site-time-health.service'])
        for action in actions:
            record['pending_service_action']=action;atomic_json(record_path,record);execute(action);record['service_actions'].append(action);record.pop('pending_service_action',None);atomic_json(record_path,record)
        record['state']='COMPLETE';atomic_json(record_path,record)
    except BaseException:
        record['state']='FAILED';atomic_json(record_path,record);raise
    manifest.update(backup=str(backup),backup_manifest=str(record_path),state='COMPLETE');return manifest

def preflight(c):
    h=json.loads(protected(c['health_file']).read_text());h=evaluate(c,h,boot_id(),uptime_ms());return {'status':'PASS','time_health':h,'independently_verified_utc':h['utc_accuracy']=='verified'}

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['probe','collect','preflight','provision-linux']);p.add_argument('--config',required=True);p.add_argument('--role',choices=['client','reference'],default='client');p.add_argument('--allow-cidr');p.add_argument('--apply',action='store_true');a=p.parse_args()
    try:
        c=load_config(a.config,trust=a.action not in ('provision-linux',))
        if a.action=='probe':out=ntp_probe(c['expected_source'])
        elif a.action=='collect':
            out=collect(c);protected(pathlib.Path(c['health_file']).parent)
            if c.get('health_server') or c.get('dependencies'):
                import site_time_peer
                local=pathlib.Path(c.get('local_health_file',str(pathlib.Path(c['health_file']).with_name('local-health.json'))));protected(local.parent);atomic_json(local,out)
                out=site_time_peer.aggregate(c,out)
            atomic_json(c['health_file'],out)
        elif a.action=='preflight':out=preflight(c)
        else:out=provision_linux(c,a.role,a.allow_cidr,a.apply)
        print(json.dumps(out,indent=2,allow_nan=False));return 0 if out.get('status','healthy') in ('healthy','PASS') else 2
    except (TimeFault,OSError,ValueError,subprocess.SubprocessError) as e: print(json.dumps({'status':'FAIL','reason':str(e) if isinstance(e,TimeFault) else type(e).__name__}));return 2
if __name__=='__main__':
    sys.modules['site_time']=sys.modules[__name__]
    sys.exit(main())

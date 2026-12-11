"""Descriptor-bound Linux effects for the existing replacement journal engine.

No test-root flag, arbitrary shell plan, downloads or implicit reset. Package
files are authenticated by the public bootstrap before this module is imported.
Qualification remains separate from implementation availability.
"""
from contextlib import contextmanager, nullcontext
import hashlib
import ipaddress
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import shlex
import stat
import subprocess
import sys
import tarfile
import time
import uuid
from urllib.parse import urlsplit, urlunsplit

from deployment.contract.site import ContractError, canonical_sha256, load_json
from deployment.recovery.preflight import verify_recovery_preflight
from deployment.recovery.forward import validate_strategy, validate_observation, validate_objects, validate_complete_fingerprint, require_objects_preserved, production_probe_source, production_object_source
from deployment.image_archive import inspect_image_archive

SOURCE_ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(SOURCE_ROOT/'scripts/single-vm'))
from replacement_transaction import ReplacementTransaction
from replacement_actuation import ReplacementActuation
from update_metadata import StatePublisher
from preservation import canonical_preservation, complete_digest, require_same, volume_identity
from database_fingerprint import readonly_sql, validate_and_fingerprint

ROLES=('data','valkey','backend','cms','media','observability')
STORAGE={('data','postgres'),('data','minio'),('valkey','valkey')}
RUNTIME_PROFILE='STRICT_TLS_SINGLE_VM_PRODUCTION_ROLES'

def require(condition,reason):
    if not condition:raise ContractError(reason)

def read(path,owner=0):
    path=Path(path)
    require(all(not p.is_symlink() for p in (path,*path.parents)),'LINKED_EXECUTION_INPUT')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid==owner and s.st_nlink==1 and
                not s.st_mode&0o022 and s.st_size<=4*1024*1024,'UNSAFE_EXECUTION_INPUT:'+str(path))
        with os.fdopen(os.dup(fd),'rb') as f:return f.read(4*1024*1024+1)
    finally:os.close(fd)

def sha(data):return hashlib.sha256(data).hexdigest()

def command_environment(source=None):
    source=source or {}
    allowed=('LANG','LC_ALL','LC_CTYPE','TZ','TERM','DARSHAN_UPDATE_RESTART_POLICY','DARSHAN_SITE_DESCRIPTOR_SHA256',
        'DARSHAN_DEPLOYMENT_ENVIRONMENT','DARSHAN_RECOVERY_PREFLIGHT_REQUEST','DARSHAN_BACKUP_MANIFEST',
        'DARSHAN_RECOVERY_ATTESTATION_PUBLIC_KEY','DARSHAN_MEDIA_NODE_INSTANCE_ID','MEDIA_HEARTBEAT_DIRECTORY','MEDIA_HOST_LEASE_DIRECTORY')
    return {'PATH':'/usr/sbin:/usr/bin:/sbin:/bin',**{name:source[name] for name in allowed if name in source}}

def file_sha(path,owner):
    require(all(not p.is_symlink() for p in (path,*path.parents)),'LINKED_PRESERVATION_FILE')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        info=os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid==owner and info.st_nlink==1 and not info.st_mode&0o022,
                'UNSAFE_PRESERVATION_FILE')
        value=hashlib.sha256()
        while True:
            block=os.read(fd,1024*1024)
            if not block:break
            value.update(block)
        return value.hexdigest()
    finally:os.close(fd)

class LinuxExecutionHost(ReplacementActuation):
    """Only typed effects below are callable; original role guards remain active."""
    def __init__(self,package_path,intent,descriptor,trust_receipt):
        require(os.geteuid()==0,'LINUX_EXECUTION_REQUIRES_ROOT')
        self.package=Path(package_path).resolve();self.intent=intent;self.descriptor=descriptor
        self.site=descriptor['site'];self.address=descriptor['endpoints']['cms'].split('://',1)[1].split(':',1)[0]
        self.trust=trust_receipt;self.held=False
        self.execution=load_json(read(self.package/'site/execution.json'))
        expected={'schema_version','runtime_profile','site','environment','release','descriptor_sha256','archives','installer','manager',
                  'model','admin_password_file','acceptance_password_file','backup_mode','recovery_requests','cache_snapshot_bounds','database_compatibility','legacy'}
        require(set(self.execution)==expected and self.execution['runtime_profile']==RUNTIME_PROFILE and
                type(self.execution['schema_version']) is int and self.execution['schema_version']==2 and
                all(self.execution[k]==descriptor[k] for k in ('site','environment','release')) and
                self.execution['descriptor_sha256']==canonical_sha256(descriptor),'SIGNED_EXECUTION_CONTRACT_REQUIRED')
        require(set(self.execution['archives'])==set(ROLES),'SIX_SIGNED_ROLE_ARCHIVES_REQUIRED')
        self.new=Path('/opt/darshan')/descriptor['release']
        self.old=Path('/opt/darshan')/intent['from_release'] if intent.get('from_release') else None
        tx=intent.get('transaction_id')
        require(isinstance(tx,str) and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,100}',tx),'EXPLICIT_EXECUTION_TRANSACTION_REQUIRED')
        self.state=Path('/var/lib/darshan/single-vm')/self.site/'lifecycle-transactions'/tx
        self.publisher=StatePublisher(Path('/'),tx)
        self._mkdir(self.state)
        self.manifest_entries=dict((name,digest) for digest,name in (line.split('  ',1) for line in read(self.package/'checksums/PACKAGE_SHA256SUMS.txt').decode().splitlines()))
        self.signed_names=set(self.manifest_entries)
        require('site/execution.json' in self.signed_names,'EXECUTION_CONTRACT_MUST_BE_MANIFESTED')
        require(self.execution['backup_mode'] in ('APPLICATION_OFFHOST','EXTERNAL_SIDECAR') and
                isinstance(self.execution['recovery_requests'],dict) and
                set(self.execution['recovery_requests'])<= {'update','reset','recover'},'SIGNED_RECOVERY_BINDINGS_REQUIRED')
        self._authenticated_roles=set()
        self.model=self.execution['model']
        require(self.model.get('site')==self.site and self.model.get('release')==descriptor['release'] and
                self.model.get('environment')==descriptor['environment'] and
                self.model.get('volumes')==descriptor['volumes'],'EXECUTION_MODEL_CHANGED')
        self.contract={'transaction_id':tx}
        self.original_operation=intent['action'] if intent['action'] not in ('resume','recover') else None
        self.active_journal_path=self.state/'journal.json'
        self.original_identity=None
        if intent['action'] in ('resume','recover'):
            record=load_json(read(self.active_journal_path));checksum=record.pop('sha256',None)
            require(checksum==sha(json.dumps(record,sort_keys=True,separators=(',',':')).encode()),'ORIGINAL_EXECUTION_JOURNAL_CHECKSUM_REQUIRED')
            identity=record.get('identity',{})
            require(set(identity)=={'transaction_id','site','from_release','to_release','contract_sha256'} and
                identity['transaction_id']==tx and identity['site']==self.site and identity['to_release']==descriptor['release'] and
                identity['contract_sha256']==sha(read(self.package/'site/execution.json')) and
                isinstance(identity['from_release'],str) and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,127}',identity['from_release']) and
                record.get('operation') in ('fresh','legacy-cms','update','reset'), 'ORIGINAL_EXECUTION_IDENTITY_REQUIRED')
            self.original_identity=identity;self.original_operation=record['operation']
            self.old=None if identity['from_release']=='EMPTY' else Path('/opt/darshan')/identity['from_release']
        self._required=require;self._read_protected=read;self._save_protected=self.write

    def _load_module(self,name,filename):
        require(filename in ('render-rollback-entry.py','reset-application-valkey.py'),'UNSUPPORTED_RUNTIME_HELPER')
        path=SOURCE_ROOT/'scripts/single-vm'/filename
        spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module);return module

    @staticmethod
    def _mkdir(path):
        path=Path(path)
        if not path.exists():LinuxExecutionHost._mkdir(path.parent);path.mkdir(mode=0o700)
        require(all(not p.is_symlink() and p.stat().st_uid==0 and not p.stat().st_mode&0o022
                    for p in (path,*path.parents)),'PROTECTED_EXECUTION_DIRECTORY_REQUIRED')

    def write(self,path,data,mode=0o600):
        path=Path(path);self._mkdir(path.parent)
        self.publisher._replace(path,data,mode)

    def payload(self,name):
        require(isinstance(name,str) and name in self.signed_names and '..' not in Path(name).parts,
                'UNMANIFESTED_EXECUTION_PAYLOAD')
        path=self.package/name
        require(file_sha(path,0)==self.manifest_entries[name],'SIGNED_EXECUTION_PAYLOAD_CHANGED')
        return path

    def command(self,args,*,stdin=None,env=None,timeout_seconds=None):
        # Command names and arguments are selected by these typed adapters.
        # Protected logs retain output; public results contain hashes, not secrets.
        number=uuid.uuid4().hex;directory=self.state/'commands'/number;self._mkdir(directory)
        argv=list(map(str,args));self.write(directory/'intent.json',json.dumps({'argv':argv,'stdin_sha256':sha(stdin) if stdin else None}).encode())
        child=subprocess.Popen(argv,stdin=subprocess.PIPE if stdin is not None else None,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                               env=command_environment(env),start_new_session=True)
        try:
            process={'pid':child.pid,'start_ticks':Path('/proc/'+str(child.pid)+'/stat').read_text().rsplit(')',1)[1].split()[19]}
        except (OSError,IndexError):
            terminal=child.poll()
            process={'pid':child.pid,'start_ticks':None,'already_exited':terminal is not None,'exit_code':terminal}
            self.write(directory/'process.json',json.dumps(process).encode())
            require(terminal is not None,'CHILD_PROCESS_IDENTITY_UNCERTAIN_NO_REPLAY')
        else:self.write(directory/'process.json',json.dumps(process).encode())
        timed_out=False
        try:output,error=child.communicate(stdin,timeout=timeout_seconds)
        except subprocess.TimeoutExpired:
            timed_out=True
            if child.poll() is None:os.killpg(child.pid,signal.SIGKILL)
            try:output,error=child.communicate(timeout=5)
            except subprocess.TimeoutExpired:raise ContractError('COMMAND_TEARDOWN_UNCERTAIN_NO_REPLAY') from None
        self.write(directory/'stdout',output);self.write(directory/'stderr',error)
        terminal=json.dumps({'exit':child.returncode,'stdout_sha256':sha(output),'stderr_sha256':sha(error),
            **({'timed_out':True} if timed_out else {})}).encode()
        self.write(directory/'result.json',terminal)
        self.last_command_receipt={'path':str(directory/'result.json'),'sha256':sha(terminal)}
        require(not timed_out,'CANONICAL_COMMAND_TIMED_OUT:'+number)
        require(child.returncode==0,'CANONICAL_COMMAND_FAILED:'+Path(argv[0]).name+':'+number)
        return output.decode()

    @contextmanager
    def global_lock(self):
        import fcntl
        require(not self.held,'RECURSIVE_LIFECYCLE_LOCK')
        fd=os.open('/var/lock/darshan-single-vm-'+self.site+'.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
        try:
            s=os.fstat(fd);require(s.st_uid==0 and stat.S_ISREG(s.st_mode) and s.st_nlink==1 and not s.st_mode&0o022,'UNSAFE_LIFECYCLE_LOCK')
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);self.held=True
            yield
        finally:self.held=False;os.close(fd)

    def _docker(self):
        ids=self.command(['docker','ps','-aq']).split()
        rows=json.loads(self.command(['docker','inspect',*ids])) if ids else []
        result=[]
        for row in rows:
            labels=row['Config'].get('Labels') or {};project=labels.get('com.docker.compose.project')
            item={'id':row['Id'],'name':row['Name'].lstrip('/'),'image_id':row['Image'],
                'project':project,'service':labels.get('com.docker.compose.service'),
                'working_dir':labels.get('com.docker.compose.project.working_dir'),
                'config_files':labels.get('com.docker.compose.project.config_files'),
                'mounts':row['Mounts'],'restart_policy':row['HostConfig']['RestartPolicy'],
                'status':row['State']['Status'],'exit_code':row['State']['ExitCode']}
            if project=='darshan-'+self.site+'-backend' and item['service'] in ('api','worker'):
                flags=[value.split('=',1)[1] for value in row['Config'].get('Env',[]) if value.startswith('DARSHAN_LIVE_RUNTIME_ENABLED=')]
                require(len(flags)<=1 and all(flag in ('true','false') for flag in flags),'EXPLICIT_BACKEND_LIVE_MODE_REQUIRED')
                item['live_runtime_enabled']=flags==['true']
            result.append(item)
        return canonical_preservation({'containers':result})['containers']

    def _owned(self,rows):
        expected={'darshan-'+self.site+'-'+r:r for r in ROLES}
        own=[]
        for item in rows:
            if item['project'] in expected:
                role=expected[item['project']]
                require(item['name']=='darshan-'+self.site+'-'+role+'-'+str(item['service'])+'-1','CONTAINER_IDENTITY_COLLISION')
                require(item['working_dir'] in (str(self.new/role),str(self.old/role) if self.old else None),'UNOWNED_ROLE_WORKING_DIRECTORY')
                own.append({**item,'role':role})
        return own

    def _files(self,roots,*,include_outputs=False):
        result={}
        for root in roots:
            if not root.exists():continue
            for p in [root,*sorted(root.rglob('*'))] if root.is_dir() else [root]:
                authority=Path('/etc/darshan/sites')/self.site
                if not include_outputs and p.is_relative_to(authority) and ('witness-outbox' in p.parts or 'runtime' in p.parts or p.name=='active.env'):continue
                info=p.lstat();require(not p.is_symlink() and (p.is_dir() or p.is_file()),'UNSAFE_PRESERVATION_TREE')
                require(info.st_uid in (0,1000) and not info.st_mode&0o022,'WRITABLE_PRESERVATION_TREE')
                value={'uid':info.st_uid,'gid':info.st_gid,'mode':stat.S_IMODE(info.st_mode),'links':info.st_nlink if p.is_file() else None,'directory':p.is_dir()}
                if p.is_file():value['sha256']=file_sha(p,info.st_uid)
                result[str(p)]=value
        return result

    def _authority_snapshot(self):
        return self._files([Path('/etc/darshan/sites')/self.site])

    def _outbox_snapshot(self):
        return self._files([Path('/etc/darshan/sites')/self.site/'live/host/witness-outbox'],include_outputs=True)

    def _media_binding(self):
        path=Path('/etc/darshan/sites')/self.site/'live/host/active.env'
        require(path.exists(),'CURRENT_MANAGED_MEDIA_BINDING_REQUIRED')
        raw=read(path);data=dict(line.split('=',1) for line in raw.decode().splitlines() if '=' in line)
        instance=data.get('DARSHAN_MEDIA_NODE_INSTANCE_ID')
        require(isinstance(instance,str) and str(uuid.UUID(instance))==instance,'CURRENT_MANAGED_MEDIA_UUID_REQUIRED')
        pin=Path('/etc/darshan/media-watchdog')/(instance+'.env')
        require(read(pin)==raw,'CURRENT_MANAGED_MEDIA_WATCHDOG_PIN_REQUIRED')
        return {'managed_instance_id':instance,'container_id':data.get('DARSHAN_MEDIA_CONTAINER_ID'),
            'image_id':data.get('DARSHAN_MEDIA_IMAGE_ID'),'release':data.get('DARSHAN_ACTIVE_MEDIA_RELEASE'),
            'pin_sha256':sha(raw)}

    def _preserve_outbox(self,previous):
        for name,expected in previous.items():
            current=self._files([Path(name)],include_outputs=True)
            require_same({name:expected},{name:current.get(name)})

    def _environment(self,role,root=None):
        values={}
        for line in read((root or self.new)/role/'.env.production').decode().splitlines():
            if not line.strip() or line.lstrip().startswith('#'):continue
            name,sep,value=line.partition('=');require(sep and re.fullmatch('[A-Z][A-Z0-9_]*',name),'INVALID_SIGNED_ROLE_ENV')
            parts=shlex.split(value,comments=True);require(len(parts)<=1,'UNSUPPORTED_SIGNED_ROLE_ENV');values[name]=parts[0] if parts else ''
        return values

    def _application_identity(self):
        environment=self._environment('data',self.old or self.new)
        database=environment.get('POSTGRES_DB');owner=environment.get('POSTGRES_USER')
        require(all(isinstance(v,str) and re.fullmatch('[a-zA-Z_][a-zA-Z0-9_]{0,62}',v) for v in (database,owner)),
                'AUTHENTICATED_DATABASE_AND_OWNER_REQUIRED')
        if self.original_operation=='reset':
            require(database==self.descriptor['policy']['reset_scope']['database'],'RESET_DATABASE_CONFIG_SCOPE_MISMATCH')
        self.contract['application_database']=database
        return database,owner

    def _role(self,root,role,*args,_timeout_seconds=None):
        self._authenticate_role(root,role)
        environment=dict(PATH='/usr/sbin:/usr/bin:/sbin:/bin',DARSHAN_UPDATE_RESTART_POLICY='no',
            DARSHAN_SITE_DESCRIPTOR_SHA256=canonical_sha256(self.descriptor),
            DARSHAN_DEPLOYMENT_ENVIRONMENT=self.descriptor['environment'])
        if self.original_operation in ('update','reset'):
            binding=self.execution['recovery_requests'].get(self.original_operation)
            require(isinstance(binding,dict) and set(binding)=={'path','sha256'} and
                    sha(read(binding['path']))==binding['sha256'],'SIGNED_RECOVERY_REQUEST_CHANGED')
            environment['DARSHAN_RECOVERY_PREFLIGHT_REQUEST']=binding['path']
            request=load_json(read(binding['path']))
            if self.execution['backup_mode']=='APPLICATION_OFFHOST':
                environment.update(DARSHAN_BACKUP_MANIFEST=request['evidence_path'],
                    DARSHAN_RECOVERY_ATTESTATION_PUBLIC_KEY=request['recovery_key'])
        kwargs={'env':environment}
        if _timeout_seconds is not None:kwargs['timeout_seconds']=_timeout_seconds
        return self.command(['bash','-c','cd "$1"; shift; exec "$@"','deployment-role',str(Path(root)/role),*args],**kwargs)

    def _pg(self,sql,database='darshan'):
        matches=[x for x in self._owned(self._docker()) if x['role']=='data' and x['service']=='postgres']
        require(len(matches)==1 and matches[0]['status']=='running','EXACT_RUNNING_POSTGRES_REQUIRED')
        script='export PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")"; export PGSSLMODE=verify-full PGSSLROOTCERT=/run/darshan-tls/postgres-ca.crt; exec psql -XqAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$POSTGRES_USER" -d "$1"'
        return self.command(['docker','exec','-i','--user','0',matches[0]['id'],'sh','-ec',script,'scoped-psql',database],stdin=sql.encode())

    def _database(self):
        database,owner=self._application_identity()
        raw=json.loads(self._pg(readonly_sql(),database))
        fp=validate_and_fingerprint(raw,expected_database=database,expected_owner=owner)
        require(fp['status']=='PASS','DATABASE_SCHEMA_LEDGER_NOT_VERIFIED')
        return fp

    def _snapshot(self):
        containers=self._docker();own=self._owned(containers)
        allvol=self.command(['docker','volume','ls','-q']).split()
        existing=sorted(set(self.descriptor['volumes']) & set(allvol))
        volumes=json.loads(self.command(['docker','volume','inspect',*existing])) if existing else []
        roots=[]
        if self.old:roots.append(self.old)
        roots += [Path('/etc/darshan/trust/release-signing.pem'),Path('/var/lib/darshan/single-vm')/self.site/'ordinary-authority.json']
        authority=Path('/etc/darshan/sites')/self.site
        # Capture immutable authority inputs. Runtime/witness outputs are checked
        # through their canonical health/teardown guards, never frozen as identity.
        if authority.exists():roots.append(authority)
        unit=Path('/etc/systemd/system/darshan-single-vm-'+self.site+'.service')
        roots += [unit,unit.with_name(unit.name+'.d')]
        media=self._media_binding() if any(item['role']=='media' and item['service']=='media' for item in own) else None
        return {'files':self._files(roots),'file_roots':sorted(set(map(str,roots))),'outbox_files':self._outbox_snapshot(),'media_binding':media,'containers':own,
                'unrelated_containers':[x for x in containers if x['id'] not in {c['id'] for c in own}],
                'volume_objects':volume_identity(volumes) if volumes else [],
                'database':self._database() if own else None}

    def prepare_execution(self,operation):
        require(self.held,'GLOBAL_LOCK_REQUIRED')
        self.original_operation=operation
        if operation=='update':self._forward_strategy()
        host_model=self.state/'host-model.json';model_raw=json.dumps(self.model,sort_keys=True).encode()
        if host_model.exists():require(read(host_model)==model_raw,'ORIGINAL_HOST_RESOURCE_MODEL_CHANGED')
        else:self.write(host_model,model_raw)
        self.command(['bash',SOURCE_ROOT/'scripts/single-vm/check-host.sh','--model',host_model])
        before=self._snapshot();marker=Path('/var/lib/darshan/single-vm')/self.site/'release'
        if operation in ('fresh','legacy-cms'):
            require(not marker.exists() and not before['containers'] and not before['volume_objects'],'FRESH_RESOURCES_ALREADY_EXIST')
            require(not (Path('/etc/darshan/sites')/self.site).exists(),'EXISTING_AUTHORITY_CANNOT_BE_ADOPTED_AS_FRESH')
        else:
            require(read(marker).decode().strip()==self.intent['from_release'] and {x['role'] for x in before['containers']}==set(ROLES),
                    'ACTUAL_INSTALLED_COHORT_REQUIRED')
            require(len(before['volume_objects'])==6,'SIX_EXISTING_VOLUME_OBJECTS_REQUIRED')
            installed=load_json(read(Path('/opt/darshan/single-vm')/self.site/'SINGLE_VM.json'))
            require(installed.get('site')==self.site and installed.get('release')==self.intent['from_release'] and
                    installed.get('volumes')==self.descriptor['volumes'],'INSTALLED_MODEL_DRIFT')
            self._recovery('before-interruption',operation)
        legacy=self.execution['legacy']
        if operation=='legacy-cms':
            require(isinstance(legacy,dict) and set(legacy)=={'project','containers','files','backend_binding'} and
                    isinstance(legacy['containers'],list) and bool(legacy['containers']),'EXACT_LEGACY_CMS_SCOPE_REQUIRED')
            observed=[x for x in before['unrelated_containers'] if x['project']==legacy['project']]
            require_same({'containers':legacy['containers']},{'containers':observed})
            require_same(legacy['files'],self._files([Path(p) for p in legacy['files']]))
            before['files'].update(legacy['files'])
            before['file_roots']=sorted(set(before['file_roots'])|set(legacy['files']))
        else:require(legacy is None,'LEGACY_SCOPE_WITHOUT_LEGACY_OPERATION')
        self._prepare_passwords(operation)
        self.baseline=before
        baseline_path=self.state/'baseline.json'
        if baseline_path.exists():require_same(load_json(read(baseline_path)),before)
        else:self.write(baseline_path,json.dumps(before,sort_keys=True).encode())
        manager=read(self.payload(self.execution['manager']));model=json.dumps(self.model,sort_keys=True).encode();release=(self.descriptor['release']+'\n').encode()
        if operation in ('fresh','legacy-cms'):self.publisher.prepare_creation(self.site,model,manager,release)
        else:self.publisher.prepare(self.site,model,manager,release)
        return {'status':'PASS','baseline_sha256':complete_digest(before),'operation':operation,
                'environment':self.descriptor['environment'],'original_manifest_sha256':self.trust['manifest_sha256'],
                'original_package':str(self.package)}

    def _baseline(self):return load_json(read(self.state/'baseline.json'))

    def revalidate_execution(self,record):
        require(self.held,'GLOBAL_LOCK_REQUIRED');baseline=self._baseline()
        self.original_operation=record['operation']
        require(complete_digest(baseline)==record['baseline_sha256'],'BASELINE_BINDING_CHANGED')
        latest=None;pending=record.get('last_effect') or ''
        if pending.startswith('EXEC_'):
            step=pending[5:];path=self.state/'steps'/(step+'.json')
            if path.exists():
                candidate=load_json(read(path))
                require(self.verify_step_receipt(step,candidate,record),'PENDING_HOST_RECEIPT_CHANGED')
                latest=candidate
        if latest is None and record['completed_steps']:
            step=record['completed_steps'][-1]
            latest=record['effect_receipts']['EXEC_'+step]
            require(self.verify_step_receipt(step,latest,record),'LATEST_HOST_RECEIPT_CHANGED')
        if latest is None:require_same(baseline,self._snapshot())
        else:
            self._preserve()
            require(isinstance(latest.get('post_owned_containers'),list),'POST_EFFECT_OWNED_COHORT_RECEIPT_REQUIRED')
            require_same({'containers':latest['post_owned_containers']},{'containers':self._owned(self._docker())})
            require(isinstance(latest.get('post_owned_authority'),dict) and isinstance(latest.get('post_authority_outbox'),dict),
                    'POST_EFFECT_AUTHORITY_RECEIPT_REQUIRED')
            require_same(latest['post_owned_authority'],self._authority_snapshot())
            self._preserve_outbox(latest['post_authority_outbox'])
        return True

    def _recovery(self,phase,operation=None):
        operation=operation or self.original_operation
        require(operation in ('update','reset','recover'),'ORIGINAL_RECOVERY_OPERATION_REQUIRED')
        binding=self.execution['recovery_requests'].get(operation)
        require(isinstance(binding,dict) and set(binding)=={'path','sha256'} and isinstance(binding['path'],str) and Path(binding['path']).is_absolute(),
                'APPROVED_RECOVERY_REQUEST_REQUIRED')
        body=read(binding['path']);require(sha(body)==binding['sha256'],'SIGNED_RECOVERY_REQUEST_CHANGED')
        request=load_json(body);context={'site':self.site,'environment':self.descriptor['environment'],
            'operation':operation,'data_mode':{'update':'keep-data','reset':'reset','recover':'full-recovery'}[operation],
            'release':self.descriptor['release'],'descriptor_sha256':canonical_sha256(self.descriptor)}
        require(request.get('context')==context,'RECOVERY_CONTEXT_CHANGED')
        require(request.get('backup_mode')==self.execution['backup_mode'],'SIGNED_BACKUP_MODE_CHANGED')
        role_root=self.old or self.new
        environment=self._environment('data',role_root)
        require(environment.get('BACKUP_MODE')==self.execution['backup_mode'],'AUTHENTICATED_BACKUP_MODE_CHANGED')
        if request['backup_mode']=='APPLICATION_OFFHOST':
            app=request.get('application_offhost',{})
            require(app.get('backend_root')==str(role_root/'backend') and app.get('env_file')=='.env.production',
                    'CANONICAL_RECOVERY_BACKEND_ROOT_REQUIRED')
            backend=self._environment('backend',role_root)
            require(backend.get('BACKUP_MODE')==self.execution['backup_mode'],'AUTHENTICATED_BACKEND_BACKUP_MODE_CHANGED')
            expected={'destination':backend.get('BACKUP_OFFHOST_DESTINATION'),'endpoint':backend.get('BACKUP_OFFHOST_ENDPOINT'),
                'interval_hours':int(backend.get('BACKUP_INTERVAL_HOURS','0')),'retention_days':int(backend.get('BACKUP_RETENTION_DAYS','0'))}
            require(all(app.get(key)==value for key,value in expected.items()),'AUTHENTICATED_BACKUP_POLICY_CHANGED')
        request['phase']=phase
        if phase=='before-mutation':request['prior_checkpoint']=load_json(read(self.state/'recovery-checkpoint.json'))
        result=verify_recovery_preflight(request);require(result['status']=='PASS','RECOVERY_EVIDENCE_REQUIRED:'+result.get('reason','UNKNOWN'))
        if phase=='before-interruption':self.write(self.state/'recovery-checkpoint.json',json.dumps(result['checkpoint'],sort_keys=True).encode())
        return result

    def _stage(self):
        trust=Path('/etc/darshan/trust/release-signing.pem')
        if not trust.exists():
            require(not self._baseline()['containers'],'MISSING_EXISTING_RELEASE_TRUST')
            source=Path(self.trust['trust_anchor_path']);self._guard(trust,read(source),0o644)
        configured_volumes=set();configs={}
        for role in ROLES:
            archive=self.payload(self.execution['archives'][role]);directory=self.new/role
            if not directory.exists():self.command(['bash',self.payload(self.execution['installer']),'--archive',archive,'--role',role,'--release-root',self.new])
            self._authenticate_role(self.new,role)
            no_restart={'DARSHAN_UPDATE_RESTART_POLICY':'no'}
            config=json.loads(self.command(['docker','compose','--env-file',directory/'.env.production','-f',directory/'docker-compose.yml','config','--format','json'],env=no_restart))
            configs[role]=config
            require(isinstance(config.get('services'),dict) and bool(config['services']) and
                    all(service.get('restart')=='no' for service in config['services'].values()),
                    'CANONICAL_RESTART_OVERRIDE_UNSUPPORTED')
            named=config.get('volumes',{})
            require(isinstance(named,dict) and all(isinstance(value,dict) and value.get('external') is True and
                    value.get('name') in self.descriptor['volumes'] for value in named.values()),
                    'UNDECLARED_OR_IMPLICIT_DOCKER_VOLUME')
            configured_volumes.update(value['name'] for value in named.values())
            env=self._environment(role)
            require(env.get('SITE_NAME')==self.site and env.get('COMPOSE_PROJECT_NAME')=='darshan-'+self.site+'-'+role,'ROLE_SITE_CONFIGURATION_MISMATCH')
            if self.old:
                old=self._environment(role,self.old)
                for name in old:
                    if name.endswith(('_FILE','_VOLUME_NAME','_PRIVATE_HOST','_BIND_ADDRESS','_HOST_PORT','_TLS_PORT')) or name in (
                        'POSTGRES_DB','POSTGRES_USER','SITE_NAME','PRIVATE_ROOT','BACKUP_MODE','BACKUP_OFFHOST_DESTINATION',
                        'BACKUP_OFFHOST_ENDPOINT','BACKUP_INTERVAL_HOURS','BACKUP_RETENTION_DAYS','BACKUP_HOST_PATH'):
                        require(old[name]==env.get(name),'PRESERVED_ROLE_SELECTOR_CHANGED:'+name)
                for folder in ('secrets','worker-secrets','tls','certs'):
                    left=self._files([self.old/role/folder]);right=self._files([self.new/role/folder])
                    by_relative=lambda d,root:{str(Path(k).relative_to(root)):{x:y for x,y in v.items() if x in ('directory','sha256')} for k,v in d.items()}
                    require_same(by_relative(left,self.old/role),by_relative(right,self.new/role))
        require(configured_volumes==set(self.descriptor['volumes']),'COMPLETE_DESCRIPTOR_VOLUME_CONFIG_REQUIRED')
        require(all(self._environment(role).get('BACKUP_MODE')==self.execution['backup_mode'] for role in ('data','backend')),
                'SIGNED_NEW_ROLE_BACKUP_MODE_REQUIRED')
        self._backend_preflight_closure()
        incoming=self._preflight_image_references()
        for role,service in STORAGE:
            before=[item for item in self._baseline()['containers'] if item['role']==role and item['service']==service]
            if before:require(incoming.get(configs[role]['services'][service]['image'])==before[0]['image_id'],
                'STORAGE_ENGINE_UPGRADE_REQUIRES_SEPARATE_QUALIFICATION')
        for role in ROLES:
            self._role(self.new,role,'./verify-role.sh')
            self._role(self.new,role,'./load-images.sh')
        for role,service in STORAGE:
            cfg=json.loads(self.command(['docker','compose','--env-file',self.new/role/'.env.production','-f',self.new/role/'docker-compose.yml','config','--format','json']))
            before=[x for x in self._baseline()['containers'] if x['role']==role and x['service']==service]
            if before:
                image=self.command(['docker','image','inspect',cfg['services'][service]['image'],'--format','{{.Id}}']).strip()
                require(image==before[0]['image_id'],'STORAGE_ENGINE_UPGRADE_REQUIRES_SEPARATE_QUALIFICATION')

    def _preflight_image_references(self):
        incoming={}
        for role in ROLES:
            manifest=read(self.new/role/'images/IMAGE_MANIFEST.tsv').decode().splitlines()
            require(bool(manifest),'SIGNED_ROLE_IMAGE_MANIFEST_REQUIRED')
            for line in manifest:
                fields=line.split('\t')
                require(len(fields)==6 and Path(fields[0]).name==fields[0] and fields[0].endswith('.tar') and
                    re.fullmatch('sha256:[a-f0-9]{64}',fields[2]) and fields[3]=='amd64' and fields[4]=='linux' and
                    re.fullmatch('sha256:[a-f0-9]{64}',fields[5]),'EXACT_SIGNED_IMAGE_METADATA_REQUIRED')
                reference,image=fields[1:3]
                require(reference and not any(char.isspace() for char in reference) and incoming.get(reference,image)==image,
                    'CONFLICTING_INCOMING_IMAGE_REFERENCE')
                closure=inspect_image_archive(self.new/role/'images'/fields[0],reference,fields[5],expected_native_id=image)
                require(isinstance(closure,dict) and closure.get(reference)==image,'SIGNED_IMAGE_REFERENCE_CLOSURE_REQUIRED')
                for loaded_reference,loaded_image in closure.items():
                    require(incoming.get(loaded_reference,loaded_image)==loaded_image,'CONFLICTING_ARCHIVE_IMAGE_REFERENCE')
                    incoming[loaded_reference]=loaded_image
        ids=self.command(['docker','image','ls','-aq','--no-trunc']).split()
        rows=json.loads(self.command(['docker','image','inspect',*sorted(set(ids))])) if ids else []
        existing={}
        for row in rows:
            require(re.fullmatch('sha256:[a-f0-9]{64}',row.get('Id','')),'EXACT_EXISTING_IMAGE_ID_REQUIRED')
            for reference in (row.get('RepoTags') or [])+(row.get('RepoDigests') or []):
                require(existing.get(reference,row['Id'])==row['Id'],'AMBIGUOUS_EXISTING_IMAGE_REFERENCE')
                existing[reference]=row['Id']
        for reference,image in incoming.items():
            require(existing.get(reference,image)==image,'EXISTING_IMAGE_REFERENCE_COLLISION_BEFORE_LOAD')
        return incoming

    def _backend_preflight_closure(self):
        if self.original_operation not in ('update','reset'):return
        backend=self.new/'backend'
        script=read(backend/'recovery-preflight.sh').decode()
        require(all(anchor in script for anchor in ('APPLICATION_OFFHOST','EXTERNAL_SIDECAR','DARSHAN_RECOVERY_PREFLIGHT_REQUEST',
            'DARSHAN_SITE_DESCRIPTOR_SHA256','DARSHAN_DEPLOYMENT_ENVIRONMENT','--expect-environment','--expect-descriptor-sha256')),
            'BACKEND_MODE_DISPATCH_PREFLIGHT_REQUIRED_BEFORE_QUIESCE')
        names={line.split('  ',1)[1] for line in read(backend/'ROLE_MANIFEST.sha256').decode().splitlines()}
        closure=('deployment/__init__.py','deployment/recovery/__init__.py','deployment/recovery/crypto.py',
            'deployment/recovery/evidence.py','deployment/recovery/preflight.py','scripts/single-vm/database_fingerprint.py')
        require(set(closure)|{'recovery-preflight.sh'}<=names,'SIGNED_BACKEND_RECOVERY_RUNTIME_CLOSURE_REQUIRED')
        require(all(file_sha(backend/name,0)==file_sha(SOURCE_ROOT/name,0) for name in closure),
                'CURRENT_BACKEND_RECOVERY_RUNTIME_CLOSURE_REQUIRED')
        if self.original_operation=='update':
            upgrade=read(backend/'upgrade.sh').decode()
            require('./recovery-preflight.sh --phase before-interruption' in upgrade and
                    './recovery-preflight.sh --phase before-mutation --checkpoint-json' in upgrade,
                    'BACKEND_TWO_GATE_RECOVERY_PREFLIGHT_REQUIRED')

    def _prepare_passwords(self,operation):
        if operation not in ('fresh','reset','legacy-cms','update'):return
        field='acceptance_password_file' if operation=='update' else 'admin_password_file'
        retained=self.state/('acceptance-input.v1' if operation=='update' else 'admin-input.v1')
        supplied=self.execution[field]
        if supplied is not None:
            require(isinstance(supplied,str) and Path(supplied).is_absolute(),'LOCAL_PROTECTED_PASSWORD_FILE_REQUIRED')
            data=read(supplied)
            require(Path(supplied).stat().st_mode&0o077==0,'PRIVATE_PASSWORD_INPUT_REQUIRED')
            if retained.exists():require(read(retained)==data,'ORIGINAL_PASSWORD_INPUT_CHANGED')
            else:self.write(retained,data)
        elif not retained.exists():
            require(os.isatty(0),'VISIBLE_LOCAL_TERMINAL_OR_PROTECTED_PASSWORD_FILE_REQUIRED_BEFORE_INTERRUPTION')
            import getpass
            password=getpass.getpass('CMS administrator password for full acceptance: ' if operation=='update' else 'Initial CMS administrator password: ')
            if operation!='update':require(password==getpass.getpass('Repeat initial CMS administrator password: '),'ADMIN_PASSWORD_CONFIRMATION_DIFFERS')
            self.write(retained,password.encode());del password
        data=read(retained)
        require(0<len(data)<=8192 and b'\x00' not in data,'BOUNDED_LOCAL_PASSWORD_INPUT_REQUIRED')
        if operation!='update':
            # Read policy bytes from the authenticated archive before any host
            # preparation or interruption; no unverified script is executed.
            with tarfile.open(self.payload(self.execution['archives']['backend']),'r:gz') as archive:
                member=archive.getmember('backend/.env.production')
                require(member.isfile() and member.size<=65536,'SIGNED_ADMIN_PASSWORD_POLICY_REQUIRED')
                policy=archive.extractfile(member).read(65537).decode()
            matches=re.findall(r'^PASSWORD_MIN_LENGTH=([0-9]+)$',policy,re.M)
            require(len(matches)==1,'SIGNED_ADMIN_PASSWORD_POLICY_REQUIRED')
            self.command(['python3',SOURCE_ROOT/'scripts/single-vm/validate-admin-input.py',retained,matches[0]])
        self.password_input_path=retained

    def _preserve(self):
        baseline=self._baseline()
        expected=dict(baseline['files'])
        delta_path=self.state/'owned-file-deltas.json'
        if delta_path.exists():expected.update(load_json(read(delta_path)))
        require_same(expected,self._files([Path(name) for name in baseline['file_roots']]))
        self._preserve_outbox(baseline.get('outbox_files',{}))
        if baseline['volume_objects']:
            now=volume_identity(json.loads(self.command(['docker','volume','inspect',*self.descriptor['volumes']])))
            require_same({'volume_objects':baseline['volume_objects']},{'volume_objects':now})
        elif (self.state/'steps/CLAIM_VOLUMES.json').exists():
            claimed=load_json(read(self.state/'steps/CLAIM_VOLUMES.json'))['detail']['volumes']
            now=volume_identity(json.loads(self.command(['docker','volume','inspect',*self.descriptor['volumes']])))
            require_same({'volume_objects':claimed},{'volume_objects':now})
        actual=self._docker();original={x['id']:x for x in baseline['unrelated_containers']}
        if self.original_operation=='legacy-cms':
            for item in self.execution['legacy']['containers']:original.pop(item['id'])
        found={x['id']:x for x in actual}
        for key,value in original.items():require_same(value,found.get(key))
        return True

    def _guard(self,path,value,mode=0o644):
        """Add only the exact engine-owned guard to the original full-tree view."""
        baseline=self._baseline();path=Path(path)
        before=self._files([path])
        prior=load_json(read(self.state/'owned-file-deltas.json')) if (self.state/'owned-file-deltas.json').exists() else {}
        require(not before or before=={str(path):prior.get(str(path),baseline['files'].get(str(path)))},'FOREIGN_EXISTING_DEPLOYMENT_GUARD')
        self.write(path,value,mode)
        deltas=load_json(read(self.state/'owned-file-deltas.json')) if (self.state/'owned-file-deltas.json').exists() else {}
        deltas.update(self._files([path]))
        if str(path.parent) in baseline['file_roots'] and str(path.parent) not in baseline['files']:
            deltas[str(path.parent)]=self._files([path.parent])[str(path.parent)]
        self.write(self.state/'owned-file-deltas.json',json.dumps(deltas,sort_keys=True).encode())

    def _retire_media(self,root):
        active=Path('/etc/darshan/sites')/self.site/'live/host/active.env'
        if not active.exists():
            require(not any(item['role']=='media' and item['service']=='media' and item['working_dir']==str(root/'media')
                for item in self._owned(self._docker())),'ACTIVE_MANAGED_MEDIA_BINDING_REQUIRED_BEFORE_RETIREMENT')
            return
        if active.exists():
            active_raw=read(active);data=dict(line.split('=',1) for line in active_raw.decode().splitlines() if '=' in line)
            cid=data.get('DARSHAN_MEDIA_CONTAINER_ID');instance=data.get('DARSHAN_MEDIA_NODE_INSTANCE_ID')
            require(isinstance(instance,str) and str(uuid.UUID(instance))==instance,'EXACT_MANAGED_MEDIA_UUID_REQUIRED')
            require(read(Path('/etc/darshan/media-watchdog')/(instance+'.env'))==active_raw,'ACTIVE_MEDIA_WATCHDOG_PIN_CHANGED')
            require(isinstance(cid,str) and re.fullmatch('[a-f0-9]{64}',cid),'EXACT_MANAGED_MEDIA_CONTAINER_REQUIRED')
            row=json.loads(self.command(['docker','inspect',cid]))[0]
            labels=row['Config'].get('Labels') or {}
            require(row['Id']==cid and labels.get('com.docker.compose.project')=='darshan-'+self.site+'-media',
                    'MANAGED_MEDIA_OWNERSHIP_CHANGED')
            require(row['Image']==data.get('DARSHAN_MEDIA_IMAGE_ID'),'MANAGED_MEDIA_IMAGE_PIN_CHANGED')
            if labels.get('com.docker.compose.project.working_dir')!=str(root/'media'):return
            if row['State']['Running']:self._role(root,'media','./stop.sh')
            # Canonical stop verifies host witness and Backend teardown. Require
            # the raw durable ACK too before disabling Backend Live.
            proof=Path('/etc/darshan/sites')/self.site/'live/host/witness-outbox'/(str(uuid.UUID(instance))+'.json')
            body=read(proof);p=load_json(body);ack=load_json(read(proof.with_suffix('.ack')))
            require(all(str(uuid.UUID(p[key]))==p[key] for key in ('managed_instance_id','node_instance_id','authority_epoch','witness_id')) and
                p['managed_instance_id']==instance and ack=={'witness_id':p['witness_id'],'body_sha256':sha(body)},'MEDIA_RETIREMENT_ACK_REQUIRED')
            authority=load_json(read(Path('/etc/darshan/sites')/self.site/'live/backend/authority.json',owner=1000))
            require(authority.get('epoch_id')==p['authority_epoch'],'MEDIA_RETIREMENT_AUTHORITY_CHANGED')
            stopped=json.loads(self.command(['docker','inspect',cid]))[0]
            require(stopped['Id']==cid and stopped['State']['Running'] is False,'MANAGED_MEDIA_STILL_RUNNING')
            database,_=self._application_identity()
            sql=f"""SELECT json_build_object(
              'node_instance_id',n.id::text,'managed_instance_id',n.managed_instance_id::text,
              'authority_epoch',n.authority_epoch::text,'witness_id',w.id::text,'proof_body_sha256',w.body_sha256,
              'observed_dead_at',n.observed_dead_at,'accepting_new_runs',n.accepting_new_runs,
              'pending_runs',(SELECT count(*) FROM public.live_runs r WHERE r.node_instance_id=n.id AND r.teardown_confirmed_at IS NULL),
              'pending_admissions',(SELECT count(*) FROM public.live_admissions a JOIN public.live_runs r ON r.id=a.run_id
                                    WHERE r.node_instance_id=n.id AND a.teardown_confirmed_at IS NULL))
              FROM public.live_media_nodes n JOIN public.live_media_death_witnesses w ON w.id=n.death_witness_id
              WHERE n.id='{p['node_instance_id']}'::uuid AND w.id='{p['witness_id']}'::uuid;"""
            rows=[json.loads(line) for line in self._pg('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog; '+sql+' COMMIT;',database).splitlines() if line.startswith('{')]
            require(len(rows)==1 and all(rows[0].get(key)==p[key] for key in
                ('managed_instance_id','node_instance_id','authority_epoch','witness_id')) and rows[0].get('proof_body_sha256')==sha(body) and
                rows[0].get('observed_dead_at') and rows[0].get('accepting_new_runs') is False and
                rows[0].get('pending_runs')==rows[0].get('pending_admissions')==0,'ACTUAL_MEDIA_DATABASE_RETIREMENT_BARRIER_REQUIRED')
            self._role(root,'backend','./live-runtime.sh','disable')

    def _quiesce(self,root):
        self._retire_media(root)
        for x in self._owned(self._docker()):
            if x['working_dir']!=str(root/x['role']):continue
            self.command(['docker','update','--restart=no',x['id']])
            if (x['role'],x['service']) not in STORAGE and x['status']=='running':self.command(['docker','stop','--time','30',x['id']])
        current=[item for item in self._owned(self._docker()) if item['working_dir']==str(root/item['role'])]
        require(all(item['restart_policy']['Name']=='no' and ((item['role'],item['service']) in STORAGE or item['status']!='running')
                    for item in current),'ACTUAL_QUIESCED_COHORT_READBACK_REQUIRED')

    def _verify_legacy_no_launchers(self):
        output=self.command(['systemctl','list-unit-files','--no-legend','--no-pager','darshan*','postgres*'])
        require(not output.strip(),'LEGACY_DOCKER_ONLY_REQUIRES_ABSENT_SYSTEMD_LAUNCHERS')
        return 'NO_DARSHAN_OR_POSTGRES_SYSTEMD_UNIT_FILES'

    def _admin(self):
        password=self.state/'admin-input.v1';require(password.exists(),'ADMIN_INPUT_MUST_BE_PREPARED_BEFORE_INTERRUPTION')
        read(password);env=self._environment('backend');minimum=env.get('PASSWORD_MIN_LENGTH')
        require(minimum and minimum.isdigit(),'SIGNED_PASSWORD_POLICY_REQUIRED')
        self.command(['python3',SOURCE_ROOT/'scripts/single-vm/validate-admin-input.py',password,minimum])
        self.write(self.new/'backend/bootstrap-secrets/admin-password',read(password))

    def _ordinary(self):
        retained=Path('/var/lib/darshan/single-vm')/self.site/'ordinary-authority.json'
        witness=Path('/etc/darshan/sites')/self.site/'ordinary-authority/ordinary-witness.json'
        if retained.exists():
            require(witness.exists() and load_json(read(witness))==load_json(read(retained)),'EXISTING_ORDINARY_AUTHORITY_UNBOUND')
        else:
            require(not witness.exists(),'EXISTING_AUTHORITY_WITHOUT_RETAINED_IDENTITY')
            value={'version':1,'deployment_id':self.site,'generation':'1','epoch':str(uuid.uuid4())}
            self._guard(retained,json.dumps(value).encode(),0o600)
            self._role(self.new,'backend','./authority-maintenance.sh','write','--maintenance-confirmed','--deployment',self.site,'--generation','1','--epoch',value['epoch'])

    def _live(self):
        private=Path('/etc/darshan/sites')/self.site/'live'
        if not (private/'backend').exists():self._role(self.new,'backend','python3','./provision-live-private.py','backend','--metadata','./LIVE_RUNTIME.json')
        if not (private/'backend/site-ca.crt').exists():self.command(['install','-m','0600','-o','1000','-g','1000',self.new/'backend/certs/transport-ca.crt',private/'backend/site-ca.crt'])
        if not (private/'media').exists():
            self._role(self.new,'media','python3','./provision-private.py','media','--metadata','./role.json',
                '--authority-import',private/'backend/authority.json','--control-import',private/'backend/control-secret',
                '--witness-import',private/'backend/witness-secret','--tls-cert-import',self.new/'media/tls/media.crt',
                '--tls-key-import',self.new/'media/tls/media.key','--ca-import',self.new/'media/tls/site-ca.crt')
        self._role(self.new,'media','./preflight.sh')

    def _health(self,root=None):
        root=root or self.new
        self._preserve()
        own=self._owned(self._docker());require({x['role'] for x in own}==set(ROLES),'SIX_ROLE_COHORT_REQUIRED')
        require(all(x['working_dir']==str(root/x['role']) and x['status']=='running' for x in own),'COHORT_PATH_OR_STATE_MISMATCH')
        self._verify_configured_cohort(root,own)
        for role in ROLES:self._role(root,role,'./health-check.sh')
        self._role(root,'backend','./authority-maintenance.sh','check')
        return {'status':'PASS','cohort_sha256':complete_digest(own),'database_fingerprint':self._database(),
                'scope':'SIX_ROLE_HEALTH_AND_DATABASE_CATALOG_NOT_DESKTOP_ACCEPTANCE'}

    def _verify_configured_cohort(self,root,rows,complete=True):
        expected=set()
        for role in ROLES:
            selected=[item for item in rows if item['role']==role]
            if not complete and not selected:continue
            self._authenticate_role(root,role)
            args=['docker','compose','--env-file',root/role/'.env.production','-f',root/role/'docker-compose.yml']
            environment={}
            if role=='media' and any(item['service']=='media' for item in selected):
                active=read(Path('/etc/darshan/sites')/self.site/'live/host/active.env')
                pin=dict(line.split('=',1) for line in active.decode().splitlines() if '=' in line)
                instance=pin.get('DARSHAN_MEDIA_NODE_INSTANCE_ID');require(str(uuid.UUID(instance))==instance,'CONFIGURED_MEDIA_UUID_REQUIRED')
                require(read(Path('/etc/darshan/media-watchdog')/(instance+'.env'))==active and
                    any(item['id']==pin.get('DARSHAN_MEDIA_CONTAINER_ID') and item['image_id']==pin.get('DARSHAN_MEDIA_IMAGE_ID') for item in selected if item['service']=='media'),
                    'CONFIGURED_MEDIA_PIN_REQUIRED')
                environment={'DARSHAN_MEDIA_NODE_INSTANCE_ID':instance,'MEDIA_HEARTBEAT_DIRECTORY':'/run/darshan-media-watchdog/'+instance,
                    'MEDIA_HOST_LEASE_DIRECTORY':'/run/darshan-media-host-lease/'+instance}
            cfg=json.loads(self.command(args+['config','--format','json'],env=environment))
            live=None
            if role=='backend' and any(item.get('live_runtime_enabled') is True for item in selected):
                require((root/role/'docker-compose.live.yml').exists(),'SIGNED_LIVE_BACKEND_OVERLAY_REQUIRED')
                live=json.loads(self.command(args+['-f',root/role/'docker-compose.live.yml','config','--format','json'],env=environment))
            for name,service in cfg['services'].items():
                expected.add((role,name))
                match=[item for item in rows if item['role']==role and item['service']==name]
                if not complete and not match:continue
                require(len(match)==1,'EXACT_CONFIGURED_SERVICE_COHORT_REQUIRED')
                configured=live if match[0].get('live_runtime_enabled') is True else cfg
                service=configured['services'][name]
                image=self.command(['docker','image','inspect',service['image'],'--format','{{.Id}}']).strip()
                require(match[0]['image_id']==image,'CONFIGURED_SERVICE_IMAGE_CHANGED')
                self._verify_configured_mounts(service,configured,match[0])
        actual={(item['role'],item['service']) for item in rows}
        require(actual==expected if complete else actual<=expected,'UNEXPECTED_OWNED_SERVICE')

    def _verify_configured_mounts(self,service,config,item):
        configured={volume['target']:volume for volume in service.get('volumes',[])}
        mounts={mount['Destination']:mount for mount in item['mounts']}
        require(len(mounts)==len(item['mounts']),'DUPLICATE_ACTUAL_MOUNT_DESTINATION')
        tmpfs={entry.split(':',1)[0] for entry in service.get('tmpfs',[])}
        require(set(configured)<=set(mounts) and set(mounts)<=set(configured)|tmpfs,'UNCONFIGURED_SERVICE_MOUNT')
        for target,volume in configured.items():
            mount=mounts[target];kind=volume['type']
            require(mount.get('Type')==kind and mount.get('RW') is (not volume.get('read_only',False)),
                    'CONFIGURED_MOUNT_TYPE_OR_ACCESS_CHANGED')
            if kind=='bind':
                require(mount.get('Source')==volume['source'],'CONFIGURED_BIND_SOURCE_CHANGED')
                propagation=volume.get('bind',{}).get('propagation','rprivate')
                require(mount.get('Propagation')==propagation,'CONFIGURED_MOUNT_PROPAGATION_CHANGED')
            elif kind=='volume':
                name=config.get('volumes',{}).get(volume['source'],{}).get('name')
                require(name in self.descriptor['volumes'] and mount.get('Name')==name,'CONFIGURED_NAMED_VOLUME_CHANGED')
                actual=json.loads(self.command(['docker','volume','inspect',name]))
                require(len(actual)==1 and mount.get('Source')==actual[0]['Mountpoint'],'CONFIGURED_VOLUME_SOURCE_CHANGED')
            else:raise ContractError('UNSUPPORTED_CONFIGURED_MOUNT_TYPE')

    def execute_step(self,step,record):
        require(self.held or step=='FINALIZE_SERVICE','GLOBAL_LOCK_REQUIRED')
        detail={}
        if step=='STAGE_ROLES':self._stage()
        elif step=='CLAIM_VOLUMES':
            for name in self.descriptor['volumes']:
                self.command(['docker','volume','create','--label','com.darshan.site='+self.site,'--label','com.darshan.transaction='+self.intent['transaction_id'],name])
                v=json.loads(self.command(['docker','volume','inspect',name]))[0]
                require(v.get('Labels',{}).get('com.darshan.transaction')==self.intent['transaction_id'] and
                        v.get('Labels',{}).get('com.darshan.site')==self.site,'FOREIGN_EXISTING_VOLUME')
            detail['volumes']=volume_identity(json.loads(self.command(['docker','volume','inspect',*self.descriptor['volumes']])))
        elif step=='RETIRE_LEGACY':
            self._verify_legacy_no_launchers()
            for item in self.execution['legacy']['containers']:
                current=next((x for x in self._docker() if x['id']==item['id']),None);require_same(item,current)
                self.command(['docker','update','--restart=no',item['id']])
                if item['status']=='running':self.command(['docker','stop','--time','30',item['id']])
        elif step=='START_STORAGE':
            # Fresh volumes have already been claimed by the preceding typed
            # step. Canonical preparation may only find those existing objects.
            for role in ROLES:self._role(self.new,role,'./prepare-host.sh')
            for role in ('data','valkey'):self._role(self.new,role,'./start.sh');self._role(self.new,role,'./health-check.sh')
        elif step=='ORDINARY_AUTHORITY':self._ordinary()
        elif step=='INSTALL_BACKEND':self._admin();self._role(self.new,'backend','./install.sh')
        elif step=='UPGRADE_BACKEND':
            self._update_object_baseline(record)
            self._recovery('before-mutation',record['operation'])
            self.last_command_receipt=None
            try:self._role(self.new,'backend','./upgrade.sh')
            finally:
                # A terminal failure after committed migrations is different
                # from a lost coordinator/CLI whose SQL child may still run.
                if self.last_command_receipt is not None:
                    terminal=self.last_command_receipt
                    intent=load_json(read(Path(terminal['path']).parent/'intent.json'))
                    expected=['bash','-c','cd "$1"; shift; exec "$@"','deployment-role',str(self.new/'backend'),'./upgrade.sh']
                    require(intent.get('argv')==expected,'UPGRADE_TERMINAL_COMMAND_BINDING_REQUIRED')
                    value={'schema_version':1,'transaction_id':self.intent['transaction_id'],
                        'execution_sha256':sha(read(self.package/'site/execution.json')),
                        'upgrade_sha256':sha(read(self.new/'backend/upgrade.sh')),'command_receipt':terminal,
                        'post_owned_containers':self._owned(self._docker()),'post_owned_authority':self._authority_snapshot(),
                        'post_authority_outbox':self._outbox_snapshot()}
                    self._recovery_once('update-upgrade-terminal.json',value)
        elif step=='OBSERVE_OBJECTS':detail=self._observe_update_objects(record)
        elif step=='START_CMS':self._role(self.new,'cms','./start.sh');self._role(self.new,'cms','./health-check.sh')
        elif step=='ACCEPT_BACKEND':
            if record['operation'] in ('fresh','reset','legacy-cms'):self._role(self.new,'backend','./finalize-install.sh')
            else:
                password=self.state/'acceptance-input.v1';require(password.exists(),'LOCAL_ACCEPTANCE_PASSWORD_REQUIRED');read(password)
                self._role(self.new,'backend','./acceptance-check.sh','--scope','full','--password-file',password)
        elif step=='PROVISION_LIVE':self._live()
        elif step=='START_MEDIA':self._role(self.new,'media','./start.sh');self._role(self.new,'backend','./live-runtime.sh','enable')
        elif step=='START_OBSERVABILITY':self._role(self.new,'observability','./start.sh')
        elif step=='VERIFY_RECOVERY':detail=self._recovery('before-interruption',record['operation'])
        elif step=='VERIFY_FINAL_RECOVERY':detail=self._recovery('before-mutation',record['operation'])
        elif step=='ARM_GUARDS':
            unit=Path('/etc/systemd/system/darshan-single-vm-'+self.site+'.service.d/90-deployment.conf')
            fence='/var/lib/darshan/single-vm/'+self.site+'/update-maintenance.json'
            value=('[Service]\nExecStartPre=/usr/bin/test ! -e '+fence+'\nExecStartPre=/usr/bin/test ! -L '+fence+'\n').encode()
            self._guard(unit,value);self.command(['systemctl','daemon-reload'])
            self.publisher.arm_fence(self.site,read(self.payload(self.execution['manager'])),bootstrap_guard_verified=True,bootstrap_guard_receipt_sha256=sha(value))
        elif step=='QUIESCE_COHORT':self._quiesce(self.old)
        elif step in ('BACKUP_CACHE','RESET_DATABASE','RESET_CACHE'):detail=self._reset(step,record)
        elif step=='VERIFY_COHORT':detail=self._health()
        elif step=='PUBLISH_METADATA':
            self._health();accept={'status':'PASS','transaction_id':self.intent['transaction_id'],'to_release':self.descriptor['release']}
            if record['operation'] in ('fresh','legacy-cms'):detail=self.publisher.publish_creation(self.site,accept)
            else:
                accept['model_sha256']=self.publisher.status(self.site)['files']['model']['new_sha256'];detail=self.publisher.publish_after_health(self.site,accept)
        elif step=='RESTORE_POLICIES':
            policies={}
            for role in ROLES:
                cfg=json.loads(self.command(['docker','compose','--env-file',self.new/role/'.env.production','-f',self.new/role/'docker-compose.yml','config','--format','json'],env=dict(os.environ,DARSHAN_UPDATE_RESTART_POLICY='unless-stopped')))
                policies[role]={name:service.get('restart') for name,service in cfg['services'].items()}
            current=self._owned(self._docker())
            for item in current:
                policy=policies[item['role']].get(item['service'])
                require(policy in ('no','unless-stopped') and ((item['role'],item['service'])!=('media','media') or policy=='no'),
                        'CANONICAL_SERVICE_RESTART_POLICY_REQUIRED')
                self.command(['docker','update','--restart='+policy,item['id']])
            final=self._owned(self._docker())
            require(all(item['restart_policy']['Name']==policies[item['role']][item['service']] for item in final),
                    'ACTUAL_SERVICE_RESTART_POLICY_READBACK_REQUIRED')
            detail={'policies':policies,'actual_readback':True}
        elif step=='FINALIZE_SERVICE':
            require(not self.held,'SYSTEMD_START_UNDER_GLOBAL_LOCK_REFUSED')
            unit=Path('/etc/systemd/system/darshan-single-vm-'+self.site+'.service')
            if not unit.exists():self._guard(unit,('[Unit]\nAfter=network-online.target docker.service\nWants=network-online.target docker.service\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/opt/darshan/single-vm/'+self.site+'/manage-single-vm.sh start\nExecStop=/opt/darshan/single-vm/'+self.site+'/manage-single-vm.sh stop\n[Install]\nWantedBy=multi-user.target\n').encode(),0o644)
            self.command(['systemctl','daemon-reload']);self.command(['systemctl','enable','darshan-single-vm-'+self.site+'.service'])
            self.command(['systemctl','start','darshan-single-vm-'+self.site+'.service']);self._health()
        else:raise ContractError('UNIMPLEMENTED_TYPED_EXECUTION_STEP:'+step)
        result={'status':'PASS','step':step,'transaction_id':self.intent['transaction_id'],'detail':detail,
            'post_owned_containers':self._owned(self._docker()),'post_owned_authority':self._authority_snapshot(),
            'post_authority_outbox':self._outbox_snapshot()}
        result['sha256']=canonical_sha256(result);self.write(self.state/'steps'/(step+'.json'),json.dumps(result,sort_keys=True).encode())
        return result

    def _reset(self,step,record):
        scope=self.descriptor['policy']['reset_scope'];db=scope['database'];tx=self.intent['transaction_id']
        suffix=sha(tx.encode())[:16];retired='darshan_retired_'+suffix;failed='darshan_failed_'+suffix
        if step=='RESET_DATABASE':
            self._recovery('before-mutation',record['operation'])
            baseline=self._baseline()['database'];old_oid=baseline['database']['oid'];owner=baseline['database']['owner']
            require(re.fullmatch('[a-zA-Z_][a-zA-Z0-9_]{0,62}',owner) and db==baseline['database']['name'],
                    'ORIGINAL_DATABASE_OWNER_OR_SCOPE_CHANGED')
            source=read(SOURCE_ROOT/'scripts/single-vm/reinitialize-application-database.sql').decode()
            prefix="\\set app_db "+db+"\n\\set retired_db "+retired+"\n\\set expected_old_oid "+str(old_oid)+"\n\\set expected_owner "+owner+"\n"
            rows=[json.loads(line) for line in self._pg(prefix+source,'postgres').splitlines() if line.startswith('{')]
            require(len(rows)==1 and rows[0].get('status')=='PASS','TYPED_RESET_RECEIPT_REQUIRED')
            split={'old_oid':rows[0]['retired_oid'],'new_oid':rows[0]['new_oid'],'retired_database':retired,'new_database':db,'failed_database':failed}
            self._verify_database_pair(retired,split['old_oid'],False,db,split['new_oid'],True,owner)
            self.write(self.state/'database-split.json',json.dumps(split).encode())
            self.publisher.bind_replacement_databases(self.site,dict(status='PASS',**split))
            return {'database_split':split}
        module,contract_path,url_path=self._cache_inputs()
        if step=='BACKUP_CACHE':
            result=module.snapshot_application_cache(contract_path,url_path,self.state/'valkey-before-reset.v1.json')
            require(result.get('status')=='PASS' and re.fullmatch('[a-f0-9]{64}',result.get('snapshot_sha256','')),
                    'SCOPED_CACHE_SNAPSHOT_REQUIRED')
            self.write(self.state/'valkey-before-reset.receipt.json',json.dumps(result,sort_keys=True).encode())
            return {'cache_snapshot':result}
        result=module.reset_application_cache(contract_path,url_path)
        require(result.get('status')=='PASS' and result.get('database')==scope['cache']['index'] and
                result.get('after_keys')==0 and result.get('other_database_indexes_reset') is False,'SCOPED_CACHE_RESET_FAILED')
        return result

    def _verify_database_pair(self,left,left_oid,left_allow,right,right_oid,right_allow,owner):
        require(all(isinstance(name,str) and re.fullmatch('[a-z_][a-z0-9_]{0,62}',name) for name in (left,right,owner)),
                'TYPED_DATABASE_READBACK_SCOPE_REQUIRED')
        sql="BEGIN READ ONLY; SELECT json_build_object('databases',(SELECT json_agg(json_build_object('name',datname,'oid',oid::bigint,'owner',pg_get_userbyid(datdba),'allow',datallowconn) ORDER BY datname) FROM pg_catalog.pg_database WHERE datname IN ('"+left+"','"+right+"'))); COMMIT;"
        rows=[json.loads(line) for line in self._pg(sql,'postgres').splitlines() if line.startswith('{')]
        require(len(rows)==1 and isinstance(rows[0].get('databases'),list),'ACTUAL_DATABASE_PAIR_READBACK_REQUIRED')
        found={item['name']:item for item in rows[0]['databases']}
        require(len(found)==len(rows[0]['databases'])==2 and found.get(left)=={'name':left,'oid':left_oid,'owner':owner,'allow':left_allow} and
                found.get(right)=={'name':right,'oid':right_oid,'owner':owner,'allow':right_allow},'ACTUAL_DATABASE_PAIR_IDENTITY_CHANGED')

    def _cache_inputs(self,restore=False):
        scope=self.descriptor['policy']['reset_scope']
        environment=self._environment('backend');name=Path(environment.get('VALKEY_URL_FILE','')).name
        require(name and re.fullmatch('[a-z0-9_.-]+',name),'PROTECTED_VALKEY_SELECTOR_REQUIRED')
        module=self._load_module('scoped_valkey_reset','reset-application-valkey.py')
        # Reuse the native TLS/host/index and unrelated-key guarantees, never FLUSHALL.
        ca=self.new/'valkey/tls/ca.crt';url=self.new/'backend/secrets'/name
        parsed=urlsplit(read(url).decode().strip())
        valkey=self._environment('valkey');backend=self._environment('backend')
        host=valkey.get('VALKEY_PRIVATE_HOST');connect=valkey.get('VALKEY_BIND_ADDRESS');port=valkey.get('VALKEY_HOST_PORT')
        require(host==backend.get('VALKEY_PRIVATE_HOST') and isinstance(port,str) and port.isdigit(),
                'AUTHENTICATED_VALKEY_ENDPOINT_REQUIRED')
        require(str(ipaddress.ip_address(connect)) in {address for host in self.descriptor['hosts'] if host['platform']=='linux' for address in host['addresses']},
                'VALKEY_NUMERIC_ADDRESS_OUTSIDE_DESCRIPTOR')
        require(parsed.hostname==host and parsed.port==int(port),'VALKEY_SECRET_ENDPOINT_CHANGED')
        normalized=urlunsplit(parsed._replace(path='/'+str(scope['cache']['index'])))
        require(parsed.path in ('','/') and scope['cache']['index']==0 or parsed.path=='/'+str(scope['cache']['index']),
                'VALKEY_SECRET_DATABASE_INDEX_CHANGED')
        contract={'reset_approved':True,'expected_host':host,'expected_port':int(port),'expected_ip':connect,
                  'approved_db_index':scope['cache']['index'],'ca_file':str(ca),'ca_sha256':sha(read(ca))}
        bounds=self.execution['cache_snapshot_bounds']
        require(isinstance(bounds,dict) and set(bounds)=={'max_keys','max_payload_bytes'} and
                all(type(value) is int and value>0 for value in bounds.values()),'EXPLICIT_CACHE_SNAPSHOT_BOUNDS_REQUIRED')
        engines=[item['image_id'] for item in self._baseline()['containers'] if item['role']=='valkey' and item['service']=='valkey']
        require(len(engines)==1,'EXACT_VALKEY_ENGINE_BASELINE_REQUIRED')
        current=[item for item in self._owned(self._docker()) if item['role']=='valkey' and item['service']=='valkey']
        require(len(current)==1 and current[0]['image_id']==engines[0] and current[0]['status']=='running',
                'VALKEY_ENGINE_CHANGED_SINCE_BASELINE')
        contract.update(site=self.site,engine_image_id=engines[0],**bounds)
        if restore:contract['restore_approved']=True
        contract_path=self.state/'valkey-reset-contract.json';url_path=self.state/'valkey-reset-url'
        self.write(contract_path,json.dumps(contract).encode());self.write(url_path,normalized.encode())
        return module,contract_path,url_path

    def verify_step_receipt(self,step,receipt,record):
        if not isinstance(receipt,dict) or receipt.get('status')!='PASS' or receipt.get('step')!=step or receipt.get('transaction_id')!=self.intent['transaction_id']:return False
        body=dict(receipt);digest=body.pop('sha256',None)
        return digest==canonical_sha256(body) and load_json(read(self.state/'steps'/(step+'.json')))==receipt

    def reconcile_execution_step(self,step,record):
        path=self.state/'steps'/(step+'.json')
        if path.exists():
            receipt=load_json(read(path))
            if self.verify_step_receipt(step,receipt,record):return {'outcome':'COMPLETED','receipt':receipt}
        if step=='RECOVERY' and record.get('operation')=='reset':
            progress=self._reset_recovery_progress(record) if record['database_mutation_started'] else self._pre_sql_recovery_progress(record)
            if progress is not None:return {'outcome':'RESUMABLE','progress':progress}
        if step=='RECOVERY' and record.get('operation')=='update' and record['database_mutation_started'] is False:
            progress=self._pre_sql_recovery_progress(record)
            if progress is not None:return {'outcome':'RESUMABLE','progress':progress}
        if step=='RECOVERY' and record.get('operation')=='update' and record['database_mutation_started']:
            progress=self._forward_recovery_progress(record)
            if progress is not None:return {'outcome':'RESUMABLE','progress':progress}
        # An absent terminal receipt never proves a SQL, cache, start or stop
        # command did not continue after the coordinator was killed.
        return {'outcome':'AMBIGUOUS'}

    def _verify_command_receipt(self,receipt,stdin_sha256=None):
        require(isinstance(receipt,dict) and set(receipt)=={'path','sha256'},'TERMINAL_COMMAND_RECEIPT_REQUIRED')
        path=Path(receipt['path']);relative=path.relative_to(self.state)
        require(len(relative.parts)==3 and relative.parts[0]=='commands' and relative.parts[2]=='result.json' and
                re.fullmatch('[a-f0-9]{32}',relative.parts[1]) and sha(read(path))==receipt['sha256'],
                'TERMINAL_COMMAND_RECEIPT_CHANGED')
        result=load_json(read(path));intent=load_json(read(path.parent/'intent.json'))
        require(result.get('exit')==0 and not result.get('timed_out') and file_sha(path.parent/'stdout',0)==result.get('stdout_sha256') and
            file_sha(path.parent/'stderr',0)==result.get('stderr_sha256') and
            (stdin_sha256 is None or intent.get('stdin_sha256')==stdin_sha256),'SUCCESSFUL_COMPLETED_COMMAND_REQUIRED')
        return True

    def _reset_recovery_progress(self,record):
        gates=(('reset-inverse.started.json','reset-inverse.sql-receipt.json'),
            ('reset-cache-clear.intent.json','reset-cache-clear.receipt.json'),
            ('reset-cache-restore.intent.json','reset-cache-restored.partial.json'),
            ('reset-old-start.intent.json','reset-old-cohort.receipt.json'))
        if any((self.state/start).exists() and not (self.state/end).exists() for start,end in gates):return None
        if not (self.state/'valkey-failed-candidate.receipt.json').exists():return None
        names=('valkey-failed-candidate.receipt.json','reset-inverse.started.json','reset-inverse.sql-receipt.json',
            'reset-inverse.partial.json','reset-cache-clear.intent.json','reset-cache-clear.receipt.json',
            'reset-cache-restore.intent.json','reset-cache-restored.partial.json','reset-old-start.intent.json','reset-old-cohort.receipt.json')
        hashes={name:sha(read(self.state/name)) for name in names if (self.state/name).exists()}
        commands=[]
        if 'reset-inverse.sql-receipt.json' in hashes:
            sql=load_json(read(self.state/'reset-inverse.sql-receipt.json'))
            require(sql.get('transaction_id')==self.intent['transaction_id'] and sql.get('baseline_sha256')==record['baseline_sha256'],
                    'PARTIAL_INVERSE_RECOVERY_CONTEXT_CHANGED')
            self._verify_command_receipt(sql['command_receipt'],sql['sql_input_sha256']);commands.append(sql['command_receipt'])
        if 'reset-old-cohort.receipt.json' in hashes:
            cohort=load_json(read(self.state/'reset-old-cohort.receipt.json'))
            for command in cohort['command_receipts']:self._verify_command_receipt(command);commands.append(command)
        failed=load_json(read(self.state/'valkey-failed-candidate.receipt.json'))
        require(failed.get('status')=='PASS' and file_sha(self.state/'valkey-failed-candidate.v1.json',0)==failed.get('snapshot_sha256'),
                'PARTIAL_RECOVERY_CACHE_SNAPSHOT_CHANGED')
        return {'schema_version':1,'kind':'RESET_RECOVERY_CONTINUATION','transaction_id':self.intent['transaction_id'],
            'baseline_sha256':record['baseline_sha256'],'receipt_sha256':hashes,'completed_commands':commands,
            'failed_cache_snapshot_sha256':failed['snapshot_sha256']}

    def verify_recovery_progress(self,progress,record):
        try:
            expected=(self._forward_recovery_progress(record) if record['operation']=='update' else self._reset_recovery_progress(record)) if record['database_mutation_started'] else self._pre_sql_recovery_progress(record)
            return isinstance(progress,dict) and progress==expected
        except (ContractError,OSError,ValueError,TypeError,KeyError):return False

    def verify_completed_execution(self,record):
        self.original_operation=record['operation']
        require(complete_digest(self._baseline())==record['baseline_sha256'],'FINAL_ORIGINAL_BASELINE_CHANGED')
        metadata=self.publisher.status(self.site)
        require(metadata['phase']=='COMMITTED' and all(metadata['actual_sha256'][key]==item['new_sha256'] and
            self.publisher._read(self.publisher.targets[key])[1]==item['new_mode'] for key,item in metadata['files'].items()),
                'COMPLETION_METADATA_COHORT_OR_MODE_MISMATCH')
        health=self._health()
        admitted=load_json(read(self.state/'steps/VERIFY_COHORT.json'))['detail']['database_fingerprint']
        require_same(admitted,health['database_fingerprint'])
        require(read(Path('/var/lib/darshan/single-vm')/self.site/'release').decode().strip()==self.descriptor['release'],'COMPLETION_METADATA_MISMATCH')
        return {'status':'PASS','scope':'LINUX_LIFECYCLE_COMPLETED_NOT_DESKTOP_ACCEPTANCE','operation':record['operation'],
                'transaction_id':self.intent['transaction_id'],'release':self.descriptor['release'],'staging_acceptance':'NOT RUN','desktop_playback':'NOT RUN'}

    def revalidate_recovery(self,record):
        self.original_operation=record['operation']
        require(complete_digest(self._baseline())==record['baseline_sha256'],'RECOVERY_ORIGINAL_BASELINE_CHANGED')
        self._preserve()
        rows=self._owned(self._docker())
        for root in (self.old,self.new):
            if root:self._verify_configured_cohort(root,[item for item in rows if item['working_dir']==str(root/item['role'])],complete=False)
        return True

    def recover_execution(self,record):
        # First contain the candidate through its own guarded teardown. An ended
        # managed instance is not restarted by recovery or by a missing receipt.
        if record['operation']=='reset' and record['database_mutation_started']:
            return self._recover_reset(record)
        if record['operation'] in ('update','reset') and record['database_mutation_started'] is False:
            return self._recover_before_sql(record)
        if record['operation']=='update' and record['database_mutation_started']:
            return self._recover_update_forward(record)
        self._quiesce(self.new)
        if record['operation'] in ('fresh','legacy-cms'):
            unit=Path('/etc/systemd/system/darshan-single-vm-'+self.site+'.service')
            owned=load_json(read(self.state/'owned-file-deltas.json')) if (self.state/'owned-file-deltas.json').exists() else {}
            if str(unit) in owned and str(unit) not in self._baseline()['files']:
                require(self._files([unit])=={str(unit):owned[str(unit)]},'FOREIGN_RECOVERY_UNIT')
                self.command(['systemctl','disable',unit.name])
            self.publisher.restore_creation(self.site)
            if record['operation']=='legacy-cms':
                for item in self.execution['legacy']['containers']:
                    self._restore_policy(item['id'],item['restart_policy'])
                    if item['status']=='running':self.command(['docker','start',item['id']])
                actual={item['id']:item for item in self._docker()}
                for item in self.execution['legacy']['containers']:require_same(item,actual.get(item['id']))
            self._preserve()
            candidate=[item for item in self._owned(self._docker()) if item['working_dir']==str(self.new/item['role'])]
            require(all(item['restart_policy']['Name']=='no' and
                ((item['role'],item['service']) in STORAGE or item['status']!='running') for item in candidate),
                    'RECOVERY_CANDIDATE_NOT_CONTAINED')
            result={'status':'PASS','step':'RECOVERY','transaction_id':self.intent['transaction_id'],
                'scope':'OWNED_CREATION_METADATA_AND_LEGACY_RUNTIME_RESTORED_NEW_RESOURCES_RETAINED',
                'data_deleted':False,'retained_storage_volume_objects':True,'original_legacy_runtime_verified':record['operation']=='legacy-cms'}
            result['sha256']=canonical_sha256(result);self.write(self.state/'steps/RECOVERY.json',json.dumps(result,sort_keys=True).encode())
            return result
        raise ContractError('MANAGED_COHORT_RECOVERY_REQUIRES_TYPED_RESTORE_AND_FRESH_MEDIA_ACCEPTANCE')

    def _recovery_once(self,name,value):
        path=self.state/name
        if path.exists():require_same(value,load_json(read(path)))
        else:self.write(path,json.dumps(value,sort_keys=True).encode())
        return value

    def _forward_strategy(self):
        name='site/update-forward-recovery.json'
        require(name in self.signed_names,'SIGNED_FORWARD_RECOVERY_STRATEGY_REQUIRED')
        return validate_strategy(load_json(read(self.payload(name))),descriptor=self.descriptor,
            transaction_id=self.intent['transaction_id'],from_release=self.old.name,
            execution_sha256=sha(read(self.package/'site/execution.json')))

    def _object_observe(self,strategy):
        self._object_endpoint_guard()
        require(not self.command(['docker','ps','-aq','--filter','label=com.docker.compose.project=darshan-'+self.site+'-backend',
            '--filter','label=com.docker.compose.oneoff=True']).split(),'UNRESOLVED_BACKEND_ONEOFF_CHILD_NO_OBJECT_BASELINE')
        deadline=strategy['probe_deadline_ms'];deadline_ns=time.monotonic_ns()+deadline*1000000
        output=self._role(self.new,'backend','docker','compose','--env-file','.env.production','-f','docker-compose.yml',
            'run','--rm','--no-deps','-T','api','node','-e',production_object_source(strategy['object_bounds'],deadline_ns),
            _timeout_seconds=deadline/1000)
        terminal=dict(self.last_command_receipt);self._verify_command_receipt(terminal)
        require(len(output.encode())<=4*1024*1024,'PRE_SQL_OBJECT_OBSERVATION_TOO_LARGE')
        value=load_json(output.encode())
        require(isinstance(value,dict) and set(value)=={'status','object_tls','objects'} and value['status']=='PASS' and value['object_tls'] is True,
            'PRE_SQL_TLS_OBJECT_OBSERVATION_REQUIRED')
        validate_objects(value['objects'],strategy['object_bounds']);return value['objects'],terminal

    def _object_endpoint_guard(self):
        backend=[self._environment('backend',root) for root in (self.old,self.new)]
        data=[self._environment('data',root) for root in (self.old,self.new)]
        for key in ('MINIO_ENDPOINT','MINIO_PORT','MINIO_USE_SSL','MINIO_REGION','DATA_PRIVATE_HOST','DATA_BIND_ADDRESS'):
            require(backend[0].get(key) and backend[0].get(key)==backend[1].get(key),'ORIGINAL_OBJECT_ENDPOINT_CHANGED')
        for key in ('DATA_PRIVATE_HOST','DATA_BIND_ADDRESS','MINIO_HOST_PORT','MINIO_REGION','MINIO_VOLUME_NAME'):
            require(data[0].get(key) and data[0].get(key)==data[1].get(key),'ORIGINAL_OBJECT_STORAGE_BINDING_CHANGED')
        old=backend[0];storage=data[0]
        require(old['MINIO_USE_SSL']=='true' and old['MINIO_ENDPOINT']==old['DATA_PRIVATE_HOST']==storage['DATA_PRIVATE_HOST'] and
            old['DATA_BIND_ADDRESS']==storage['DATA_BIND_ADDRESS'] and old['MINIO_PORT']==storage['MINIO_HOST_PORT'] and
            old['MINIO_REGION']==storage['MINIO_REGION'] and storage['MINIO_VOLUME_NAME'] in self.descriptor['volumes'] and
            old['MINIO_PORT'].isdigit() and 0<int(old['MINIO_PORT'])<65536 and
            str(ipaddress.ip_address(storage['DATA_BIND_ADDRESS'])) in
                {address for host in self.descriptor['hosts'] if host['platform']=='linux' for address in host['addresses']},
            'ORIGINAL_DATA_OWNED_TLS_OBJECT_ENDPOINT_REQUIRED')
        for backend_key,data_key in (('MINIO_ACCESS_KEY_FILE','MINIO_ROOT_USER_FILE'),('MINIO_SECRET_KEY_FILE','MINIO_ROOT_PASSWORD_FILE')):
            pins=[]
            for root,be,dt in zip((self.old,self.new),backend,data):
                for role,environment,key in (('backend',be,backend_key),('data',dt,data_key)):
                    selector=environment.get(key,'')
                    require(re.fullmatch(r'/run/secrets/[a-z0-9][a-z0-9_.-]{0,80}',selector),'PROTECTED_OBJECT_CREDENTIAL_SELECTOR_REQUIRED')
                    pins.append(sha(read(root/role/'secrets'/Path(selector).name)))
            require(len(set(pins))==1,'ORIGINAL_OBJECT_CREDENTIAL_IDENTITY_CHANGED')
        rows=[item for item in self._owned(self._docker()) if item['role']=='data' and item['service']=='minio']
        originals=[item for item in self._baseline()['containers'] if item['role']=='data' and item['service']=='minio']
        require(len(rows)==len(originals)==1 and rows[0]['status']=='running' and rows[0]['image_id']==originals[0]['image_id'],
            'ORIGINAL_OBJECT_ENGINE_IDENTITY_REQUIRED')
        mounts=[item for item in originals[0]['mounts'] if item.get('Destination')=='/data' and item.get('Type')=='volume']
        require(len(mounts)==1 and mounts[0].get('Name')==storage['MINIO_VOLUME_NAME'] and
            any(item.get('Destination')=='/data' and item.get('Name')==mounts[0]['Name'] and item.get('Source')==mounts[0]['Source'] and
                item.get('Type')=='volume' and item.get('RW') is mounts[0].get('RW') for item in rows[0]['mounts']),
            'ORIGINAL_OBJECT_VOLUME_IDENTITY_CHANGED')
        actual=json.loads(self.command(['docker','inspect',rows[0]['id']]))
        require(len(actual)==1 and actual[0].get('Id')==rows[0]['id'] and actual[0].get('Image')==rows[0]['image_id'] and
            actual[0].get('HostConfig',{}).get('PortBindings',{}).get('9000/tcp')==
                [{'HostIp':storage['DATA_BIND_ADDRESS'],'HostPort':storage['MINIO_HOST_PORT']}],
            'ORIGINAL_OBJECT_CONTAINER_ENDPOINT_CHANGED')
        volumes=volume_identity(json.loads(self.command(['docker','volume','inspect',mounts[0]['Name']])))
        require_same({'volume_objects':[item for item in self._baseline()['volume_objects'] if item['Name']==mounts[0]['Name']]},
            {'volume_objects':volumes})
        return True

    def _observe_update_objects(self,record):
        require(self.held and record['operation']=='update' and record['database_mutation_started'] is False,
            'PRE_SQL_OBJECT_BASELINE_CANNOT_BE_BACKFILLED')
        strategy=self._forward_strategy();baseline=self._baseline()
        require(complete_digest(baseline)==record['baseline_sha256'],'PRE_SQL_OBJECT_ORIGINAL_BASELINE_CHANGED')
        require_same(baseline['database'],self._database())
        objects,terminal=self._object_observe(strategy)
        require_same(baseline['database'],self._database())
        path=self.state/'update-objects-before-sql.json'
        binding={'schema_version':1,'kind':'PRE_SQL_OBJECT_INVENTORY','transaction_id':self.intent['transaction_id'],
            'baseline_sha256':record['baseline_sha256'],'strategy_sha256':canonical_sha256(strategy),
            'database_fingerprint_sha256':canonical_sha256(baseline['database'])}
        if path.exists():
            value=self._forward_record(path)
            require(all(value.get(key)==item for key,item in binding.items()),'PRE_SQL_OBJECT_BASELINE_BINDING_CHANGED')
            require_objects_preserved(value['objects'],objects)
        else:
            value=dict(binding,objects=objects,command_receipt=terminal);value['sha256']=canonical_sha256(value)
            self._recovery_once(path.name,value)
        return {'object_baseline':{'path':str(path),'sha256':sha(read(path))}}

    def _update_object_baseline(self,record):
        path=self.state/'update-objects-before-sql.json'
        require(path.exists() and 'OBSERVE_OBJECTS' in record['completed_steps'],'PRE_SQL_OBJECT_BASELINE_REQUIRED_NO_BACKFILL')
        receipt=record.get('effect_receipts',{}).get('EXEC_OBSERVE_OBJECTS')
        require(self.verify_step_receipt('OBSERVE_OBJECTS',receipt,record) and
            receipt.get('detail',{}).get('object_baseline')=={'path':str(path),'sha256':sha(read(path))},'PRE_SQL_OBJECT_STEP_RECEIPT_CHANGED')
        value=self._forward_record(path);strategy=self._forward_strategy()
        require(value.get('schema_version')==1 and value.get('kind')=='PRE_SQL_OBJECT_INVENTORY' and
            value.get('transaction_id')==self.intent['transaction_id'] and value.get('baseline_sha256')==record['baseline_sha256'] and
            value.get('strategy_sha256')==canonical_sha256(strategy) and
            value.get('database_fingerprint_sha256')==canonical_sha256(self._baseline()['database']),'PRE_SQL_OBJECT_BASELINE_BINDING_CHANGED')
        validate_objects(value['objects'],strategy['object_bounds']);self._verify_command_receipt(value['command_receipt'])
        return value

    def _verify_upgrade_terminal(self):
        value=load_json(read(self.state/'update-upgrade-terminal.json'));receipt=value.get('command_receipt')
        require(value.get('schema_version')==1 and value.get('transaction_id')==self.intent['transaction_id'] and
            value.get('execution_sha256')==sha(read(self.package/'site/execution.json')) and
            value.get('upgrade_sha256')==sha(read(self.new/'backend/upgrade.sh')),'UPGRADE_TERMINAL_BINDING_CHANGED')
        require(isinstance(receipt,dict) and set(receipt)=={'path','sha256'},'UPGRADE_TERMINAL_RECEIPT_REQUIRED')
        path=Path(receipt['path']);relative=path.relative_to(self.state)
        require(len(relative.parts)==3 and relative.parts[0]=='commands' and relative.parts[2]=='result.json' and
            re.fullmatch('[a-f0-9]{32}',relative.parts[1]) and sha(read(path))==receipt['sha256'],'UPGRADE_TERMINAL_RECEIPT_CHANGED')
        result=load_json(read(path));intent=load_json(read(path.parent/'intent.json'))
        expected=['bash','-c','cd "$1"; shift; exec "$@"','deployment-role',str(self.new/'backend'),'./upgrade.sh']
        require(intent.get('argv')==expected and type(result.get('exit')) is int and result['exit']>=0 and not result.get('timed_out') and
            file_sha(path.parent/'stdout',0)==result.get('stdout_sha256') and file_sha(path.parent/'stderr',0)==result.get('stderr_sha256'),
            'UPGRADE_CHILD_TERMINATION_NOT_PROVEN')
        process=load_json(read(path.parent/'process.json'));session=process.get('pid')
        require(type(session) is int and session>0,'UPGRADE_PROCESS_IDENTITY_REQUIRED')
        for candidate in Path('/proc').glob('[0-9]*/stat'):
            try:fields=candidate.read_text().rsplit(')',1)[1].split()
            except FileNotFoundError:continue
            require(len(fields)>3 and int(fields[3])!=session,'UPGRADE_PROCESS_SESSION_STILL_ALIVE')
        return value

    def _forward_observe(self,strategy):
        self._object_endpoint_guard()
        # --rm migration children must have actually gone away. A disconnected
        # Docker CLI plus a live one-off container is an uncertain SQL outcome.
        pending=self.command(['docker','ps','-aq','--filter','label=com.docker.compose.project=darshan-'+self.site+'-backend',
            '--filter','label=com.docker.compose.oneoff=True']).split()
        require(not pending,'UNRESOLVED_BACKEND_ONEOFF_CHILD_NO_FORWARD_RECOVERY')
        for directory in (self.state/'commands').iterdir():
            require(directory.is_dir() and (directory/'result.json').is_file(),'UNRESOLVED_COMMAND_CHILD_NO_FORWARD_RECOVERY')
        deadline=strategy['probe_deadline_ms'];deadline_ns=time.monotonic_ns()+deadline*1000000
        output=self._role(self.new,'backend','docker','compose','--env-file','.env.production','-f','docker-compose.yml',
            'run','--rm','--no-deps','-T','api','node','-e',production_probe_source(strategy['object_bounds'],
                {'site':self.site,'release':self.new.name,'role_manifest_sha256':sha(read(self.new/'backend/ROLE_MANIFEST.sha256'))},deadline_ns),
            _timeout_seconds=deadline/1000)
        require(len(output.encode())<=4*1024*1024,'FORWARD_OBSERVATION_TOO_LARGE')
        value=load_json(output.encode());original=self._baseline()['database']['database']
        validate_observation(value,strategy,{key:original[key] for key in ('name','oid','owner')})
        actual=validate_and_fingerprint(value.pop('complete_catalog_raw'),expected_database=original['name'],expected_owner=original['owner'],expected_oid=original['oid'])
        validate_complete_fingerprint(actual,strategy,self._baseline()['database'],value['migration_plan'])
        value['complete_database_fingerprint']=actual
        return value

    def _forward_steps(self):
        steps=ReplacementTransaction.EXECUTION_STEPS['update']
        return ('CONFIRM_MIGRATIONS','BACKEND_START')+steps[steps.index('UPGRADE_BACKEND')+1:]

    def _forward_record(self,path):
        value=load_json(read(path));body=dict(value);digest=body.pop('sha256',None)
        require(digest==canonical_sha256(body),'FORWARD_DURABLE_RECORD_CHECKSUM_CHANGED')
        return value

    def _forward_recovery_progress(self,record):
        initial=self.state/'forward-recovery-admitted.json'
        if not initial.exists():
            pending=self.state/'forward-recovery-read-only.intent.json'
            if not pending.exists():return None
            value=load_json(read(pending));strategy=self._forward_strategy();self._verify_upgrade_terminal()
            self._update_object_baseline(record)
            require(value.get('transaction_id')==self.intent['transaction_id'] and value.get('baseline_sha256')==record['baseline_sha256'] and
                value.get('strategy_sha256')==canonical_sha256(strategy) and
                value.get('upgrade_terminal_sha256')==sha(read(self.state/'update-upgrade-terminal.json')),
                'FORWARD_READ_ONLY_ADMISSION_BINDING_CHANGED')
            require(not any(self.state.glob('forward-*.intent.json')) or
                list(self.state.glob('forward-*.intent.json'))==[pending],'FORWARD_EFFECT_INTENT_PREVENTS_READ_ONLY_RETRY')
            return {'schema_version':1,'kind':'FORWARD_READ_ONLY_ADMISSION_RETRY','transaction_id':self.intent['transaction_id'],
                'baseline_sha256':record['baseline_sha256'],'read_only_intent_sha256':sha(read(pending))}
        value=self._forward_record(initial);strategy=self._forward_strategy();self._verify_upgrade_terminal();self._update_object_baseline(record)
        require(value.get('transaction_id')==self.intent['transaction_id'] and value.get('baseline_sha256')==record['baseline_sha256'] and
            value.get('strategy_sha256')==canonical_sha256(strategy),'FORWARD_RECOVERY_ADMISSION_CHANGED')
        hashes={initial.name:sha(read(initial))};commands=[]
        for step in self._forward_steps():
            start=self.state/('forward-'+step+'.intent.json');end=self.state/('forward-'+step+'.receipt.json')
            if start.exists() and not end.exists():return None
            if end.exists():
                require(start.exists(),'FORWARD_RECEIPT_WITHOUT_INTENT')
                done=self._forward_record(end);require(done.get('binding')==value['binding'] and done.get('step')==step,
                    'FORWARD_RECOVERY_STEP_BINDING_CHANGED')
                for command in done['command_receipts']:self._verify_command_receipt(command);commands.append(command)
                hashes[start.name]=sha(read(start));hashes[end.name]=sha(read(end))
        return {'schema_version':1,'kind':'APPROVED_NEW_RELEASE_FORWARD_CONTINUATION','transaction_id':self.intent['transaction_id'],
            'baseline_sha256':record['baseline_sha256'],'receipt_sha256':hashes,'completed_commands':commands}

    def _recover_update_forward(self,record):
        require(self.held and record['operation']=='update' and record['database_mutation_started'],'UPDATE_FORWARD_RECOVERY_ONLY')
        strategy=self._forward_strategy();attempt=self._verify_upgrade_terminal()
        object_baseline=self._update_object_baseline(record)
        metadata=self.publisher.status(self.site)
        require(metadata['phase'] in ('PREPARED','PUBLISHING','COMMITTED') and
            (metadata['fenced'] is True or metadata['phase']=='COMMITTED'),'FORWARD_EXISTING_MAINTENANCE_FENCE_REQUIRED')
        origin=record.get('recovery_origin_last_effect')
        require(origin and origin!='EXEC_RECOVERY','ORIGINAL_UPDATE_EFFECT_IDENTITY_REQUIRED')
        steps=ReplacementTransaction.EXECUTION_STEPS['update'];upgrade=steps.index('UPGRADE_BACKEND')
        require(all(step in record['completed_steps'] for step in steps[:upgrade]),'PRE_UPGRADE_EFFECT_RECEIPTS_REQUIRED')
        require(all(self.verify_step_receipt(step,record.get('effect_receipts',{}).get('EXEC_'+step),record)
            for step in steps[:upgrade]),'PRE_UPGRADE_EFFECT_RECEIPTS_CHANGED')
        require(origin in {'EXEC_'+step for step in steps[upgrade:]+('FINALIZE_SERVICE',)},'FORWARD_RECOVERY_ORIGIN_REFUSED')
        # An uncertain later start/stop is never replayed merely because the
        # migration ledger is complete. Only the terminal upgrade gets the
        # explicit read-only reconciliation provided by this strategy.
        origin_step=origin[5:]
        if origin_step!='UPGRADE_BACKEND':
            path=self.state/'steps'/(origin_step+'.json')
            require(path.exists() and self.verify_step_receipt(origin_step,load_json(read(path)),record),
                'UNCERTAIN_POST_UPGRADE_EFFECT_NO_FORWARD_REPLAY')
        initial=self.state/'forward-recovery-admitted.json'
        if not initial.exists():
            latest=attempt
            for step in steps[upgrade:]+('FINALIZE_SERVICE',):
                path=self.state/'steps'/(step+'.json')
                if path.exists():
                    candidate=load_json(read(path));require(self.verify_step_receipt(step,candidate,record),'FORWARD_ORIGINAL_STEP_RECEIPT_CHANGED')
                    latest=candidate
            self._forward_preserve_receipt(latest)
            binding={'schema_version':1,'transaction_id':self.intent['transaction_id'],'baseline_sha256':record['baseline_sha256'],
                'strategy_sha256':canonical_sha256(strategy),'upgrade_terminal_sha256':sha(read(self.state/'update-upgrade-terminal.json'))}
            self._recovery_once('forward-recovery-read-only.intent.json',binding)
            self._preflight_image_references()
            observed=self._forward_observe(strategy)
            require_objects_preserved(object_baseline['objects'],observed['objects'])
            admitted=dict(binding,binding=binding,observation=observed,post_owned_containers=self._owned(self._docker()),
                post_owned_authority=self._authority_snapshot(),post_authority_outbox=self._outbox_snapshot())
            admitted['sha256']=canonical_sha256(admitted)
            self._recovery_once(initial.name,admitted)
        admitted=self._forward_record(initial);binding=admitted['binding']
        require_objects_preserved(object_baseline['objects'],admitted['observation']['objects'])
        require(admitted.get('strategy_sha256')==canonical_sha256(strategy) and
            admitted.get('baseline_sha256')==record['baseline_sha256'] and admitted.get('transaction_id')==self.intent['transaction_id'] and
            admitted.get('upgrade_terminal_sha256')==sha(read(self.state/'update-upgrade-terminal.json')) and
            binding=={key:admitted[key] for key in ('schema_version','transaction_id','baseline_sha256','strategy_sha256','upgrade_terminal_sha256')},
            'FORWARD_RECOVERY_ADMISSION_CHANGED')
        previous=admitted
        self._recovery('before-interruption','recover')
        for step in self._forward_steps():
            start=self.state/('forward-'+step+'.intent.json');end=self.state/('forward-'+step+'.receipt.json')
            require(not start.exists() or end.exists(),'UNCERTAIN_FORWARD_EFFECT_NO_REPLAY:'+step)
            if end.exists():
                done=self._forward_record(end);require(done.get('binding')==binding and done.get('step')==step,'FORWARD_RECOVERY_STEP_BINDING_CHANGED')
                for command in done['command_receipts']:self._verify_command_receipt(command)
                previous=done;continue
            self._forward_preserve_receipt(previous)
            metadata=self.publisher.status(self.site)
            require(metadata['phase'] in ('PREPARED','PUBLISHING','COMMITTED') and
                (metadata['fenced'] is True or metadata['phase']=='COMMITTED'),'FORWARD_EXISTING_MAINTENANCE_FENCE_REQUIRED')
            observed=self._forward_observe(strategy);require_objects_preserved(admitted['observation']['objects'],observed['objects'])
            self._recovery('before-mutation','recover')
            self._recovery_once(start.name,{'binding':binding,'step':step})
            before=set((self.state/'commands').iterdir())
            path=self.state/'steps'/(step+'.json')
            if step=='CONFIRM_MIGRATIONS':
                if observed['deployment_run']['last_step']=='MAINTENANCE_STARTED':
                    self._role(self.new,'backend','./deployment-state.sh','mark','MIGRATIONS_APPLIED')
            elif step=='BACKEND_START':
                backend=[item for item in self._owned(self._docker()) if item['role']=='backend']
                configured=json.loads(self._role(self.new,'backend','docker','compose','--env-file','.env.production','-f','docker-compose.yml','config','--format','json'))
                complete=({item['service'] for item in backend}==set(configured['services']) and
                    all(item['working_dir']==str(self.new/'backend') and item['status']=='running' for item in backend))
                if not complete:
                    require(not (self.state/'steps/START_MEDIA.json').exists(),'FORWARD_LIVE_BACKEND_RESTART_NOT_ADMITTED')
                    self._role(self.new,'backend','./start.sh')
                self._role(self.new,'backend','./health-check.sh')
                if observed['deployment_run']['status']=='RUNNING':
                    self._role(self.new,'backend','./deployment-state.sh','mark','BACKEND_READY','--complete')
            elif path.exists():require(self.verify_step_receipt(step,load_json(read(path)),record),'FORWARD_ORIGINAL_STEP_RECEIPT_CHANGED')
            else:self.execute_step(step,record)
            observed=self._forward_observe(strategy);require_objects_preserved(admitted['observation']['objects'],observed['objects'])
            commands=[]
            for directory in sorted(set((self.state/'commands').iterdir())-before):
                terminal={'path':str(directory/'result.json'),'sha256':sha(read(directory/'result.json'))}
                self._verify_command_receipt(terminal);commands.append(terminal)
            previous={'binding':binding,'step':step,'command_receipts':commands,'observation':observed,
                'post_owned_containers':self._owned(self._docker()),'post_owned_authority':self._authority_snapshot(),
                'post_authority_outbox':self._outbox_snapshot()}
            previous['sha256']=canonical_sha256(previous)
            self._recovery_once(end.name,previous)
        self._forward_preserve_receipt(previous);health=self._health();media=self._media_binding()
        require(media['release']==self.new.name and media['managed_instance_id']!=self._baseline()['media_binding']['managed_instance_id'],
            'FORWARD_FRESH_NEW_RELEASE_MEDIA_REQUIRED')
        result={'status':'PASS','step':'RECOVERY','transaction_id':self.intent['transaction_id'],'data_deleted':False,
            'scope':'APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION','strategy_sha256':canonical_sha256(strategy),
            'release':self.new.name,'job_storage_preserved':True,'managed_media_instance':media['managed_instance_id'],
            'migration_replayed':False,'database_restored':False,'object_restore_or_delete_performed':False,
            'detail':health,'preserved_object_inventory_sha256':canonical_sha256(admitted['observation']['objects']),
            'pre_sql_object_inventory_sha256':canonical_sha256(object_baseline['objects']),
            'post_owned_containers':self._owned(self._docker()),'post_owned_authority':self._authority_snapshot(),
            'post_authority_outbox':self._outbox_snapshot(),'actual_job_execution_acceptance':'NOT RUN','desktop_playback':'NOT RUN'}
        result['sha256']=canonical_sha256(result);self.write(self.state/'steps/RECOVERY.json',json.dumps(result,sort_keys=True).encode());return result

    def _forward_preserve_receipt(self,value):
        self._preserve()
        require_same({'containers':value['post_owned_containers']},{'containers':self._owned(self._docker())})
        require_same(value['post_owned_authority'],self._authority_snapshot());self._preserve_outbox(value['post_authority_outbox'])

    def needs_recovery_finalization(self,receipt,record):
        return receipt.get('scope')=='APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION' and record['operation']=='update'

    def _forward_service_readback(self):
        unit=Path('/etc/systemd/system')/('darshan-single-vm-'+self.site+'.service')
        manager='/opt/darshan/single-vm/'+self.site+'/manage-single-vm.sh'
        value=dict(line.split('=',1) for line in self.command(['systemctl','show',unit.name,'-p','FragmentPath','-p','ExecStart',
            '-p','ExecStop','-p','DropInPaths','-p','ActiveState','-p','UnitFileState']).splitlines() if '=' in line)
        require(value.get('FragmentPath')==str(unit) and value.get('ActiveState')=='active' and value.get('UnitFileState')=='enabled' and
            all(value.get(field,'').count('path=')==1 and 'path='+manager+' ' in value[field] and
                'argv[]='+manager+' '+action+' ' in value[field] for field,action in (('ExecStart','start'),('ExecStop','stop'))),
            'FORWARD_EFFECTIVE_ENABLED_ACTIVE_UNIT_REQUIRED')
        lines=read(unit).decode().splitlines()
        require('ExecStart='+manager+' start' in lines and 'ExecStop='+manager+' stop' in lines,'FORWARD_UNIT_MANAGER_BINDING_CHANGED')
        fence='/var/lib/darshan/single-vm/'+self.site+'/update-maintenance.json'
        expected=('[Service]\nExecStartPre=/usr/bin/test ! -e '+fence+'\nExecStartPre=/usr/bin/test ! -L '+fence+'\n').encode()
        names=shlex.split(value.get('DropInPaths',''));required={str(unit.with_name(unit.name+'.d')/'90-deployment.conf')}
        old_guard=str(unit.with_name(unit.name+'.d')/'50-darshan-update-fence.conf')
        if old_guard in self._baseline().get('files',{}):required.add(old_guard)
        require(len(names)==len(set(names)) and required<=set(names),'FORWARD_EFFECTIVE_MAINTENANCE_GUARD_REQUIRED')
        for name in names:
            path=Path(name)
            require(path.parent==unit.with_name(unit.name+'.d') and path.name in ('90-deployment.conf','50-darshan-update-fence.conf') and
                read(path)==expected,'FORWARD_UNRECOGNIZED_UNIT_DROPIN')
        metadata=self.publisher.status(self.site)
        require(metadata['phase']=='COMMITTED' and not metadata['fenced'] and
            all(metadata['actual_sha256'][key]==item['new_sha256'] and self.publisher._read(self.publisher.targets[key])[1]==item['new_mode']
                for key,item in metadata['files'].items()),'FORWARD_FINAL_METADATA_REQUIRED')
        return {'effective_unit':value,'unit_sha256':sha(read(unit)),
            'manager_sha256':sha(read(Path(manager))),'active_release':read(Path('/var/lib/darshan/single-vm')/self.site/'release').decode().strip()}

    def finalize_recovered_execution(self,receipt,record):
        require(not self.held and self.needs_recovery_finalization(receipt,record),'FORWARD_FINALIZATION_OUTSIDE_GLOBAL_LOCK_REQUIRED')
        end=self.state/'steps/RECOVERY_FINALIZE.json'
        if end.exists():return load_json(read(end))
        intent=self.state/'forward-service-finalization.intent.json';service=self.state/'steps/FINALIZE_SERVICE.json'
        require(not intent.exists() or service.exists(),'UNCERTAIN_FORWARD_SERVICE_START_NO_REPLAY')
        if not intent.exists():
            with self.global_lock():
                self._forward_preserve_receipt(receipt)
                self._recovery('before-interruption','recover');self._recovery('before-mutation','recover')
            self._recovery_once(intent.name,{'transaction_id':self.intent['transaction_id'],'recovery_receipt_sha256':receipt['sha256']})
        if service.exists():require(self.verify_step_receipt('FINALIZE_SERVICE',load_json(read(service)),record),'FORWARD_SERVICE_RECEIPT_CHANGED')
        else:self.execute_step('FINALIZE_SERVICE',record)
        with self.global_lock():
            service_receipt=load_json(read(service));self._forward_preserve_receipt(service_receipt)
            health=self._health();require_same(receipt['detail']['database_fingerprint'],health['database_fingerprint'])
            observation=self._forward_observe(self._forward_strategy());admitted=self._forward_record(self.state/'forward-recovery-admitted.json')
            require_objects_preserved(self._update_object_baseline(record)['objects'],observation['objects'])
            require_objects_preserved(admitted['observation']['objects'],observation['objects'])
            require_same(receipt['detail']['database_fingerprint'],observation['complete_database_fingerprint'])
            media=self._media_binding();require(media['managed_instance_id']==receipt['managed_media_instance'],'FORWARD_FINALIZATION_MEDIA_IDENTITY_CHANGED')
            result={'status':'PASS','step':'RECOVERY_FINALIZE','transaction_id':self.intent['transaction_id'],
                'recovery_receipt_sha256':receipt['sha256'],'service_receipt_sha256':sha(read(service)),
                'post_service_object_inventory_sha256':canonical_sha256(observation['objects']),
                'service':self._forward_service_readback(),'post_owned_containers':self._owned(self._docker()),
                'post_owned_authority':self._authority_snapshot(),'post_authority_outbox':self._outbox_snapshot()}
            require(result['service']['active_release']==self.new.name,'FORWARD_FINAL_ACTIVE_RELEASE_CHANGED')
            result['sha256']=canonical_sha256(result);self.write(end,json.dumps(result,sort_keys=True).encode());return result

    def verify_recovery_finalization(self,receipt,record):
        try:
            require(self.verify_step_receipt('RECOVERY_FINALIZE',receipt,record),'FORWARD_FINALIZATION_RECEIPT_CHANGED')
            recovery=record.get('recovery_receipt') or record['effect_receipts']['EXEC_RECOVERY']
            require(receipt['recovery_receipt_sha256']==recovery['sha256'] and
                receipt['service_receipt_sha256']==sha(read(self.state/'steps/FINALIZE_SERVICE.json')),'FORWARD_FINALIZATION_BINDING_CHANGED')
            with (self.global_lock() if not self.held else nullcontext()):
                self._forward_preserve_receipt(receipt)
                require_same(receipt['service'],self._forward_service_readback())
                observation=self._forward_observe(self._forward_strategy());admitted=self._forward_record(self.state/'forward-recovery-admitted.json')
                require_objects_preserved(self._update_object_baseline(record)['objects'],observation['objects'])
                require_objects_preserved(admitted['observation']['objects'],observation['objects'])
                require_same(recovery['detail']['database_fingerprint'],observation['complete_database_fingerprint'])
            return True
        except (ContractError,OSError,ValueError,TypeError,KeyError):return False

    def _recover_reset(self,record):
        require(self.held,'GLOBAL_LOCK_REQUIRED')
        self._recovery('before-interruption','recover');self._recovery('before-mutation','recover')
        split=load_json(read(self.state/'database-split.json'));original=self._baseline()['database'];owner=original['database']['owner']
        binding={'schema_version':1,'transaction_id':self.intent['transaction_id'],'split':split,'baseline_sha256':record['baseline_sha256']}
        sql_started=self.state/'reset-inverse.started.json';sql_done=self.state/'reset-inverse.sql-receipt.json'
        old_started=self.state/'reset-old-start.intent.json';old_done=self.state/'reset-old-cohort.receipt.json'
        require(not (old_started.exists() and not old_done.exists()),'ORIGINAL_ROLE_START_OUTCOME_UNKNOWN_NO_REPLAY')
        require(not (sql_started.exists() and not sql_done.exists()),'RESET_INVERSE_OUTCOME_UNKNOWN_NO_SQL_REPLAY')
        require(not ((self.state/'reset-cache-clear.intent.json').exists() and not (self.state/'reset-cache-clear.receipt.json').exists()),
                'CACHE_CLEAR_OUTCOME_UNKNOWN_NO_ACTIVATION')
        require(not ((self.state/'reset-cache-restore.intent.json').exists() and not (self.state/'reset-cache-restored.partial.json').exists()),
                'CACHE_RESTORE_OUTCOME_UNKNOWN_NO_ACTIVATION')
        metadata=self.publisher.status(self.site)
        if metadata['phase']=='COMMITTED':
            guard=Path('/etc/systemd/system')/('darshan-single-vm-'+self.site+'.service.d/90-deployment.conf')
            self.publisher.arm_replacement_recovery(self.site,bootstrap_guard_verified=True,receipt_sha256=sha(read(guard)))
        else:require(metadata['fenced'] is True or metadata['phase']=='REPLACEMENT_RESTORED','RESET_RECOVERY_FENCE_REQUIRED')
        if not old_done.exists():self._quiesce(self.new)
        module,contract,url=self._cache_inputs(restore=True)
        failed_path=self.state/'valkey-failed-candidate.receipt.json'
        if failed_path.exists():
            failed=load_json(read(failed_path))
            require(file_sha(self.state/'valkey-failed-candidate.v1.json',0)==failed.get('snapshot_sha256'),'RETAINED_FAILED_CACHE_SNAPSHOT_CHANGED')
        else:
            failed=module.snapshot_application_cache(contract,url,self.state/'valkey-failed-candidate.v1.json')
            require(failed.get('status')=='PASS' and re.fullmatch('[a-f0-9]{64}',failed.get('snapshot_sha256','')),'FAILED_CACHE_RETENTION_REQUIRED')
            self._recovery_once(failed_path.name,failed)
        if not sql_done.exists():
            self._verify_database_pair(split['retired_database'],split['old_oid'],False,split['new_database'],split['new_oid'],True,owner)
            self.publisher.bind_replacement_databases(self.site,dict(status='PASS',**split))
            self._recovery_once(sql_started.name,binding)
            source=read(SOURCE_ROOT/'scripts/single-vm/restore-retired-application-database.sql').decode()
            require(re.fullmatch('[a-z_][a-z0-9_]{0,62}',owner),'TYPED_ORIGINAL_OWNER_REQUIRED')
            prefix=''.join('\\set '+key+' '+str(value)+'\n' for key,value in {'app_db':split['new_database'],'retired_db':split['retired_database'],
                'failed_db':split['failed_database'],'expected_old_oid':split['old_oid'],'expected_new_oid':split['new_oid'],'expected_owner':owner}.items())
            output=self._pg(prefix+source,'postgres')
            rows=[json.loads(line) for line in output.splitlines() if line.startswith('{')]
            require(len(rows)==1 and rows[0].get('status')=='PASS','RESET_INVERSE_SQL_TERMINAL_RECEIPT_REQUIRED')
            terminal=dict(self.last_command_receipt);self._verify_command_receipt(terminal,sha((prefix+source).encode()))
            sql=self._recovery_once(sql_done.name,dict(binding,kind='RESET_INVERSE_SQL_TERMINAL_SUCCESS',sql_receipt=rows[0],
                command_receipt=terminal,sql_input_sha256=sha((prefix+source).encode()),sql_output_sha256=sha(output.encode())))
        else:
            sql=load_json(read(sql_done));require(all(sql.get(key)==value for key,value in binding.items()),'RESET_INVERSE_RECEIPT_BINDING_CHANGED')
        require_same(original,self._database())
        self._verify_database_pair(split['new_database'],split['old_oid'],True,split['failed_database'],split['new_oid'],False,owner)
        self._recovery_once('reset-inverse.partial.json',dict(binding,sql_receipt=sql,database_fingerprint=original,failed_cache=failed))
        backup=load_json(read(self.state/'valkey-before-reset.receipt.json'))
        require(record['effect_receipts']['EXEC_BACKUP_CACHE']['detail']['cache_snapshot']==backup,'ORIGINAL_CACHE_SNAPSHOT_RECEIPT_CHANGED')
        cache_done=self.state/'reset-cache-restored.partial.json';clear=self.state/'reset-cache-clear.intent.json'
        if not old_done.exists():
            if not clear.exists():
                self._recovery_once(clear.name,binding);result=module.reset_application_cache(contract,url)
                require(result.get('status')=='PASS' and result.get('after_keys')==0,'SCOPED_RECOVERY_CACHE_CLEAR_REQUIRED')
                self._recovery_once('reset-cache-clear.receipt.json',result)
            restore_intent=self.state/'reset-cache-restore.intent.json'
            require(not restore_intent.exists() or cache_done.exists(),'CACHE_RESTORE_OUTCOME_UNKNOWN_NO_ACTIVATION')
            self._recovery_once(restore_intent.name,binding)
            restored=module.restore_application_cache(contract,url,self.state/'valkey-before-reset.v1.json',backup['snapshot_sha256'])
            require(restored.get('status')=='PASS' and restored.get('logical_contents_verified') is True and
                restored.get('absolute_expiry_verified') is True,'ORIGINAL_SCOPED_CACHE_RESTORE_REQUIRED')
            if not cache_done.exists():self.write(cache_done,json.dumps(restored,sort_keys=True).encode())
        restored=load_json(read(cache_done))
        require(restored.get('snapshot_sha256')==backup['snapshot_sha256'] and restored.get('logical_contents_verified') is True and
            restored.get('absolute_expiry_verified') is True,'RESTORED_CACHE_RECEIPT_CHANGED')
        cohort,current=self._restore_original_cohort(binding,'reset',original)
        proof=canonical_sha256({'sql':sql,'cache':restored,'cohort':cohort})
        typed={'kind':'FRESH_REPLACEMENT_RECOVERY','transaction_id':self.intent['transaction_id'],'site':self.site,'restored_release':self.old.name,
            'old_database_was_migrated':False,'old_cohort_health':'PASS','original_database_oid':split['old_oid'],
            'retained_failed_database_oid':split['new_oid'],'restoration_proof_sha256':proof}
        self.publisher.restore_after_replacement_recovery(self.site,typed)
        self._restore_original_policies(current)
        result={'status':'PASS','step':'RECOVERY','transaction_id':self.intent['transaction_id'],'data_deleted':False,
            'scope':'ORIGINAL_UNTOUCHED_DATABASE_SCOPED_CACHE_AND_FRESH_MEDIA_COHORT_RECOVERY','restoration_proof_sha256':proof,
            'original_database_oid':split['old_oid'],'retained_failed_database_oid':split['new_oid'],'cache_snapshot_sha256':backup['snapshot_sha256'],
            'managed_media_instance':cohort['media_binding']['managed_instance_id'],'post_owned_containers':self._owned(self._docker()),
            'post_owned_authority':self._authority_snapshot(),'post_authority_outbox':self._outbox_snapshot(),
            'job_storage_preserved':True,'actual_job_execution_acceptance':'NOT RUN','desktop_playback':'NOT RUN'}
        result['sha256']=canonical_sha256(result);self.write(self.state/'steps/RECOVERY.json',json.dumps(result,sort_keys=True).encode())
        return result

    def _restore_original_cohort(self,binding,prefix,original):
        old_started=self.state/(prefix+'-old-start.intent.json');old_done=self.state/(prefix+'-old-cohort.receipt.json')
        require(not old_started.exists() or old_done.exists(),'ORIGINAL_ROLE_START_OUTCOME_UNKNOWN_NO_REPLAY')
        if not old_done.exists():
            self._recovery_once(old_started.name,binding)
            before_commands=set((self.state/'commands').iterdir()) if (self.state/'commands').exists() else set()
            for role in ROLES:self._role(self.old,role,'./prepare-host.sh')
            for role in ('data','valkey','backend','cms'):self._rollback_entry(role,'start.sh')
            self._rollback_entry('media','start.sh');self._rollback_entry('backend','live-runtime.sh','enable');self._rollback_entry('observability','start.sh')
            health=self._health(self.old);media=self._media_binding()
            require(media['managed_instance_id']!=self._baseline()['media_binding']['managed_instance_id'] and media['release']==self.old.name,
                'FRESH_ORIGINAL_COHORT_MEDIA_INSTANCE_REQUIRED')
            commands=[]
            after_commands=set((self.state/'commands').iterdir()) if (self.state/'commands').exists() else set()
            for directory in sorted(after_commands-before_commands):
                terminal={'path':str(directory/'result.json'),'sha256':sha(read(directory/'result.json'))}
                self._verify_command_receipt(terminal);commands.append(terminal)
            cohort=self._recovery_once(old_done.name,dict(binding,health=health,media_binding=media,containers=self._owned(self._docker()),command_receipts=commands))
        else:
            cohort=load_json(read(old_done))
            require(all(cohort.get(key)==value for key,value in binding.items()),'ORIGINAL_COHORT_RECOVERY_BINDING_CHANGED')
        health=self._health(self.old);require_same(original,health['database_fingerprint'])
        require(self._media_binding()==cohort['media_binding'] and cohort['media_binding']['managed_instance_id']!=self._baseline()['media_binding']['managed_instance_id'],
                'RESTORED_MEDIA_INSTANCE_RECEIPT_CHANGED')
        current=self._owned(self._docker())
        strip=lambda rows:[{key:value for key,value in row.items() if key!='restart_policy'} for row in rows]
        require_same({'containers':strip(cohort['containers'])},{'containers':strip(current)})
        require(all(row.get('live_runtime_enabled') is True for row in current if row['role']=='backend' and row['service'] in ('api','worker')),
                'ORIGINAL_BACKEND_LIVE_REACTIVATION_REQUIRED')
        return cohort,current

    def _restore_original_policies(self,current):
        policies={(item['role'],item['service']):item['restart_policy'] for item in self._baseline()['containers']}
        for item in current:
            policy={'Name':'no','MaximumRetryCount':0} if (item['role'],item['service'])==('media','media') else policies[(item['role'],item['service'])]
            self._restore_policy(item['id'],policy)

    def _pre_sql_recovery_progress(self,record):
        gates=(('pre-sql-quiesce.intent.json','pre-sql-quiesce.receipt.json'),('pre-sql-old-start.intent.json','pre-sql-old-cohort.receipt.json'))
        if any((self.state/start).exists() and not (self.state/end).exists() for start,end in gates):return None
        names=('pre-sql-quiesce.intent.json','pre-sql-quiesce.receipt.json','pre-sql-old-start.intent.json','pre-sql-old-cohort.receipt.json')
        if not (self.state/names[1]).exists():return None
        hashes={name:sha(read(self.state/name)) for name in names if (self.state/name).exists()};commands=[]
        for name in ('pre-sql-quiesce.receipt.json','pre-sql-old-cohort.receipt.json'):
            if name not in hashes:continue
            receipt=load_json(read(self.state/name))
            require(receipt.get('transaction_id')==self.intent['transaction_id'] and receipt.get('baseline_sha256')==record['baseline_sha256'] and
                receipt.get('operation')==record['operation'],'PRE_SQL_RECOVERY_BINDING_CHANGED')
            for command in receipt['command_receipts']:self._verify_command_receipt(command);commands.append(command)
        return {'schema_version':1,'kind':'PRE_SQL_MANAGED_RECOVERY_CONTINUATION','transaction_id':self.intent['transaction_id'],
            'operation':record['operation'],'baseline_sha256':record['baseline_sha256'],'receipt_sha256':hashes,'completed_commands':commands}

    def _recover_before_sql(self,record):
        require(self.held and record['database_mutation_started'] is False,'PRE_SQL_RECOVERY_ONLY')
        original=self._baseline()['database'];require_same(original,self._database())
        binding={'schema_version':1,'kind':'PRE_SQL_MANAGED_RECOVERY','transaction_id':self.intent['transaction_id'],
            'operation':record['operation'],'baseline_sha256':record['baseline_sha256']}
        quiesce=self.state/'pre-sql-quiesce.intent.json';quiesced=self.state/'pre-sql-quiesce.receipt.json'
        require(not quiesce.exists() or quiesced.exists(),'ORIGINAL_QUIESCENCE_OUTCOME_UNKNOWN_NO_REPLAY')
        metadata=self.publisher.status(self.site)
        if metadata['phase'] in ('RESTORING','RESTORED'):
            require(quiesced.exists() and (self.state/'pre-sql-old-cohort.receipt.json').exists(),'PRE_SQL_RESTORATION_RECEIPTS_REQUIRED')
        if metadata['phase']=='PREPARED' and not metadata['fenced']:
            fence='/var/lib/darshan/single-vm/'+self.site+'/update-maintenance.json'
            guard=('[Service]\nExecStartPre=/usr/bin/test ! -e '+fence+'\nExecStartPre=/usr/bin/test ! -L '+fence+'\n').encode()
            self._guard(Path('/etc/systemd/system')/('darshan-single-vm-'+self.site+'.service.d/90-deployment.conf'),guard)
            self.command(['systemctl','daemon-reload'])
            self.publisher.arm_fence(self.site,read(self.payload(self.execution['manager'])),bootstrap_guard_verified=True,
                bootstrap_guard_receipt_sha256=sha(guard))
        else:require(metadata['phase'] in ('PREPARED','RESTORING','RESTORED'),'PRE_SQL_METADATA_PHASE_REQUIRED')
        if not quiesced.exists():
            self._recovery_once(quiesce.name,binding)
            before=set((self.state/'commands').iterdir()) if (self.state/'commands').exists() else set()
            self._quiesce(self.new);self._quiesce(self.old);commands=[]
            after=set((self.state/'commands').iterdir()) if (self.state/'commands').exists() else set()
            for directory in sorted(after-before):
                command={'path':str(directory/'result.json'),'sha256':sha(read(directory/'result.json'))}
                self._verify_command_receipt(command);commands.append(command)
            self._recovery_once(quiesced.name,dict(binding,command_receipts=commands))
        require_same(original,self._database())
        cohort,current=self._restore_original_cohort(binding,'pre-sql',original)
        self.publisher.restore_before_migration(self.site,False);self._restore_original_policies(current)
        result={'status':'PASS','step':'RECOVERY','transaction_id':self.intent['transaction_id'],'data_deleted':False,
            'scope':'PRE_SQL_ORIGINAL_DATABASE_CACHE_UNCHANGED_AND_FRESH_MEDIA_COHORT_RECOVERY','job_storage_preserved':True,
            'managed_media_instance':cohort['media_binding']['managed_instance_id'],'sql_inverse_performed':False,'cache_reset_or_restore_performed':False,
            'post_owned_containers':self._owned(self._docker()),'post_owned_authority':self._authority_snapshot(),
            'post_authority_outbox':self._outbox_snapshot(),'actual_job_execution_acceptance':'NOT RUN','desktop_playback':'NOT RUN'}
        result['sha256']=canonical_sha256(result);self.write(self.state/'steps/RECOVERY.json',json.dumps(result,sort_keys=True).encode());return result

    def verify_recovery_receipt(self,receipt,record):
        return (record['operation'] in ('fresh','legacy-cms','reset','update') and isinstance(receipt,dict) and receipt.get('data_deleted') is False and
                (record['operation'] not in ('reset','update') or (receipt.get('job_storage_preserved') is True and
                    receipt.get('managed_media_instance')!=self._baseline()['media_binding']['managed_instance_id'])) and
                self.verify_step_receipt('RECOVERY',receipt,record))
    def verify_recovered_execution(self,record):
        require(complete_digest(self._baseline())==record['baseline_sha256'],'RECOVERED_ORIGINAL_BASELINE_CHANGED')
        if record['operation'] in ('reset','update'):
            receipt=record.get('recovery_receipt') or record.get('effect_receipts',{}).get('EXEC_RECOVERY')
            if isinstance(receipt,dict) and receipt.get('scope')=='APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION':
                with (self.global_lock() if not self.held else nullcontext()):
                    require(record['operation']=='update' and self.verify_recovery_receipt(receipt,record),'FORWARD_FINAL_RECOVERY_RECEIPT_REQUIRED')
                    final=record.get('recovery_finalization_receipt')
                    require(isinstance(final,dict) and self.verify_recovery_finalization(final,record),'FORWARD_FINAL_SERVICE_READBACK_REQUIRED')
                    strategy=self._forward_strategy();require(receipt['strategy_sha256']==canonical_sha256(strategy),'FORWARD_STRATEGY_CHANGED')
                    observation=self._forward_observe(strategy);admitted=self._forward_record(self.state/'forward-recovery-admitted.json')
                    require_objects_preserved(admitted['observation']['objects'],observation['objects'])
                    health=self._health();require_same(receipt['detail']['database_fingerprint'],health['database_fingerprint'])
                    media=self._media_binding();require(media['release']==self.new.name and media['managed_instance_id']==receipt['managed_media_instance'],
                        'FORWARD_FINAL_MEDIA_INSTANCE_CHANGED')
                    return {'status':'PASS','scope':receipt['scope'],'release':self.new.name,'migration_replayed':False,
                        'database_restored':False,'existing_objects_preserved':True,'systemd_autostart_readback':True,
                        'actual_job_execution_acceptance':'NOT RUN','staging_acceptance':'NOT RUN','desktop_playback':'NOT RUN'}
            self.original_operation=record['operation'];health=self._health(self.old);require_same(self._baseline()['database'],health['database_fingerprint'])
            require(self.verify_recovery_receipt(receipt,record),'FINAL_RESET_RECOVERY_RECEIPT_REQUIRED')
            require(self._media_binding()['managed_instance_id']==receipt['managed_media_instance'],'FINAL_FRESH_MEDIA_RECEIPT_CHANGED')
            metadata=self.publisher.status(self.site)
            expected_phase='REPLACEMENT_RESTORED' if record['database_mutation_started'] else 'RESTORED'
            require(metadata['phase']==expected_phase and not metadata['fenced'] and
                all(metadata['actual_sha256'][key]==item['old_sha256'] and self.publisher._read(self.publisher.targets[key])[1]==item['old_mode']
                    for key,item in metadata['files'].items()),'FINAL_RESET_RECOVERY_METADATA_REQUIRED')
            return {'status':'PASS','scope':'ORIGINAL_DATABASE_CACHE_AND_FRESH_MEDIA_STORAGE_RECOVERY','release':self.old.name,
                'job_storage_preserved':True,'actual_job_execution_acceptance':'NOT RUN','staging_acceptance':'NOT RUN','desktop_playback':'NOT RUN'}
        require(record['operation'] in ('fresh','legacy-cms'),'MANAGED_RECOVERY_ACCEPTANCE_UNIMPLEMENTED')
        self.original_operation=record['operation'];self._preserve()
        self.publisher._select(self.site);status=self.publisher._load()
        require(status['phase']=='RESTORED' and status.get('creation') is True and
                all(not path.exists() and not path.is_symlink() for path in self.publisher.targets.values()),
                'CREATION_METADATA_RESTORATION_REQUIRED')
        return {'status':'PASS','scope':'OWNED_CREATION_RECOVERY_ONLY','release_activated':False,'retained_resources':True,
                'staging_acceptance':'NOT RUN','desktop_playback':'NOT RUN'}

def _execute_linux(*,package_path,intent,descriptor,inventory,trust_receipt):
    host=LinuxExecutionHost(package_path,intent,descriptor,trust_receipt)
    identity=host.original_identity or {'transaction_id':intent['transaction_id'],'site':descriptor['site'],
              'from_release':intent.get('from_release','EMPTY'),'to_release':descriptor['release'],
              'contract_sha256':sha(read(Path(package_path)/'site/execution.json'))}
    engine=ReplacementTransaction(host.active_journal_path,identity,host,host.publisher)
    if intent['action']=='recover':return engine.recover_execution()
    if intent['action']=='resume':
        record=engine._load()
        if record['phase']=='EXECUTION_PREPARING':engine.prepare_execution(record['operation'])
        return engine.execute()
    engine.prepare_execution(intent['action']);return engine.execute()


def execute_linux(**kwargs):
    try:return _execute_linux(**kwargs)
    except ContractError:raise
    except Exception as error:
        known={'ReplacementTransactionRefused','MetadataRefused','CacheResetRefused'}
        raise ContractError(str(error) if type(error).__name__ in known else
            'LINUX_EXECUTION_REQUIRES_PROTECTED_JOURNAL_REVIEW:'+type(error).__name__) from None


def completed_catalog_receipt(inventory,intent,descriptor,trust_receipt,execution_hash,package_path=None):
    candidates=[item for item in inventory.get('journals',[]) if item.get('phase') in ('EXECUTION_COMPLETE','EXECUTION_RECOVERED') and
        item.get('checksum_verified') is True and item.get('ownership_verified') is True and item.get('original_package_verified') is True and
        item.get('environment')==descriptor['environment'] and item.get('original_manifest_sha256')==trust_receipt['manifest_sha256'] and
        item.get('identity',{}).get('site')==descriptor['site'] and item.get('identity',{}).get('to_release')==descriptor['release'] and
        item.get('identity',{}).get('contract_sha256')==execution_hash and
        (not intent.get('transaction_id') or item.get('transaction_id')==intent['transaction_id']) and
        (intent['action'] in ('verify','status','resume','recover') or item.get('operation')==intent['action']) and
        (not intent.get('from_release') or item.get('identity',{}).get('from_release')==intent['from_release'])]
    if len(candidates)!=1:return None
    selected=candidates[0];tx=selected['transaction_id']
    require(isinstance(tx,str) and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,100}',tx),'COMPLETED_TRANSACTION_ID_REQUIRED')
    state=Path('/var/lib/darshan/single-vm')/descriptor['site']/'lifecycle-transactions'/tx
    journal=read(state/'journal.json');record=load_json(journal);checksum=record.pop('sha256',None)
    require(sha(journal)==selected.get('journal_sha256') and canonical_sha256(record)==checksum and
        record.get('phase')==selected['phase'] and record.get('identity')==selected['identity'],
        'COMPLETED_JOURNAL_BINDING_CHANGED')
    if record['phase']=='EXECUTION_COMPLETE':
        receipt=load_json(read(state/'steps/VERIFY_COHORT.json'));body=dict(receipt);digest=body.pop('sha256',None)
        require(digest==canonical_sha256(body) and receipt.get('status')=='PASS' and receipt.get('step')=='VERIFY_COHORT' and
            receipt.get('transaction_id')==tx and record.get('effect_receipts',{}).get('EXEC_VERIFY_COHORT')==receipt and
            'VERIFY_COHORT' in record.get('completed_steps',[]),'COMPLETED_CATALOG_RECEIPT_BINDING_CHANGED')
    else:
        receipt=load_json(read(state/'steps/RECOVERY.json'))
        if receipt.get('scope')!='APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION':return None
        require(package_path is not None and record.get('operation')=='update' and record.get('environment')==descriptor['environment'] and
            record.get('original_manifest_sha256')==trust_receipt['manifest_sha256'] and
            record.get('original_package')==str(Path(package_path)),'FORWARD_COMPLETED_PACKAGE_BINDING_CHANGED')
        def bound(value,step):
            body=dict(value);digest=body.pop('sha256',None)
            require(digest==canonical_sha256(body) and value.get('status')=='PASS' and value.get('step')==step and
                value.get('transaction_id')==tx,'FORWARD_COMPLETED_RECEIPT_BINDING_CHANGED')
        bound(receipt,'RECOVERY')
        require(record.get('recovery_receipt')==receipt==record.get('effect_receipts',{}).get('EXEC_RECOVERY') and
            receipt.get('release')==descriptor['release'] and receipt.get('migration_replayed') is False and
            receipt.get('database_restored') is False,'FORWARD_COMPLETED_RECEIPT_BINDING_CHANGED')
        final=load_json(read(state/'steps/RECOVERY_FINALIZE.json'));bound(final,'RECOVERY_FINALIZE')
        service_raw=read(state/'steps/FINALIZE_SERVICE.json');service=load_json(service_raw);bound(service,'FINALIZE_SERVICE')
        require(record.get('recovery_finalization_receipt')==final and final.get('recovery_receipt_sha256')==receipt['sha256'] and
            final.get('service_receipt_sha256')==sha(service_raw) and final.get('service',{}).get('active_release')==descriptor['release'],
            'FORWARD_COMPLETED_FINALIZATION_REQUIRED')
        package=Path(package_path);name='site/update-forward-recovery.json';raw=read(package/name)
        entries={name:digest for digest,name in (line.split('  ',1) for line in read(package/'checksums/PACKAGE_SHA256SUMS.txt').decode().splitlines())}
        require(entries.get(name)==sha(raw),'FORWARD_COMPLETED_STRATEGY_NOT_MANIFESTED')
        strategy=validate_strategy(load_json(raw),descriptor=descriptor,transaction_id=tx,from_release=selected['identity']['from_release'],execution_sha256=execution_hash)
        require(receipt.get('strategy_sha256')==canonical_sha256(strategy),'FORWARD_COMPLETED_STRATEGY_CHANGED')
    fingerprint=receipt.get('detail',{}).get('database_fingerprint')
    require(isinstance(fingerprint,dict) and fingerprint.get('status')=='PASS','COMPLETED_CATALOG_RECEIPT_REQUIRED')
    if record['phase']=='EXECUTION_RECOVERED':
        require(fingerprint.get('schema_sha256')==strategy['complete_schema_sha256'],'FORWARD_COMPLETED_COMPLETE_CATALOG_PIN_MISMATCH')
    return fingerprint


def interrupted_update_catalog(host,inventory,intent,trust_receipt,package,entries):
    """Corroborate an exact pending managed transaction without a probe/runtime.

    Locked recovery subsequently repeats the image's canonical verifier and the
    independent recovery-evidence gates. This read-only branch permits reaching
    that verifier after SQL changed the installed-old compatibility fingerprint.
    Pre-SQL update/reset instead require the unchanged original fingerprint.
    """
    if intent['action']!='recover':return None
    candidates=[item for item in inventory.get('journals',[]) if item.get('transaction_id')==intent.get('transaction_id')]
    if len(candidates)!=1 or candidates[0].get('phase') in ('EXECUTION_COMPLETE','EXECUTION_RECOVERED'):return None
    selected=candidates[0];identity=selected.get('identity',{})
    require(all(selected.get(key) is True for key in ('checksum_verified','ownership_verified','original_package_verified')) and
        selected.get('environment')==host.descriptor['environment'] and selected.get('original_manifest_sha256')==trust_receipt['manifest_sha256'] and
        isinstance(identity,dict) and set(identity)=={'transaction_id','site','from_release','to_release','contract_sha256'} and
        identity['transaction_id']==intent.get('transaction_id') and identity['site']==host.site and identity['to_release']==host.descriptor['release'] and
        identity['contract_sha256']==sha(read(package/'site/execution.json')) and
        re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,100}',identity['transaction_id']) and
        re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,127}',identity['from_release']), 'READONLY_PENDING_UPDATE_IDENTITY_REQUIRED')
    state=Path('/var/lib/darshan/single-vm')/host.site/'lifecycle-transactions'/identity['transaction_id']
    raw=read(state/'journal.json');record=load_json(raw);body=dict(record);checksum=body.pop('sha256',None)
    require(sha(raw)==selected.get('journal_sha256') and canonical_sha256(body)==checksum and record.get('schema_version')==2 and
        record.get('identity')==identity and record.get('phase')==selected['phase'] and record.get('environment')==host.descriptor['environment'] and
        record.get('original_manifest_sha256')==trust_receipt['manifest_sha256'] and record.get('original_package')==str(package),
        'READONLY_PENDING_UPDATE_JOURNAL_BINDING_CHANGED')
    if record.get('operation') not in ('update','reset'):return None
    require(type(record.get('database_mutation_started')) is bool,'READONLY_PENDING_DATABASE_PHASE_REQUIRED')
    if record['operation']=='reset' and record['database_mutation_started']:return None
    host.state=state;host.old=Path('/opt/darshan')/identity['from_release'];host.package=package
    host.intent=dict(intent,from_release=identity['from_release']);host.trust=trust_receipt
    host.manifest_entries=entries;host.signed_names=set(entries)
    host.revalidate_recovery(record)
    if record['database_mutation_started'] is False:
        fingerprint=host._database();require_same(host._baseline()['database'],fingerprint)
        return {'fingerprint':fingerprint,'scope':'EXACT_PRE_SQL_MANAGED_CATALOG_ONLY_REQUIRES_LOCKED_RECOVERY'}
    host._authenticate_role(host.new,'backend');host._verify_upgrade_terminal();host._update_object_baseline(record)
    require(not host.command(['docker','ps','-aq','--filter','label=com.docker.compose.project=darshan-'+host.site+'-backend',
        '--filter','label=com.docker.compose.oneoff=True']).split(),'READONLY_PENDING_MIGRATION_CHILD_STILL_PRESENT')
    strategy=host._forward_strategy();fingerprint=host._database()
    ledger=fingerprint['ledger']
    manifest=sha('\n'.join(row['migration_id']+':'+row['checksum_sha256'] for row in sorted(ledger,key=lambda row:row['migration_id'])).encode())
    require(manifest==strategy['migration_manifest_sha256'],'READONLY_PENDING_NEW_MIGRATION_MANIFEST_NOT_COMPLETE')
    validate_complete_fingerprint(fingerprint,strategy,host._baseline()['database'],{'applied':ledger})
    return {'fingerprint':fingerprint,'scope':'EXACT_POST_SQL_UPDATE_CATALOG_ONLY_REQUIRES_LOCKED_RECOVERY'}


def inspect_linux_admission(*,package_path,intent,descriptor,inventory,trust_receipt):
    """Corroborate installed SQL/role identity without constructing mutable state.

    Integer schema compatibility is an explicit signed release mapping, checked
    against the actual complete schema and migration-ledger fingerprints.
    """
    import copy
    result=copy.deepcopy(inventory);package=Path(package_path)
    execution_path=package/'site/execution.json'
    if not (inventory.get('coverage_complete') is True and inventory.get('host_matches') is True and execution_path.is_file()):return result
    if intent['action']=='legacy-cms':
        return inspect_legacy_admission(package_path=package_path,intent=intent,descriptor=descriptor,inventory=inventory,trust_receipt=trust_receipt)
    if not inventory.get('installed_release'):return result
    try:
        require(os.geteuid()==0,'READONLY_LINUX_ROOT_REQUIRED')
        allowed={'PRIOR_STATE_REQUIRES_CORROBORATION'}
        require(not (set(inventory.get('blockers',[]))-allowed),'UNRELATED_DISCOVERY_BLOCKERS_REMAIN')
        manifest=read(package/'checksums/PACKAGE_SHA256SUMS.txt')
        require(trust_receipt.get('status')=='PASS' and trust_receipt.get('descriptor_sha256')==canonical_sha256(descriptor) and
                sha(manifest)==trust_receipt.get('manifest_sha256'),'VERIFIED_READONLY_PACKAGE_REQUIRED')
        entries=dict((name,digest) for digest,name in (line.split('  ',1) for line in manifest.decode().splitlines()))
        require(entries.get('site/execution.json')==sha(read(execution_path)),'SIGNED_READONLY_EXECUTION_REQUIRED')
        result['execution_contract_sha256']=sha(read(execution_path))
        execution=load_json(read(execution_path))
        require(type(execution.get('schema_version')) is int and execution['schema_version']==2 and
                execution.get('runtime_profile')==RUNTIME_PROFILE and
                all(execution.get(key)==descriptor[key] for key in ('site','environment','release')) and
                execution.get('descriptor_sha256')==canonical_sha256(descriptor),'READONLY_EXECUTION_CONTEXT_CHANGED')
        host=LinuxExecutionHost.__new__(LinuxExecutionHost)
        host.site=descriptor['site'];host.descriptor=descriptor;host.execution=execution;host.held=False
        host.old=Path('/opt/darshan')/inventory['installed_release'];host.new=Path('/opt/darshan')/descriptor['release']
        host.original_operation=intent['action'];host.contract={};host._authenticated_roles=set()
        def command(args,*,stdin=None,env=None):
            completed=subprocess.run(list(map(str,args)),input=stdin,capture_output=True,timeout=180,
                env=command_environment(env))
            require(completed.returncode==0,'READONLY_LINUX_CORROBORATION_COMMAND_FAILED')
            return completed.stdout.decode()
        host.command=command;host._required=require;host._read_protected=read
        pending=interrupted_update_catalog(host,inventory,intent,trust_receipt,package,entries)
        if pending is not None:
            result['database']={'state':'present','storage_ownership_verified':True,'ownership_verified':True,'catalog_verified':True,
                'migration_ledger_verified':True,'schema_version':None,'fingerprint':pending['fingerprint'],
                'schema_version_source':pending['scope'],
                'source':'ACTUAL_STRICT_TLS_READ_ONLY_POSTGRESQL_CATALOG'}
            result['authority']={'state':'present','binding_verified':True,'scope':'ORIGINAL_JOURNAL_PRESERVED_AUTHORITY_INPUTS'}
            result['blockers']=[item for item in result.get('blockers',[]) if item not in allowed]
            result['classification']='INTERRUPTED'
            result['linux_admission']={'status':'PASS','scope':pending['scope'],
                'runtime_actions_enabled':False,'target_operations_performed':False}
            return result
        for role in ROLES:host._authenticate_role(host.old,role)
        own=host._owned(host._docker())
        require({item['role'] for item in own}==set(ROLES) and
                all(item['working_dir']==str(host.old/item['role']) for item in own),'READONLY_ORIGINAL_ROLE_COHORT_REQUIRED')
        host._verify_configured_cohort(host.old,own)
        volumes=volume_identity(json.loads(command(['docker','volume','inspect',*descriptor['volumes']])))
        require({item['Name'] for item in volumes}==set(descriptor['volumes']),'READONLY_SIX_VOLUME_OBJECTS_REQUIRED')
        postgres=[item for item in own if item['role']=='data' and item['service']=='postgres']
        require(len(postgres)==1,'READONLY_EXACT_POSTGRES_REQUIRED')
        data=host._environment('data',host.old);volume=data.get('POSTGRES_VOLUME_NAME')
        require(volume in descriptor['volumes'] and any(m.get('Name')==volume and m.get('Destination')=='/var/lib/postgresql/data' and
            m.get('Source')==next(v['Mountpoint'] for v in volumes if v['Name']==volume) for m in postgres[0]['mounts']),
                'READONLY_POSTGRES_VOLUME_BINDING_REQUIRED')
        installed=load_json(read(Path('/opt/darshan/single-vm')/host.site/'SINGLE_VM.json'))
        require(installed.get('site')==host.site and installed.get('release')==inventory['installed_release'] and
            installed.get('environment')==descriptor['environment'] and installed.get('volumes')==descriptor['volumes'] and
            read(Path('/var/lib/darshan/single-vm')/host.site/'release').decode().strip()==inventory['installed_release'],
                'READONLY_INSTALLED_METADATA_REQUIRED')
        ordinary=load_json(read(Path('/var/lib/darshan/single-vm')/host.site/'ordinary-authority.json'))
        require(ordinary==load_json(read(Path('/etc/darshan/sites')/host.site/'ordinary-authority/ordinary-witness.json')) and
                ordinary.get('deployment_id')==host.site,'READONLY_ORDINARY_AUTHORITY_REQUIRED')
        authority=host._files([Path('/etc/darshan/sites')/host.site])
        unit=Path('/etc/systemd/system')/('darshan-single-vm-'+host.site+'.service')
        manager='/opt/darshan/single-vm/'+host.site+'/manage-single-vm.sh'
        lines=read(unit).decode().splitlines()
        require('ExecStart='+manager+' start' in lines and 'ExecStop='+manager+' stop' in lines,'READONLY_UNIT_MANAGER_BINDING_REQUIRED')
        properties=dict(line.split('=',1) for line in command(['systemctl','show',unit.name,'-p','FragmentPath','-p','ExecStart','-p','ExecStop','-p','DropInPaths']).splitlines() if '=' in line)
        require(properties.get('FragmentPath')==str(unit) and all(properties.get(field,'').count('path=')==1 and
                'path='+manager+' ' in properties[field] and 'argv[]='+manager+' '+action+' ' in properties[field]
                for field,action in (('ExecStart','start'),('ExecStop','stop'))),'READONLY_EFFECTIVE_UNIT_BINDING_REQUIRED')
        for filename in shlex.split(properties.get('DropInPaths','')):
            path=Path(filename);fence='/var/lib/darshan/single-vm/'+host.site+'/update-maintenance.json'
            expected=('[Service]\nExecStartPre=/usr/bin/test ! -e '+fence+'\nExecStartPre=/usr/bin/test ! -L '+fence+'\n').encode()
            require(path.parent==unit.with_name(unit.name+'.d') and path.name in ('90-deployment.conf','50-darshan-update-fence.conf') and
                    read(path)==expected,'UNRECOGNIZED_INSTALLED_UNIT_DROPIN')
        fingerprint=host._database();mapping=execution.get('database_compatibility')
        final=completed_catalog_receipt(inventory,intent,descriptor,trust_receipt,result['execution_contract_sha256'],package_path)
        if final is not None:require_same(final,fingerprint)
        else:
            require(isinstance(mapping,dict) and set(mapping)=={'from_release','schema_version','schema_sha256','ledger_sha256'} and
                mapping['from_release']==inventory['installed_release'] and type(mapping['schema_version']) is int and mapping['schema_version']>=0 and
                all(mapping[key]==fingerprint[key] for key in ('schema_sha256','ledger_sha256')),'SIGNED_DATABASE_COMPATIBILITY_MAPPING_REQUIRED')
        result['database']={'state':'present','storage_ownership_verified':True,'ownership_verified':True,'catalog_verified':True,
            'migration_ledger_verified':True,'schema_version':mapping['schema_version'] if final is None else None,
            'schema_version_source':'PINNED_RELEASE_SCHEMA_LEDGER_MAPPING' if final is None else 'EXACT_COMPLETED_TRANSACTION_CATALOG_RECEIPT',
            'fingerprint':fingerprint,'source':'ACTUAL_STRICT_TLS_READ_ONLY_POSTGRESQL_CATALOG'}
        result['authority']={'state':'present','binding_verified':True,'scope':'ORDINARY_AUTHORITY_AND_PROTECTED_LIVE_INPUT_IDENTITY',
            'protected_files_sha256':complete_digest(authority)}
        result['blockers']=[item for item in result.get('blockers',[]) if item not in allowed]
        if not result['blockers'] and result['classification']!='INTERRUPTED':result['classification']='MANAGED'
        result['linux_admission']={'status':'PASS','runtime_actions_enabled':False,'target_operations_performed':False}
    except (ContractError,OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError):
        result.setdefault('blockers',[]).append('LINUX_READONLY_CORROBORATION_INCOMPLETE')
        if result.get('classification')=='MANAGED':result['classification']='UNMANAGED_INCONSISTENT'
        result['linux_admission']={'status':'BLOCKED','runtime_actions_enabled':False,'target_operations_performed':False}
    return result


def inspect_legacy_admission(*,package_path,intent,descriptor,inventory,trust_receipt):
    """Retire only an exact signed canonical CMS cohort; never adopt remote DB."""
    import copy
    result=copy.deepcopy(inventory);package=Path(package_path)
    try:
        require(os.geteuid()==0 and inventory.get('coverage_complete') is True and inventory.get('host_matches') is True,
                'COMPLETE_LEGACY_LOCAL_DISCOVERY_REQUIRED')
        require(not(set(result.get('blockers',[]))-{'PRIOR_STATE_REQUIRES_CORROBORATION'}),'UNRELATED_DISCOVERY_BLOCKERS_REMAIN')
        manifest=read(package/'checksums/PACKAGE_SHA256SUMS.txt')
        require(trust_receipt.get('status')=='PASS' and trust_receipt.get('descriptor_sha256')==canonical_sha256(descriptor) and
                sha(manifest)==trust_receipt.get('manifest_sha256'),'VERIFIED_LEGACY_PACKAGE_REQUIRED')
        entries=dict((name,digest) for digest,name in (line.split('  ',1) for line in manifest.decode().splitlines()))
        body=read(package/'site/execution.json');execution=load_json(body)
        require(entries.get('site/execution.json')==sha(body) and type(execution.get('schema_version')) is int and
                execution['schema_version']==2 and execution.get('runtime_profile')==RUNTIME_PROFILE and
                all(execution.get(key)==descriptor[key] for key in ('site','environment','release')) and
                execution.get('descriptor_sha256')==canonical_sha256(descriptor),'SIGNED_LEGACY_EXECUTION_REQUIRED')
        result['execution_contract_sha256']=sha(body)
        legacy=execution.get('legacy')
        require(isinstance(legacy,dict) and set(legacy)=={'project','containers','files','backend_binding'} and
            legacy['project']=='darshan-pxe-drdo-cms' and isinstance(legacy['containers'],list) and legacy['containers'] and
            isinstance(legacy['files'],dict) and legacy['files'],'EXACT_CANONICAL_LEGACY_CMS_REQUIRED')
        host=LinuxExecutionHost.__new__(LinuxExecutionHost);host.site=descriptor['site'];host.old=None
        host.new=Path('/opt/darshan')/descriptor['release']
        def command(args,*,stdin=None,env=None):
            response=subprocess.run(list(map(str,args)),input=stdin,capture_output=True,timeout=180,env=command_environment(env))
            require(response.returncode==0,'READONLY_LEGACY_DOCKER_OBSERVATION_FAILED');return response.stdout.decode()
        host.command=command
        unit_scope=host._verify_legacy_no_launchers()
        allrows=host._docker();rows=[row for row in allrows if row['project']==legacy['project']]
        require_same({'containers':legacy['containers']},{'containers':rows})
        require({row['service'] for row in rows}<= {'cms','node-exporter','nginx-exporter','metrics-gateway'} and
                sum(row['service']=='cms' for row in rows)==1 and all(re.fullmatch('sha256:[a-f0-9]{64}',row['image_id']) for row in rows),
                'SUPPORTED_LEGACY_CMS_SERVICES_ONLY')
        roots={row['working_dir'] for row in rows};require(len(roots)==1 and isinstance(next(iter(roots)),str),'EXACT_LEGACY_WORKING_DIRECTORY_REQUIRED')
        root=Path(next(iter(roots)));require(root.is_absolute() and all(row['config_files']==str(root/'docker-compose.yml') for row in rows),
                'CANONICAL_LEGACY_COMPOSE_PATH_REQUIRED')
        require(not host._owned(allrows) and not inventory.get('volumes_present') and not inventory.get('installed_model'),
                'LEGACY_RETIREMENT_CANNOT_ADOPT_MANAGED_STATE')
        require(all(Path(name).is_absolute() and Path(name).is_relative_to(root) for name in legacy['files']),
                'LEGACY_FILES_OUTSIDE_EXACT_ROLE_ROOT')
        require_same(legacy['files'],host._files([Path(name) for name in legacy['files']]))
        binding=legacy['backend_binding']
        require(isinstance(binding,dict) and set(binding)=={'endpoint','tls_server_name','env_file','nginx_file','ca_file','ca_sha256'},
                'EXPLICIT_LEGACY_REMOTE_BACKEND_BINDING_REQUIRED')
        env_path=root/'.env.production';nginx_path=root/'nginx/default.conf';ca_path=root/'tls/transport-ca.crt'
        require(binding['env_file']==str(env_path) and binding['nginx_file']==str(nginx_path) and binding['ca_file']==str(ca_path) and
                all(str(path) in legacy['files'] for path in (env_path,nginx_path,ca_path,root/'docker-compose.yml')),
                'EXACT_PROTECTED_LEGACY_BACKEND_FILES_REQUIRED')
        environment=host._environment('cms',root.parent) if root.name=='cms' else None
        require(isinstance(environment,dict) and environment.get('COMPOSE_PROJECT_NAME')==legacy['project'] and
                isinstance(binding['tls_server_name'],str) and re.fullmatch('[A-Za-z0-9_.:-]+',binding['tls_server_name']),
                'CANONICAL_LEGACY_CMS_ROLE_DIRECTORY_REQUIRED')
        parsed=urlsplit(binding['endpoint'])
        require(parsed.scheme=='https' and parsed.hostname==environment.get('BACKEND_PRIVATE_HOST') and
                parsed.port==int(environment.get('API_HOST_PORT','0')) and not parsed.path and not parsed.query and not parsed.fragment and
                parsed.username is None and parsed.password is None,'LEGACY_REMOTE_TLS_ENDPOINT_CHANGED')
        nginx=read(nginx_path).decode();upstream='https://'+parsed.netloc
        require(all(anchor in nginx for anchor in ('proxy_pass '+upstream+'/api/v1/;',
            'proxy_pass '+upstream+'/socket.io/;','proxy_ssl_verify on;','proxy_ssl_server_name on;',
            'proxy_ssl_name '+binding['tls_server_name']+';','proxy_ssl_trusted_certificate /etc/nginx/tls/transport-ca.crt;')),
                'UNSUPPORTED_OR_UNVERIFIED_LEGACY_PROXY_CONFIGURATION')
        require(sha(read(ca_path))==binding['ca_sha256'],'LEGACY_TRANSPORT_CA_CHANGED')
        cms=next(row for row in rows if row['service']=='cms')
        require(any(m.get('Source')==str(nginx_path) and m.get('Destination')=='/etc/nginx/conf.d/default.conf' and m.get('RW') is False for m in cms['mounts']) and
                any(m.get('Source')==str(root/'tls') and m.get('Destination')=='/etc/nginx/tls' and m.get('RW') is False for m in cms['mounts']),
                'LEGACY_PROXY_AND_CA_MOUNT_IDENTITY_REQUIRED')
        result['legacy_cms']={'cohort_verified':True,'remote_backend_verified':True,
            'verification_scope':'CONFIGURED_TLS_ENDPOINT_AND_CA_ONLY_NO_REMOTE_HEALTH_OR_DATABASE_ADOPTION',
            'unit_scope':unit_scope,
            'endpoint':binding['endpoint'],'transport_ca_sha256':binding['ca_sha256']}
        result['classification']='LEGACY_CMS';result['blockers']=[value for value in result.get('blockers',[]) if value!='PRIOR_STATE_REQUIRES_CORROBORATION']
        result['linux_admission']={'status':'PASS','runtime_actions_enabled':False,'target_operations_performed':False}
    except (ContractError,OSError,ValueError,TypeError,KeyError,StopIteration,subprocess.SubprocessError):
        result.setdefault('blockers',[]).append('LEGACY_READONLY_CORROBORATION_INCOMPLETE')
        result['linux_admission']={'status':'BLOCKED','runtime_actions_enabled':False,'target_operations_performed':False}
    return result

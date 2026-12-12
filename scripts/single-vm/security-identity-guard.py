#!/usr/bin/env python3
"""Signed-role gate for the one admitted staging security-preserving reset.

No CLI paths, database URL, policy override, or standalone lifecycle authority.
The live locked replacement controller supplies an inherited lock descriptor;
all other authority comes from the signed role and its protected transaction.
"""
from __future__ import annotations
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys

import security_identity_transfer as transfer

SITE = 'pxe-drdo-single'
ADDRESS = '192.168.128.74'
HOSTNAME = 'darshan-cms'
STATE_ROOT = Path('/var/lib/darshan/single-vm')
MARKER = 'SECURITY_IDENTITY_REQUIRED.json'
MARKER_FIELDS = frozenset(('schema_version','kind','site','environment','release','from_release',
    'transaction_id','parent_transaction_id','contract_sha256'))
MAX_RECORD = 16 * 1024 * 1024
ENV = {'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LC_ALL':'C'}
require = transfer.require


def sha(raw): return hashlib.sha256(raw).hexdigest()


def protected_read(path, *, private=True, owner=0, maximum=MAX_RECORD):
    path = Path(path)
    require(path.is_absolute() and '..' not in path.parts, 'SECURITY_GUARD_ABSOLUTE_FIXED_PATH_REQUIRED')
    for directory in path.parents:
        info = directory.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid in (0,owner) and not info.st_mode & 0o022,
                'SECURITY_GUARD_UNSAFE_ANCESTOR')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid == owner and before.st_nlink == 1 and
                not before.st_mode & 0o022 and (not private or stat.S_IMODE(before.st_mode) in (0o400,0o600)) and
                before.st_size <= maximum, 'SECURITY_GUARD_PROTECTED_FILE_REQUIRED')
        with os.fdopen(os.dup(fd), 'rb') as stream: raw = stream.read(maximum + 1)
        after, named = os.fstat(fd), path.lstat()
        require(len(raw) <= maximum and
                (before.st_dev,before.st_ino,before.st_mode,before.st_uid,before.st_gid,before.st_size,before.st_mtime_ns,before.st_ctime_ns) ==
                (after.st_dev,after.st_ino,after.st_mode,after.st_uid,after.st_gid,after.st_size,after.st_mtime_ns,after.st_ctime_ns) and
                (after.st_dev,after.st_ino) == (named.st_dev,named.st_ino) and stat.S_ISREG(named.st_mode),
                'SECURITY_GUARD_FILE_CHANGED_DURING_READ')
        return raw
    finally: os.close(fd)


def record(path): return transfer.parse(protected_read(path))


def journal(raw):
    value = transfer.parse(raw); checksum = value.pop('sha256', None)
    require(type(value.get('schema_version')) is int and value['schema_version'] == 1 and
            sha(transfer.canonical(value)) == checksum, 'SECURITY_GUARD_JOURNAL_CHECKSUM_INVALID')
    return value


def validate_marker(value):
    require(isinstance(value,dict) and set(value) == MARKER_FIELDS and
            type(value['schema_version']) is int and value['schema_version'] == 1 and
            value['kind'] == 'DARSHAN_SECURITY_PRESERVATION_REQUIRED' and
            value['site'] == SITE and value['environment'] == 'staging',
            'SECURITY_GUARD_EXACT_SIGNED_MARKER_REQUIRED')
    for key in ('release','from_release','transaction_id','parent_transaction_id'):
        maximum = 127 if key in ('release','from_release') else 100
        require(isinstance(value[key],str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,'+str(maximum)+'}',value[key]),
                'SECURITY_GUARD_MARKER_IDENTITY_INVALID')
    require(value['release'] != value['from_release'] and value['transaction_id'] != value['parent_transaction_id'] and
            isinstance(value['contract_sha256'],str) and re.fullmatch('[a-f0-9]{64}',value['contract_sha256']),
            'SECURITY_GUARD_DISTINCT_REPLACEMENT_REQUIRED')
    return value


def validate_records(marker, context, export, current, split, preservation, bootstrap, contract, role_sha):
    """Pure structural admission; native locks, signatures and effects are separate."""
    validate_marker(marker); transfer.validate_context(context)
    identity = {'transaction_id':marker['transaction_id'],'site':marker['site'],
        'from_release':marker['from_release'],'to_release':marker['release'],'contract_sha256':marker['contract_sha256']}
    require(current.get('identity') == identity and current.get('phase') == 'BOOTSTRAP_FRESH_ROLES_STARTED' and
            current.get('last_effect') == 'BOOTSTRAP_FRESH_ROLES' and current.get('database_mutation_started') is True and
            current.get('metadata_committed') is False and not current.get('recovery_started'),
            'SECURITY_GUARD_MATCHING_LIVE_BOOTSTRAP_PHASE_REQUIRED')
    require(set(split) == {'old_oid','new_oid','retired_database','new_database'} and
            type(split['old_oid']) is type(split['new_oid']) is int and 0 < split['old_oid'] != split['new_oid'] > 0 and
            current.get('database_split') == {'old_oid':split['old_oid'],'new_oid':split['new_oid']},
            'SECURITY_GUARD_DATABASE_SPLIT_BINDING_REQUIRED')
    transfer.ident(split['new_database']); transfer.ident(split['retired_database'])
    require(context['site'] == marker['site'] and context['environment'] == marker['environment'] and
            context['transaction_id'] == marker['transaction_id'] and context['parent_transaction_id'] == marker['parent_transaction_id'] and
            context['from_release'] == marker['from_release'] and context['to_release'] == marker['release'] and
            context['old_database_oid'] == split['old_oid'] and context['new_role_manifest_sha256'] == role_sha,
            'SECURITY_GUARD_CONTEXT_OR_ROLE_CHANGED')
    require(set(export) == {'schema_version','kind','identity','context_sha256','packet_sha256','rows_sha256','row_counts'} and
            type(export['schema_version']) is int and export['schema_version'] == 1 and
            export['kind'] == 'SECURITY_EXPORT_BOUND_TO_REPLACEMENT' and export['identity'] == identity and
            export['context_sha256'] == transfer.digest(context) and
            current.get('effect_receipts',{}).get('CAPTURE_PAIRING_SECURITY') == export and
            re.fullmatch('[a-f0-9]{64}',str(export['packet_sha256'])) and re.fullmatch('[a-f0-9]{64}',str(export['rows_sha256'])) and
            isinstance(export['row_counts'],dict) and set(export['row_counts']) == set(transfer.TABLE_COLUMNS) and
            all(type(v) is int and v >= 0 for v in export['row_counts'].values()),
            'SECURITY_GUARD_DURABLE_EXPORT_RECEIPT_REQUIRED')
    require(preservation.get('site') == SITE and preservation.get('transaction_id') == marker['transaction_id'] and
            preservation.get('release') == marker['release'] and preservation.get('from_release') == marker['from_release'] and
            preservation.get('old_database_oid') == split['old_oid'] and
            preservation.get('database_fingerprint',{}).get('schema_sha256') == context['source_schema_sha256'] and
            current.get('preservation',{}).get('preservation_sha256') == preservation.get('preservation_sha256') and
            current['preservation'].get('old_database_oid') == split['old_oid'],
            'SECURITY_GUARD_PRESERVATION_BINDING_REQUIRED')
    require(set(bootstrap) == {'transaction_id','site','release','old_oid','new_oid','live_authority','manifest_sha256'} and
            all(bootstrap[k] == marker[k] for k in ('transaction_id','site','release')) and
            bootstrap['old_oid'] == split['old_oid'] and bootstrap['new_oid'] == split['new_oid'] and
            bootstrap['live_authority'] == preservation.get('live_authority') and
            re.fullmatch('[a-f0-9]{64}',str(bootstrap['manifest_sha256'])),
            'SECURITY_GUARD_BOOTSTRAP_ADMISSION_REQUIRED')
    require(isinstance(contract,dict),'SECURITY_GUARD_CONTRACT_OBJECT_REQUIRED')
    require(contract.get('site') == SITE and contract.get('environment') == 'staging' and
            contract.get('address') == ADDRESS and contract.get('transaction_id') == marker['transaction_id'] and
            contract.get('from_release') == marker['from_release'] and
            contract.get('supersedes_transaction_id') == marker['parent_transaction_id'] and
            contract.get('security_preservation') == 'retain-existing-security-v1' and
            contract.get('authorization',{}).get('preserve_pairing_security_records') is True and
            contract.get('application_database') == split['new_database'] and contract.get('retired_database') == split['retired_database'],
            'SECURITY_GUARD_SIGNED_SECURITY_PRESERVATION_REQUIRED')
    transfer.validate_bounds(contract.get('security_transfer_bounds'))
    return identity


def lock_matches(info, fd_info, owner_pid, ancestors, owners, lock_text):
    """Check native kernel lock inventory without acquiring/releasing a lock."""
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and
            stat.S_IMODE(info.st_mode) == 0o600 and
            (info.st_dev,info.st_ino) == (fd_info.st_dev,fd_info.st_ino) and
            owner_pid in ancestors and owners.get(owner_pid) == 0,
            'SECURITY_GUARD_LIVE_CONTROLLER_LOCK_REQUIRED')
    key = f'{os.major(info.st_dev):02x}:{os.minor(info.st_dev):02x}:{info.st_ino}'
    lines = [line.split() for line in lock_text.splitlines()]
    require(any(len(fields) == 8 and fields[1:4] == ['FLOCK','ADVISORY','WRITE'] and
                fields[4] == str(owner_pid) and fields[5] == key and fields[6:] == ['0','EOF'] for fields in lines),
            'SECURITY_GUARD_KERNEL_LOCK_OWNER_REQUIRED')


def require_controller_lock(site):
    raw_fd, raw_pid = os.environ.get('DARSHAN_SECURITY_GUARD_LOCK_FD',''), os.environ.get('DARSHAN_SECURITY_GUARD_LOCK_OWNER_PID','')
    require(re.fullmatch('[0-9]{1,8}',raw_fd) and re.fullmatch('[1-9][0-9]{0,9}',raw_pid),
            'SECURITY_GUARD_INHERITED_CONTROLLER_LOCK_REQUIRED')
    fd, owner = int(raw_fd), int(raw_pid)
    path = Path('/var/lock') / ('darshan-single-vm-' + site + '.lock')
    require(not path.is_symlink(), 'SECURITY_GUARD_LINKED_LOCK_REFUSED')
    ancestors, owners, pid = [], {}, os.getpid()
    for unused in range(32):
        proc = Path('/proc') / str(pid)
        owners[pid] = proc.stat().st_uid; ancestors.append(pid)
        # comm may contain spaces or parentheses; PPID follows its final ')'.
        fields = (proc/'stat').read_text().rsplit(')',1)[1].split()
        parent = int(fields[1])
        if parent <= 0 or parent == pid: break
        pid = parent
    lock_matches(path.stat(), os.fstat(fd), owner, ancestors, owners, Path('/proc/locks').read_text())


def command(args, *, stdin=None, maximum=MAX_RECORD):
    result = subprocess.run([str(v) for v in args], input=stdin, capture_output=True, env=ENV, timeout=600)
    require(result.returncode == 0 and len(result.stdout) <= maximum, 'SECURITY_GUARD_NATIVE_COMMAND_FAILED')
    return result.stdout


def authenticate_role(role):
    manifest = protected_read(role/'ROLE_MANIFEST.sha256',private=False)
    protected_read(role/'ROLE_MANIFEST.sig',private=False)
    protected_read(Path('/etc/darshan/trust/release-signing.pem'),private=False)
    command(['openssl','dgst','-sha256','-verify','/etc/darshan/trust/release-signing.pem',
             '-signature',role/'ROLE_MANIFEST.sig'],stdin=manifest)
    entries = {}
    for line in manifest.decode().splitlines():
        require(re.fullmatch(r'[a-f0-9]{64}  [A-Za-z0-9_./-]+',line), 'SECURITY_GUARD_ROLE_MANIFEST_INVALID')
        expected,name = line.split('  ',1)
        name = name[2:] if name.startswith('./') else name
        require(name not in entries and str(Path(name)) == name and not name.startswith('/') and '..' not in Path(name).parts,
                'SECURITY_GUARD_ROLE_MANIFEST_PATH_INVALID')
        entries[name] = expected
    required = {MARKER,'security-identity-guard.py','security_identity_transfer.py','security_identity_transfer.sql'}
    require(required <= set(entries), 'SECURITY_GUARD_SIGNED_RUNTIME_CLOSURE_REQUIRED')
    # The controller authenticates the entire role before launching install.sh.
    # Recheck this guard's exact signed code/marker closure without re-reading
    # multi-gigabyte image archives at the post-migration boundary.
    for name in required:
        require(sha(protected_read(role/name,private=False)) == entries[name],'SECURITY_GUARD_SIGNED_ROLE_FILE_CHANGED')
    return sha(manifest)


def current_storage(preservation, contract):
    rows = preservation.get('containers',[])
    matches = [r for r in rows if r.get('id') == preservation.get('postgres_container_id')]
    require(len(matches) == 1, 'SECURITY_GUARD_PINNED_POSTGRES_REQUIRED')
    original = matches[0]
    require(original.get('name') == f'darshan-{SITE}-data-postgres-1' and original.get('service') == 'postgres' and
            original.get('role') == 'data', 'SECURITY_GUARD_POSTGRES_SCOPE_REQUIRED')
    current = json.loads(command(['docker','inspect',original['name']]))
    require(len(current) == 1, 'SECURITY_GUARD_EXACT_POSTGRES_REQUIRED')
    current = current[0]; labels = current.get('Config',{}).get('Labels',{}) or {}
    require(re.fullmatch('[a-f0-9]{64}',current['Id']) and current['Name'].lstrip('/') == original['name'] and
            current['Image'] == original['image_id'] and current['State']['Running'] is True and
            labels.get('com.docker.compose.project') == 'darshan-'+SITE+'-data' and
            labels.get('com.docker.compose.service') == 'postgres', 'SECURITY_GUARD_POSTGRES_ENGINE_CHANGED')
    name = 'darshan-'+SITE+'-postgres-data'
    old_mounts = [m for m in original['mounts'] if m.get('Name') == name]
    new_mounts = [m for m in current['Mounts'] if m.get('Name') == name]
    require(len(old_mounts) == len(new_mounts) == 1 and
            all(old_mounts[0].get(k) == new_mounts[0].get(k) for k in ('Name','Source','Destination','Type','RW')) and
            old_mounts[0].get('Destination') == '/var/lib/postgresql/data' and old_mounts[0].get('Type') == 'volume' and
            old_mounts[0].get('RW') is True and
            contract.get('expected_volume_sources',{}).get(name) == new_mounts[0]['Source'],
            'SECURITY_GUARD_POSTGRES_VOLUME_CHANGED')
    volumes = json.loads(command(['docker','volume','inspect',name]))
    baseline = [v for v in preservation.get('volume_objects',[]) if v.get('Name') == name]
    fields = ('Name','Driver','Mountpoint','CreatedAt','Scope','Labels','Options')
    require(len(volumes) == len(baseline) == 1 and {k:volumes[0].get(k) for k in fields} == baseline[0] and
            volumes[0]['Mountpoint'] == new_mounts[0]['Source'], 'SECURITY_GUARD_VOLUME_OBJECT_CHANGED')
    for role in ('backend','cms','media','observability'):
        ids = command(['docker','ps','-q','--filter','label=com.docker.compose.project=darshan-'+SITE+'-'+role]).strip()
        require(not ids, 'SECURITY_GUARD_NONSTORAGE_SERVICE_ALREADY_RUNNING')
    return current['Id']


def preserved_files(preservation):
    hashes, metadata = preservation['preservation_file_hashes'], preservation['preservation_file_metadata']
    require(set(hashes) == set(metadata) and transfer.digest({'hashes':hashes,'metadata':metadata}) ==
            preservation['preservation_sha256'], 'SECURITY_GUARD_PRESERVATION_DIGEST_CHANGED')
    for name,expected in hashes.items():
        expected_meta = metadata[name]; path = Path(name); info = path.lstat()
        require({'uid':info.st_uid,'gid':info.st_gid,'mode':stat.S_IMODE(info.st_mode),'links':info.st_nlink} == expected_meta,
                'SECURITY_GUARD_PRESERVED_FILE_SECURITY_CHANGED')
        require(sha(protected_read(path,private=False,owner=expected_meta['uid'])) == expected,
                'SECURITY_GUARD_PRESERVED_FILE_BYTES_CHANGED')


def verify_native_split(psql, split, contract, bounds):
    for name in ('new_database','retired_database'):transfer.ident(split[name])
    owner=contract.get('expected_database_owner');transfer.ident(owner)
    def selected(name):
        return "(SELECT jsonb_build_object('name',datname,'oid',oid::bigint,'owner',pg_get_userbyid(datdba),'allow',datallowconn) FROM pg_database WHERE datname="+transfer.literal(name)+')'
    sql="SELECT jsonb_build_object('old',"+selected(split['retired_database'])+",'new',"+selected(split['new_database'])+');'
    actual=transfer.parse(psql(transfer.transaction(sql,bounds,readonly=True),database='postgres'))
    require(actual == {'old':{'name':split['retired_database'],'oid':split['old_oid'],'owner':owner,'allow':False},
                       'new':{'name':split['new_database'],'oid':split['new_oid'],'owner':owner,'allow':True}},
            'SECURITY_GUARD_ACTUAL_RETIRED_AND_NEW_DATABASE_SPLIT_REQUIRED')


def native_psql(cid, preservation, contract, bounds, sql, *, database):
    transfer.ident(database);require_controller_lock(SITE)
    require(current_storage(preservation,contract) == cid, 'SECURITY_GUARD_STORAGE_CHANGED_DURING_RESTORE')
    script = ('set -eu; test -n "${POSTGRES_PASSWORD_FILE:-}"; test -f "$POSTGRES_PASSWORD_FILE"; '
        'export PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")"; '
        'export PGHOST=localhost PGHOSTADDR=127.0.0.1 PGUSER=postgres PGSSLMODE=verify-full '
        'PGSSLROOTCERT=/run/darshan-tls/postgres-ca.crt; exec psql -X -qAt -v ON_ERROR_STOP=1 --dbname "$1"')
    return command(['docker','exec','--user','0','-i',cid,'sh','-ec',script,'security-identity-psql',database],
                   stdin=sql.encode(),maximum=bounds['max_payload_bytes'])


MONITOR_FILES = ('security-monitor-pause-intent.json','security-monitor-stopped.json',
                 'security-monitor-restore-intent.json','security-monitor-restored.json')


def monitor_snapshot(preservation, release, *, expected_id=None, running):
    rows = [r for r in preservation.get('containers',[]) if r.get('role') == 'data' and r.get('service') == 'postgres-exporter']
    require(len(rows) == 1, 'SECURITY_GUARD_EXACT_PRESERVED_MONITOR_REQUIRED')
    old = rows[0]; name = f'darshan-{SITE}-data-postgres-exporter-1'
    require(old.get('name') == name, 'SECURITY_GUARD_MONITOR_NAME_CHANGED')
    current = json.loads(command(['docker','inspect',expected_id or name]))
    require(len(current) == 1, 'SECURITY_GUARD_EXACT_CURRENT_MONITOR_REQUIRED')
    item = current[0]; labels = item.get('Config',{}).get('Labels',{}) or {}
    require(re.fullmatch('[a-f0-9]{64}',item['Id']) and (expected_id is None or item['Id'] == expected_id) and
            item['Name'].lstrip('/') == name and item['Image'] == old['image_id'] and
            labels.get('com.docker.compose.project') == f'darshan-{SITE}-data' and
            labels.get('com.docker.compose.service') == 'postgres-exporter' and
            labels.get('com.docker.compose.project.working_dir') == str(Path('/opt/darshan')/release/'data') and
            item['HostConfig']['RestartPolicy'] == {'Name':'no','MaximumRetryCount':0} and
            item['State']['Running'] is running,
            'SECURITY_GUARD_OWNED_NEW_MONITOR_BINDING_REQUIRED')
    state = item['State']
    return {'id':item['Id'],'name':name,'image_id':item['Image'],
        'project':labels['com.docker.compose.project'],'service':'postgres-exporter',
        'working_dir':labels['com.docker.compose.project.working_dir'],
        'restart_policy':item['HostConfig']['RestartPolicy'],
        'state':{'running':state['Running'],'status':state['Status'],'pid':state['Pid'],
                 'started_at':state['StartedAt'],'finished_at':state['FinishedAt'],'exit_code':state['ExitCode']}}


def same_monitor(before, after):
    return {k:v for k,v in before.items() if k != 'state'} == {k:v for k,v in after.items() if k != 'state'}


def pause_monitor(state, marker, context, identity, preservation, bounds):
    # No uncertain child operation is retried. Canonical lifecycle recovery may
    # retain this evidence and restore the old cohort; this helper never guesses.
    require(not any((state/name).exists() or (state/name).is_symlink() for name in MONITOR_FILES) and
            not (state/'security-restore-receipt.json').exists() and not (state/'security-restore-receipt.json').is_symlink(),
            'SECURITY_GUARD_MONITOR_ATTEMPT_ALREADY_RECORDED_REQUIRES_LIFECYCLE_REVIEW')
    require_controller_lock(SITE)
    before = monitor_snapshot(preservation,marker['release'],running=True)
    intent = {'schema_version':1,'kind':'SECURITY_OWNED_MONITOR_PAUSE_INTENT','identity':identity,
              'context_sha256':transfer.digest(context),'monitor':before}
    intent_sha = transfer.write_packet(state/MONITOR_FILES[0],intent,bounds)
    require_controller_lock(SITE)
    require(monitor_snapshot(preservation,marker['release'],expected_id=before['id'],running=True) == before,
            'SECURITY_GUARD_MONITOR_CHANGED_BEFORE_STOP')
    command(['docker','stop','--time','30',before['id']])
    stopped = monitor_snapshot(preservation,marker['release'],expected_id=before['id'],running=False)
    require(same_monitor(before,stopped) and stopped['state']['pid'] == 0 and
            stopped['state']['started_at'] == before['state']['started_at'],
            'SECURITY_GUARD_MONITOR_STOP_READBACK_REQUIRED')
    receipt = {'schema_version':1,'kind':'SECURITY_OWNED_MONITOR_STOPPED','identity':identity,
               'pause_intent_sha256':intent_sha,'monitor':stopped}
    stop_sha = transfer.write_packet(state/MONITOR_FILES[1],receipt,bounds)
    return {'intent':intent,'intent_sha256':intent_sha,'stopped':receipt,'stopped_sha256':stop_sha}


def restore_monitor(state, marker, identity, preservation, bounds, pause, security_receipt_sha):
    require_controller_lock(SITE)
    before = pause['stopped']['monitor']; cid = before['id']
    require(sha(protected_read(state/MONITOR_FILES[0])) == pause['intent_sha256'] and
            sha(protected_read(state/MONITOR_FILES[1])) == pause['stopped_sha256'] and
            monitor_snapshot(preservation,marker['release'],expected_id=cid,running=False) == before and
            sha(protected_read(state/'security-restore-receipt.json')) == security_receipt_sha,
            'SECURITY_GUARD_MONITOR_RESTORE_PREREQUISITES_CHANGED')
    intent = {'schema_version':1,'kind':'SECURITY_OWNED_MONITOR_RESTORE_INTENT','identity':identity,
              'stopped_receipt_sha256':pause['stopped_sha256'],'security_restore_receipt_sha256':security_receipt_sha,
              'monitor':before}
    intent_sha = transfer.write_packet(state/MONITOR_FILES[2],intent,bounds)
    require_controller_lock(SITE)
    require(monitor_snapshot(preservation,marker['release'],expected_id=cid,running=False) == before,
            'SECURITY_GUARD_MONITOR_CHANGED_BEFORE_START')
    command(['docker','start',cid])
    after = monitor_snapshot(preservation,marker['release'],expected_id=cid,running=True)
    require(same_monitor(before,after) and after['state']['pid'] > 0 and
            after['state']['started_at'] != before['state']['started_at'],
            'SECURITY_GUARD_MONITOR_START_READBACK_REQUIRED')
    require_controller_lock(SITE)
    receipt = {'schema_version':1,'kind':'SECURITY_OWNED_MONITOR_RESTORED','identity':identity,
        'restore_intent_sha256':intent_sha,'security_restore_receipt_sha256':security_receipt_sha,'monitor':after}
    return transfer.write_packet(state/MONITOR_FILES[3],receipt,bounds)


def run(role):
    require(os.geteuid() == 0 and socket.gethostname() == HOSTNAME, 'SECURITY_GUARD_FIXED_STAGING_ROOT_REQUIRED')
    marker = validate_marker(transfer.parse(protected_read(role/MARKER,private=False)))
    require(role == Path('/opt/darshan')/marker['release']/'backend', 'SECURITY_GUARD_CANONICAL_ROLE_ROOT_REQUIRED')
    role_sha = authenticate_role(role)
    addresses = json.loads(command(['ip','-j','-4','address']))
    require(any(v.get('local') == ADDRESS for item in addresses for v in item.get('addr_info',[])),
            'SECURITY_GUARD_FIXED_STAGING_ADDRESS_REQUIRED')
    require_controller_lock(SITE)
    state = STATE_ROOT/SITE/'replacement-transactions'/marker['transaction_id']
    require(stat.S_IMODE(state.stat().st_mode) == 0o700, 'SECURITY_GUARD_PRIVATE_TRANSACTION_REQUIRED')
    names = ('security-context.json','security-export-receipt.json','journal.json','database-split.json',
             'preservation.json','bootstrap-admission.json','security-source-recheck.json')
    raws = {name:protected_read(state/name) for name in names}
    values = {name:transfer.parse(raw) for name,raw in raws.items()}
    current = journal(raws['journal.json']); bootstrap = values['bootstrap-admission.json']
    require(re.fullmatch('[a-f0-9]{64}',str(bootstrap.get('manifest_sha256'))),'SECURITY_GUARD_PACKAGE_PIN_REQUIRED')
    contract_raw = protected_read(state/('package-'+bootstrap['manifest_sha256'])/'REPLACEMENT.json')
    require(sha(contract_raw) == marker['contract_sha256'], 'SECURITY_GUARD_SEALED_CONTRACT_CHANGED')
    contract = transfer.parse(contract_raw); context = values['security-context.json']; export = values['security-export-receipt.json']
    split, preservation = values['database-split.json'], values['preservation.json']
    identity = validate_records(marker,context,export,current,split,preservation,bootstrap,contract,role_sha)
    parent = current.get('supersession_parent',{})
    parent_path = STATE_ROOT/SITE/'replacement-transactions'/marker['parent_transaction_id']/'journal.json'
    require(parent.get('path') == str(parent_path), 'SECURITY_GUARD_SUPERSESSION_PARENT_REQUIRED')
    parent_raw = protected_read(parent_path); old = journal(parent_raw)
    require(sha(parent_raw) == parent.get('sha256') and old.get('identity') == parent.get('identity') and
            old['identity']['transaction_id'] == marker['parent_transaction_id'] and
            old['identity']['site'] == SITE and old['identity']['from_release'] == marker['from_release'] and
            old['identity']['to_release'] != marker['release'] and old.get('phase') == 'FAILED_PRE_DATABASE' and
            old.get('database_mutation_started') is False and old.get('database_split') is None and
            old.get('metadata_committed') is False and not old.get('last_effect') and not old.get('effect_receipts'),
            'SECURITY_GUARD_ORIGINAL_PARENT_CHANGED')
    authority = record(parent_path.with_name('journal.json.continuation.json'))
    require(authority == {'schema_version':2,'kind':'PRE_FENCE_RELEASE_SUPERSESSION','identity':old['identity'],
        'parent_sha256':parent['sha256'],'child_path':str(state/'journal.json'),'child_identity':identity,
        'policy_sha256':parent.get('policy_sha256')}, 'SECURITY_GUARD_ACTIVE_SUPERSESSION_CHANGED')
    fence = record(STATE_ROOT/SITE/'update-maintenance.json')
    require(fence == {'site':SITE,'transaction_id':marker['transaction_id']}, 'SECURITY_GUARD_MAINTENANCE_FENCE_CHANGED')
    recheck = values['security-source-recheck.json']
    require(recheck == {'status':'PASS','scope':'SECURITY_SOURCE_RECHECK_ONLY','packet_sha256':export['packet_sha256']},
            'SECURITY_GUARD_PRE_RETIREMENT_RECHECK_REQUIRED')
    preserved_files(preservation)
    witness = transfer.parse(protected_read(Path('/etc/darshan/sites')/SITE/'ordinary-authority/ordinary-witness.json',private=False))
    require(witness == dict(context['ordinary_witness'],version=1), 'SECURITY_GUARD_EXTERNAL_WITNESS_CHANGED')
    cid = current_storage(preservation,contract); bounds = contract['security_transfer_bounds']
    def psql(sql, *, database):return native_psql(cid,preservation,contract,bounds,sql,database=database)
    verify_native_split(psql,split,contract,bounds)
    packet = state/'security-identity.packet.json'
    bound_packet = transfer.read_packet(packet,export['packet_sha256'],context,bounds)
    require(bound_packet['projected_rows_sha256'] == export['rows_sha256'] and
            {k:len(v) for k,v in bound_packet['rows'].items()} == export['row_counts'],
            'SECURITY_GUARD_PACKET_RECEIPT_MISMATCH')
    for name,raw in raws.items():
        require(protected_read(state/name) == raw, 'SECURITY_GUARD_TRANSACTION_CHANGED_BEFORE_MONITOR_PAUSE')
    # Stop only the pinned new Data exporter; it otherwise opens an ordinary
    # monitoring connection to the application DB. No client-count exemption.
    pause = pause_monitor(state,marker,context,identity,preservation,bounds)
    receipt = {'schema_version':1,'kind':'SECURITY_RESTORE_BOUND_TO_REPLACEMENT','identity':identity,
        'context_sha256':transfer.digest(context),'packet_sha256':export['packet_sha256'],
        'rows_sha256':export['rows_sha256'],'database_split':{'old_oid':split['old_oid'],'new_oid':split['new_oid']},
        'monitor_pause_intent_sha256':pause['intent_sha256'],'monitor_stopped_receipt_sha256':pause['stopped_sha256'],
        'status':'PASS','scope':'SECURITY_PRESERVED_BEFORE_BOOTSTRAP_NOT_ACTIVATION'}
    path = state/'security-restore-receipt.json'
    for name,raw in raws.items():
        require(protected_read(state/name) == raw, 'SECURITY_GUARD_TRANSACTION_CHANGED_BEFORE_RESTORE')
    require_controller_lock(SITE)
    result = transfer.restore_security_identity(psql,database=split['new_database'],expected_new_oid=split['new_oid'],
        context=context,bounds=bounds,packet_path=packet,packet_sha256=export['packet_sha256'])
    require(result.get('status') == 'PASS','SECURITY_GUARD_ACTUAL_RESTORE_PASS_REQUIRED')
    verify_native_split(psql,split,contract,bounds)
    require_controller_lock(SITE)
    receipt_sha = transfer.write_packet(path,receipt,bounds)
    restore_monitor(state,marker,identity,preservation,bounds,pause,receipt_sha)
    return receipt


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 1, 'SECURITY_GUARD_NO_PATH_OR_POLICY_OVERRIDES')
        result = run(Path(__file__).absolute().parent)
        print(json.dumps(result,sort_keys=True))
    except Exception as error:
        reason = str(error) if isinstance(error,transfer.TransferRefused) else 'SECURITY_GUARD_NATIVE_FAILURE'
        print(json.dumps({'status':'BLOCKED','reason':reason,'activation_performed':False}))
        raise SystemExit(2)

"""Bounded EXTERNAL_SIDECAR protocol; signed summaries alone are insufficient.

The approved native observer attests actual execution. This verifier independently
checks that signed receipt's artifact closure, actual backup bytes, database
catalog/ledger observations, object manifests, isolation and measurements. The
producer performs no restore and no signing. Missing qualified observer receipts
or independent recovery approval always blocks. Local sets never become off-host
protection through naming or a signature.
"""
import datetime
import hashlib
import importlib.util
import ipaddress
import math
from pathlib import Path
import re
from urllib.parse import urlsplit

from .crypto import (EvidenceRefused, HASH, canonical_hash, external_key, parse, payload,
                     read, relative, require, verify_signed, file_hash)

PROTOCOL = 'DARSHAN_EXTERNAL_SIDECAR_RESTORE_V1'
BASE_ROLES = {'backup_manifest','source_database','restored_database','source_objects','restored_objects',
              'target_runtime','target_before','command_receipts','application_checks'}
STEPS = ['VERIFY_SOURCE_MANIFEST','VERIFY_TARGET_ISOLATION','RESTORE_DATABASE','RESTORE_OBJECTS',
         'OBSERVE_DATABASE','OBSERVE_OBJECTS','CHECK_APPLICATION']
# Same durable selection as server src/deployment/backup-contract.ts v1.
BUCKETS = {'media-source','media-ready','media-thumbnails','device-screenshots','logs-audit',
           'logs-system','logs-auth','logs-heartbeats','logs-proof-of-play','archives'}
PRODUCTION_BUCKETS = BUCKETS | {'media-staging'}


def _object(value, fields, reason):
    require(isinstance(value, dict) and set(value) == set(fields), reason)
    return value


def _integer(value, minimum=0):
    return type(value) is int and minimum <= value <= 9007199254740991


def _timestamp(value):
    require(isinstance(value, str), 'RECOVERY_TIMESTAMP_REQUIRED')
    try:
        result = datetime.datetime.fromisoformat(value.replace('Z','+00:00'))
    except ValueError:
        raise EvidenceRefused('RECOVERY_TIMESTAMP_INVALID') from None
    require(result.tzinfo is not None, 'TIMEZONE_AWARE_RECOVERY_TIMESTAMP_REQUIRED')
    return result


def _pin(value):
    return isinstance(value, str) and HASH.fullmatch(value) is not None


def _policy(document, release_key, release_pin, expected_policy_sha256, now, forbidden, expected_context):
    policy = verify_signed(document, release_key, release_pin, forbidden)
    require(_pin(expected_policy_sha256) and canonical_hash(policy) == expected_policy_sha256, 'SIGNED_RECOVERY_POLICY_DIGEST_MISMATCH')
    _object(expected_context,('site','environment','operation','data_mode','release','descriptor_sha256'),'INDEPENDENT_SITE_OPERATION_CONTEXT_REQUIRED')
    require(all(policy.get(key)==value for key,value in expected_context.items()),'RECOVERY_SITE_ENVIRONMENT_OPERATION_CONTEXT_MISMATCH')
    _object(policy, ('policy_version','backup_mode','site','environment','operation','data_mode','release',
        'descriptor_sha256','valid_from','valid_until','interval_hours','retention_days','max_evidence_age_seconds',
        'max_rpo_seconds','max_rto_seconds','off_host_required','source','recovery_authority_sha256',
        'approved_collector_sha256','approved_targets','production_container_ids',
        'cache_jobs_required',*([key for key in ('observer_authority_sha256','independent_observer_required') if key in policy])), 'COMPLETE_SIGNED_RECOVERY_POLICY_REQUIRED')
    require(policy['policy_version'] == 1 and type(policy['policy_version']) is int and policy['backup_mode'] == 'EXTERNAL_SIDECAR', 'EXTERNAL_SIDECAR_POLICY_REQUIRED')
    require(isinstance(policy['site'], str) and re.fullmatch('[a-z0-9][a-z0-9-]{0,62}',policy['site']) and policy['environment'] in ('qa','staging','production'), 'RECOVERY_SITE_ENVIRONMENT_REQUIRED')
    modes = {'keep-data':('update','verify'),'reset':('reset','verify'),'full-recovery':('recover','verify')}
    require(policy['data_mode'] in modes and policy['operation'] in modes[policy['data_mode']], 'RECOVERY_OPERATION_MODE_MISMATCH')
    require(isinstance(policy['release'], str) and policy['release'] and _pin(policy['descriptor_sha256']), 'RECOVERY_RELEASE_DESCRIPTOR_REQUIRED')
    require(_timestamp(policy['valid_from']) <= now <= _timestamp(policy['valid_until']), 'RECOVERY_POLICY_NOT_CURRENT')
    require(policy['interval_hours'] == 24 and type(policy['interval_hours']) is int and policy['retention_days'] == 30 and type(policy['retention_days']) is int, 'SIDECAR_DAILY_RETENTION_POLICY_REQUIRED')
    require(_integer(policy['max_evidence_age_seconds'],1) and policy['max_evidence_age_seconds'] <= 86400 and
            _integer(policy['max_rpo_seconds'],1) and _integer(policy['max_rto_seconds'],1), 'BOUNDED_RECOVERY_OBJECTIVES_REQUIRED')
    require(type(policy['off_host_required']) is bool and type(policy['cache_jobs_required']) is bool and
            (policy['data_mode'] != 'full-recovery' or policy['cache_jobs_required']), 'MODE_SPECIFIC_RECOVERY_SCOPE_REQUIRED')
    for field in ('recovery_authority_sha256','approved_collector_sha256'):
        require(_pin(policy[field]), 'APPROVED_RECOVERY_AUTHORITIES_REQUIRED')
    require(policy['recovery_authority_sha256']!=release_pin,'RECOVERY_AUTHORITY_MUST_BE_INDEPENDENT_OF_RELEASE')
    require(type(policy.get('independent_observer_required',False)) is bool and
            _pin(policy.get('observer_authority_sha256',policy['recovery_authority_sha256'])), 'APPROVED_RESTORE_OBSERVER_REQUIRED')
    if policy.get('independent_observer_required',False):
        require(policy.get('observer_authority_sha256') and policy['observer_authority_sha256'] != policy['recovery_authority_sha256'], 'SIGNED_POLICY_REQUIRES_DISTINCT_RESTORE_OBSERVER')
    source = _object(policy['source'], ('kind','location','host_id','database'), 'SIGNED_BACKUP_SOURCE_REQUIRED')
    require(source['kind'] in ('LOCAL_SIDECAR','OFF_HOST_COPY') and isinstance(source['location'], str) and source['location'], 'BACKUP_SOURCE_KIND_REQUIRED')
    require(not policy['off_host_required'] or source['kind'] == 'OFF_HOST_COPY', 'LOCAL_BACKUP_IS_NOT_OFF_HOST_PROTECTION')
    if source['kind'] == 'LOCAL_SIDECAR':
        require(source['location'] == '/var/lib/darshan/backups/' + policy['site'], 'SITE_LOCAL_SIDECAR_PATH_REQUIRED')
    else:
        uri = urlsplit(source['location'])
        host=(uri.hostname or '').lower().rstrip('.')
        local=host=='localhost' or host.endswith('.localhost') or host=='localhost.localdomain' or host.endswith('.localhost.localdomain')
        try:
            address=ipaddress.ip_address(host)
            mapped=getattr(address,'ipv4_mapped',None)
            local=local or address.is_loopback or address.is_unspecified or bool(mapped and (mapped.is_loopback or mapped.is_unspecified))
        except ValueError:
            local=local or all(part.isdigit() for part in host.split('.'))
        require(uri.scheme in ('https','s3') and host and not local and uri.username is None and uri.password is None and not uri.query and not uri.fragment, 'INDEPENDENT_OFF_HOST_LOCATION_REQUIRED')
        raise EvidenceRefused('SIDECAR_OFF_HOST_RETRIEVAL_ADAPTER_NOT_QUALIFIED')
    require(_pin(source['host_id']), 'PRODUCTION_SOURCE_HOST_IDENTITY_REQUIRED')
    database = _object(source['database'], ('name','owner','oid'), 'SOURCE_DATABASE_IDENTITY_REQUIRED')
    require(all(isinstance(database[k], str) and re.fullmatch('[a-zA-Z_][a-zA-Z0-9_]{0,62}', database[k]) for k in ('name','owner')) and _integer(database['oid'],1), 'SOURCE_DATABASE_IDENTITY_REQUIRED')
    require(isinstance(policy['approved_targets'], list) and policy['approved_targets'] and isinstance(policy['production_container_ids'], list) and all(_pin(v) for v in policy['production_container_ids']), 'APPROVED_ISOLATED_TARGETS_REQUIRED')
    ids = set()
    for target in policy['approved_targets']:
        _object(target, ('id','host_id','postgres_image_id','object_image_id'), 'COMPLETE_APPROVED_TARGET_REQUIRED')
        require(isinstance(target['id'], str) and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{2,127}',target['id']) and target['id'] not in ids and _pin(target['host_id']) and target['host_id'] != source['host_id'] and all(isinstance(target[k],str) and re.fullmatch('sha256:[a-f0-9]{64}',target[k]) for k in ('postgres_image_id','object_image_id')), 'ISOLATED_TARGET_IDENTITY_MISMATCH')
        ids.add(target['id'])
    return policy


def _closure(root, expected):
    actual = set()
    root = Path(root).absolute()
    require(root.is_dir() and all(not p.is_symlink() for p in (root,*root.parents)), 'CANONICAL_RECOVERY_DIRECTORY_REQUIRED')
    for path in root.rglob('*'):
        require(not path.is_symlink() and (path.is_dir() or path.is_file()), 'UNSAFE_RECOVERY_CLOSURE')
        if path.is_file(): actual.add(path.relative_to(root).as_posix())
    require(actual == set(expected), 'RECOVERY_ARTIFACT_CLOSURE_MISMATCH')


def _backup(root, manifest):
    require(read(Path(root)/'SHA256SUMS') == manifest, 'RESTORED_BACKUP_MANIFEST_BYTES_MISMATCH')
    seen = {}
    for line in manifest.decode().splitlines():
        match = re.fullmatch('([a-f0-9]{64})  (.+)',line)
        require(match is not None, 'SIDECAR_CHECKSUM_MANIFEST_REQUIRED')
        digest, name = match.groups(); relative(name)
        require(name not in seen and name != 'SHA256SUMS', 'DUPLICATE_OR_RESERVED_BACKUP_PATH')
        require(name in ('postgres.dump','metadata.env','minio-buckets.txt') or name.startswith('minio/'), 'UNEXPECTED_SIDECAR_BACKUP_MEMBER')
        seen[name] = digest
    require({'postgres.dump','metadata.env','minio-buckets.txt'} <= set(seen), 'COMPLETE_SIDECAR_BACKUP_SET_REQUIRED')
    _closure(root, set(seen)|{'SHA256SUMS'})
    for name, digest in seen.items():
        require(file_hash(Path(root)/name) == digest, 'SIDECAR_BACKUP_PAYLOAD_TAMPERED')
    metadata={}
    for line in read(Path(root)/'metadata.env').decode().splitlines():
        require('=' in line,'SIDECAR_METADATA_INVALID')
        key,value=line.split('=',1); require(key not in metadata,'DUPLICATE_SIDECAR_METADATA_KEY'); metadata[key]=value
    require(set(metadata)=={'BACKUP_FORMAT','BACKUP_DATE','CREATED_AT_UTC','POSTGRES_DATABASE','POSTGRES_HOST',
        'MINIO_ENDPOINT','RETENTION_DAYS','BACKUP_SCHEDULE_TIME','BACKUP_SCHEDULE_TIMEZONE'} and
        metadata['BACKUP_FORMAT']=='DARSHAN_SIMPLE_BACKUP_V1' and metadata['RETENTION_DAYS']=='30' and
        metadata['BACKUP_SCHEDULE_TIME']=='00:00' and metadata['BACKUP_SCHEDULE_TIMEZONE']=='Asia/Kolkata',
        'AUTHORITATIVE_SIDECAR_METADATA_REQUIRED')
    buckets=read(Path(root)/'minio-buckets.txt').decode().splitlines()
    require(buckets and len(set(buckets))==len(buckets) and set(buckets)<=PRODUCTION_BUCKETS and BUCKETS<=set(buckets),
        'COMPLETE_DURABLE_SOURCE_BUCKET_SET_REQUIRED')
    for bucket in buckets:
        path=Path(root)/'minio'/bucket
        require(path.is_dir() and not path.is_symlink(),'SIDECAR_BUCKET_DIRECTORY_MISSING')
    return seen,metadata,sorted(buckets)


def _objects(value):
    _object(value,('buckets','objects'),'COMPLETE_BUCKET_AND_OBJECT_INVENTORY_REQUIRED')
    buckets=value['buckets']
    require(isinstance(buckets,list) and all(isinstance(bucket,str) for bucket in buckets) and
        len(set(buckets))==len(buckets) and set(buckets)<=PRODUCTION_BUCKETS and BUCKETS<=set(buckets),
        'COMPLETE_DURABLE_RESTORED_BUCKET_SET_REQUIRED')
    value=value['objects']; require(isinstance(value, list), 'COMPLETE_OBJECT_INVENTORY_REQUIRED')
    seen, result = set(), []
    for item in value:
        _object(item, ('bucket','key','bytes','sha256'), 'COMPLETE_OBJECT_ENTRY_REQUIRED')
        require(item['bucket'] in BUCKETS and isinstance(item['key'],str) and item['key'] and not item['key'].startswith('/') and '\\' not in item['key'] and all(part not in ('','.','..') for part in item['key'].split('/')) and not any(ord(c)<32 or ord(c)==127 for c in item['key']) and (item['bucket'] != 'archives' or item['key'].startswith('logs/')), 'OBJECT_OUTSIDE_AUTHORITATIVE_BACKUP_CONTRACT')
        require(_integer(item['bytes']) and _pin(item['sha256']), 'OBJECT_SIZE_OR_HASH_REQUIRED')
        identity=(item['bucket'],item['key']); require(identity not in seen,'DUPLICATE_OBJECT_IDENTITY'); seen.add(identity)
        result.append(item)
    return sorted(result,key=lambda row:(row['bucket'],row['key'])),sorted(buckets)


def _database(raw, identity):
    path = Path(__file__).resolve().parents[2]/'scripts/single-vm/database_fingerprint.py'
    spec = importlib.util.spec_from_file_location('darshan_recovery_database_fingerprint',path)
    helper = importlib.util.module_from_spec(spec); spec.loader.exec_module(helper)
    result = helper.validate_and_fingerprint(raw,expected_database=identity['name'],expected_owner=identity['owner'],expected_oid=identity['oid'])
    require(result['status']=='PASS','RESTORED_DATABASE_SCHEMA_LEDGER_UNVERIFIED')
    return result


def _prepare(policy_document, artifact_root, backup_root, release_key, release_pin,
             expected_policy_sha256, observer_key, recovery_key, now, expected_context):
    now = now or datetime.datetime.now(datetime.timezone.utc)
    require(isinstance(now,datetime.datetime) and now.tzinfo is not None,'RECOVERY_VALIDATION_CLOCK_REQUIRED')
    forbidden=(artifact_root,backup_root)
    policy = _policy(policy_document,release_key,release_pin,expected_policy_sha256,now,forbidden,expected_context)
    external_key(recovery_key,policy['recovery_authority_sha256'],forbidden)
    receipt_bytes=read(Path(artifact_root)/'restore-receipt.json')
    receipt=verify_signed(parse(receipt_bytes),observer_key or recovery_key,policy.get('observer_authority_sha256',policy['recovery_authority_sha256']),forbidden)
    _object(receipt,('receipt_version','receipt_type','execution_class','collector_sha256','policy_sha256',
        'run_id','backup_set_id','source_location','target_id','started_at','completed_at','recovery_point_at',
        'elapsed_milliseconds','restored_database','artifacts'), 'ACTUAL_RESTORE_RECEIPT_REQUIRED')
    require(type(receipt['receipt_version']) is int and receipt['receipt_version']==1 and receipt['receipt_type']=='ACTUAL_ISOLATED_RESTORE' and receipt['execution_class']=='NATIVE' and receipt['collector_sha256']==policy['approved_collector_sha256'] and receipt['policy_sha256']==expected_policy_sha256, 'APPROVED_NATIVE_RESTORE_OBSERVER_REQUIRED')
    require(all(isinstance(receipt[k],str) and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{2,127}',receipt[k]) for k in ('run_id','backup_set_id')), 'RESTORE_RUN_IDENTITIES_REQUIRED')
    require(receipt['source_location']==policy['source']['location'],'RESTORE_SOURCE_POLICY_MISMATCH')
    targets=[t for t in policy['approved_targets'] if t['id']==receipt['target_id']]
    require(len(targets)==1,'APPROVED_ISOLATED_TARGET_REQUIRED'); target=targets[0]
    artifacts=receipt['artifacts']; require(isinstance(artifacts,list),'RAW_RESTORE_ARTIFACTS_REQUIRED')
    roles={}; names=set()
    for item in artifacts:
        _object(item,('role','path','sha256','bytes'),'COMPLETE_RESTORE_ARTIFACT_BINDING_REQUIRED')
        require(isinstance(item['role'],str) and item['role'] not in roles and _pin(item['sha256']) and _integer(item['bytes']),'DUPLICATE_OR_INVALID_RESTORE_ARTIFACT')
        relative(item['path']); require(item['path'] not in names and item['path']!='restore-receipt.json','DUPLICATE_RESTORE_ARTIFACT_PATH')
        data=read(Path(artifact_root)/item['path']); require(len(data)==item['bytes'] and hashlib.sha256(data).hexdigest()==item['sha256'],'RESTORE_ARTIFACT_DIGEST_MISMATCH')
        roles[item['role']]=data; names.add(item['path'])
    required=BASE_ROLES|({'cache_jobs'} if policy['cache_jobs_required'] else set())
    require(set(roles)==required,'COMPLETE_MODE_SPECIFIC_RESTORE_ARTIFACTS_REQUIRED')
    _closure(artifact_root,names|{'restore-receipt.json'}); backup_files,metadata,backup_buckets=_backup(backup_root,roles['backup_manifest'])
    require(metadata['POSTGRES_DATABASE']==policy['source']['database']['name'] and
        _timestamp(metadata['CREATED_AT_UTC'])==_timestamp(receipt['recovery_point_at']), 'BACKUP_DATABASE_OR_RECOVERY_POINT_MISMATCH')
    require(receipt['backup_set_id']=='backup-'+metadata['BACKUP_DATE'] and
        datetime.date.fromisoformat(metadata['BACKUP_DATE']).isoformat()==metadata['BACKUP_DATE'],'SIDECAR_BACKUP_SET_IDENTITY_MISMATCH')
    observations={k:parse(v) for k,v in roles.items() if k!='backup_manifest'}
    source_db=_database(observations['source_database'],policy['source']['database'])
    restored_identity=_object(receipt['restored_database'],('name','owner','oid'),'RESTORED_DATABASE_IDENTITY_REQUIRED')
    require(_integer(restored_identity['oid'],1) and all(isinstance(restored_identity[k],str) and re.fullmatch('[a-zA-Z_][a-zA-Z0-9_]{0,62}',restored_identity[k]) for k in ('name','owner')),'RESTORED_DATABASE_IDENTITY_REQUIRED')
    restored_db=_database(observations['restored_database'],restored_identity)
    require(source_db['schema_sha256']==restored_db['schema_sha256'] and source_db['ledger_sha256']==restored_db['ledger_sha256'],'RESTORED_SCHEMA_OR_LEDGER_MISMATCH')
    require(all(source_db['database'][key]==restored_db['database'][key] for key in
        ('owner','encoding','collation','ctype','locale_provider','server_version','server_version_num')),
        'RESTORED_DATABASE_OWNER_LOCALE_OR_ENGINE_INCOMPATIBLE')
    source_objects,source_buckets=_objects(observations['source_objects']); restored_objects,restored_buckets=_objects(observations['restored_objects'])
    require(source_buckets==backup_buckets,'SOURCE_BUCKET_OBSERVATION_DIFFERS_FROM_BACKUP_MANIFEST')
    require(source_objects==restored_objects,'RESTORED_OBJECT_CONTENT_MISMATCH')
    object_files={'minio/'+row['bucket']+'/'+row['key']:row for row in source_objects}
    require(_integer(sum(row['bytes'] for row in source_objects)),'SAFE_INTEGER_OBJECT_TOTAL_REQUIRED')
    require(set(object_files)=={name for name in backup_files if name.startswith('minio/')},'SOURCE_OBJECT_INVENTORY_INCOMPLETE')
    require(all(row['sha256']==backup_files[name] and (Path(backup_root)/name).stat().st_size==row['bytes'] for name,row in object_files.items()),'SOURCE_OBJECT_INVENTORY_NOT_BOUND_TO_BACKUP_BYTES')
    before=_object(observations['target_before'],('database_user_tables','object_count'),'EMPTY_ISOLATED_TARGET_OBSERVATION_REQUIRED')
    require(all(type(before[key]) is int and before[key]==0 for key in before),'RESTORE_TARGET_WAS_NOT_EMPTY')
    runtime=observations['target_runtime']; require(isinstance(runtime,list) and len(runtime)==2,'ACTUAL_ISOLATED_RUNTIME_INSPECTION_REQUIRED')
    ids=set()
    for item, image in zip(sorted(runtime,key=lambda i:i.get('role','')), (target['object_image_id'],target['postgres_image_id'])):
        _object(item,('role','host_id','id','image_id','network_mode','published_ports','mounts','owned_run_id'),'COMPLETE_TARGET_RUNTIME_IDENTITY_REQUIRED')
        require(item['role'] in ('object','postgres') and item['host_id']==target['host_id'] and _pin(item['id']) and item['id'] not in ids and item['id'] not in policy['production_container_ids'] and item['image_id']==image and item['network_mode']=='none' and item['published_ports']==[] and item['owned_run_id']==receipt['run_id'],'TARGET_IS_NOT_APPROVED_ISOLATED_RUNTIME')
        ids.add(item['id']); require(isinstance(item['mounts'],list),'TARGET_MOUNT_INSPECTION_REQUIRED')
        for mount in item['mounts']:
            require(isinstance(mount,dict) and isinstance(mount.get('Destination'),str) and
                mount['Destination'].startswith('/') and '..' not in mount['Destination'].split('/') and
                '//' not in mount['Destination'] and '/./' not in mount['Destination'],'CANONICAL_TARGET_MOUNT_DESTINATION_REQUIRED')
            require(isinstance(mount,dict) and (mount.get('Type')=='tmpfs' or mount.get('Type')=='bind' and mount.get('RW') is False and isinstance(mount.get('Destination'),str) and mount['Destination'].startswith('/input/')),'TARGET_PERSISTENT_OR_PRODUCTION_STORAGE_REFUSED')
    require({item['role'] for item in runtime}=={'object','postgres'},'EXACT_ISOLATED_RUNTIME_ROLES_REQUIRED')
    started=_timestamp(receipt['started_at']); completed=_timestamp(receipt['completed_at']); recovery_point=_timestamp(receipt['recovery_point_at'])
    require(recovery_point<=started<=completed<=now+datetime.timedelta(minutes=5) and now-completed<=datetime.timedelta(seconds=policy['max_evidence_age_seconds']),'RESTORE_EVIDENCE_STALE_OR_FUTURE')
    rto=(completed-started).total_seconds(); rpo=(now-recovery_point).total_seconds()
    require(0<=rpo<=policy['max_rpo_seconds'] and rto<=policy['max_rto_seconds'] and _integer(receipt['elapsed_milliseconds']) and abs(receipt['elapsed_milliseconds']/1000-rto)<=1,'ACTUAL_RESTORE_RPO_RTO_NOT_SATISFIED')
    commands=observations['command_receipts']; expected_steps=STEPS+(['RESTORE_OR_RECONSTRUCT_CACHE_JOBS'] if policy['cache_jobs_required'] else [])
    require(isinstance(commands,list) and len(commands)==len(expected_steps),'ACTUAL_RESTORE_COMMAND_RECEIPTS_REQUIRED')
    outputs={'VERIFY_SOURCE_MANIFEST':'backup_manifest','VERIFY_TARGET_ISOLATION':'target_runtime',
        'OBSERVE_DATABASE':'restored_database','OBSERVE_OBJECTS':'restored_objects','CHECK_APPLICATION':'application_checks',
        'RESTORE_OR_RECONSTRUCT_CACHE_JOBS':'cache_jobs'}
    previous=started
    for command,step in zip(commands,expected_steps):
        _object(command,('step','exit_code','started_at','completed_at','tool_sha256','stdout_sha256','stderr_sha256'),'COMPLETE_NATIVE_COMMAND_RECEIPT_REQUIRED')
        require(command['step']==step and type(command['exit_code']) is int and command['exit_code']==0 and command['tool_sha256']==policy['approved_collector_sha256'] and all(_pin(command[k]) for k in ('stdout_sha256','stderr_sha256')) and previous<=_timestamp(command['started_at'])<=_timestamp(command['completed_at'])<=completed,'RESTORE_STEP_NOT_ACTUALLY_SUCCESSFUL')
        previous=_timestamp(command['completed_at'])
        if step in outputs:
            require(command['stdout_sha256']==hashlib.sha256(roles[outputs[step]]).hexdigest(),'RESTORE_OBSERVATION_OUTPUT_NOT_BOUND_TO_ARTIFACT')
    checks=_object(observations['application_checks'],('unfinished_backups','unfinished_uploads','object_database_consistent'),'RESTORED_APPLICATION_CHECKS_REQUIRED')
    require(type(checks['unfinished_backups']) is int and checks['unfinished_backups']==0 and type(checks['unfinished_uploads']) is int and checks['unfinished_uploads']==0 and checks['object_database_consistent'] is True,'RESTORED_APPLICATION_CONSISTENCY_FAILED')
    if policy['cache_jobs_required']:
        cache=_object(observations['cache_jobs'],('method','native_verifier_sha256','pending_jobs_reconciled','cache_restored_or_reconstructed','fresh_guarded_media_required'),'QUALIFIED_CACHE_JOB_RECONSTRUCTION_REQUIRED')
        require(cache['method'] in ('RESTORED','QUALIFIED_RECONSTRUCTION') and cache['native_verifier_sha256']==policy['approved_collector_sha256'] and all(cache[k] is True for k in ('pending_jobs_reconciled','cache_restored_or_reconstructed','fresh_guarded_media_required')),'FULL_RECOVERY_CACHE_JOB_SCOPE_UNVERIFIED')
    return {'evidence_version':3,'protocol':PROTOCOL,'backup_mode':'EXTERNAL_SIDECAR',
        'site_name':policy['site'],'environment':policy['environment'],'operation':policy['operation'],
        'data_mode':policy['data_mode'],'release':policy['release'],'descriptor_sha256':policy['descriptor_sha256'],
        'policy_sha256':expected_policy_sha256,'restore_verified':True,'verified_at':receipt['completed_at'],
        'target_id':receipt['target_id'],'restored_from_run_id':receipt['run_id'],'backup_set_id':receipt['backup_set_id'],
        'source_protection':policy['source']['kind'],'manifest_sha256':hashlib.sha256(roles['backup_manifest']).hexdigest(),
        'backup_interval_hours':24,'retention_days':30,
        'source_database_fingerprint_sha256':source_db['fingerprint_sha256'],
        'restored_database_fingerprint_sha256':restored_db['fingerprint_sha256'],
        'database_schema_sha256':source_db['schema_sha256'],'migration_ledger_sha256':source_db['ledger_sha256'],
        'object_restore':{'object_count':len(restored_objects),'total_bytes':sum(v['bytes'] for v in restored_objects),'inventory_sha256':canonical_hash(restored_objects)},
        'restored_durable_buckets':sorted(BUCKETS),
        'application_checks':checks,'cache_jobs_required':policy['cache_jobs_required'],
        'recovery_point_at':receipt['recovery_point_at'],'restore_started_at':receipt['started_at'],
        'restore_completed_at':receipt['completed_at'],'rto_seconds':math.ceil(rto),
        'rpo_seconds_at_restore':math.ceil((started-recovery_point).total_seconds()),
        'restore_receipt_sha256':hashlib.sha256(receipt_bytes).hexdigest(),
        'artifacts_sha256':canonical_hash(artifacts),'collector_sha256':policy['approved_collector_sha256']}


def prepare_unsigned_evidence(policy_document, artifact_root, backup_root, release_key, release_pin,
        expected_policy_sha256, observer_key=None, recovery_key=None, now=None, expected_context=None):
    """Produce signable bytes only from approved native receipts and raw artifacts."""
    try:
        unsigned=_prepare(policy_document,artifact_root,backup_root,release_key,release_pin,expected_policy_sha256,observer_key,recovery_key,now,expected_context)
        return {'status':'READY_FOR_INDEPENDENT_SIGNATURE','unsigned_evidence':unsigned,
            'runtime_actions_enabled':False,'actual_target_qualification':'NOT CLAIMED BY THIS PRODUCER'}
    except (EvidenceRefused,OSError,ValueError,TypeError,KeyError,AttributeError,UnicodeError) as error:
        return {'status':'BLOCKED','reason':str(error) if isinstance(error,EvidenceRefused) else 'INVALID_OR_INCOMPLETE_RESTORE_EVIDENCE','runtime_actions_enabled':False}


def verify_evidence(document, policy_document, artifact_root, backup_root, release_key, release_pin,
        expected_policy_sha256, observer_key=None, recovery_key=None, now=None, expected_context=None):
    """Require independent approval and recompute every signed evidence binding."""
    try:
        unsigned=_prepare(policy_document,artifact_root,backup_root,release_key,release_pin,expected_policy_sha256,observer_key,recovery_key,now,expected_context)
        policy=payload(policy_document)
        actual=verify_signed(document,recovery_key,policy['recovery_authority_sha256'],(artifact_root,backup_root))
        require(actual==unsigned,'SIGNED_RECOVERY_EVIDENCE_DOES_NOT_MATCH_ACTUAL_RECEIPTS')
        return {'status':'PASS','scope':'EXTERNAL_SIDECAR_RESTORE_EVIDENCE_ONLY','protocol':PROTOCOL,
            'site':unsigned['site_name'],'environment':unsigned['environment'],'data_mode':unsigned['data_mode'],
            'policy_sha256':expected_policy_sha256,'evidence_sha256':canonical_hash(actual),
            'source_protection':unsigned['source_protection'],'runtime_actions_enabled':False}
    except (EvidenceRefused,OSError,ValueError,TypeError,KeyError,AttributeError,UnicodeError) as error:
        return {'status':'BLOCKED','reason':str(error) if isinstance(error,EvidenceRefused) else 'INVALID_OR_INCOMPLETE_RESTORE_EVIDENCE','runtime_actions_enabled':False}

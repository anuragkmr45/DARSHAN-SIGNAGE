"""Signed, fixed-state admission to the existing retained-database rollback.

Not a forward-bootstrap retry. Original signed controller, SQL, role and health
checks perform every effect. This adapter adds admission and immutable evidence.
"""
import argparse
import base64
from contextlib import contextmanager
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys

TX = 'replacement-20261212-580acf7-r2-successor'
SPLIT = {'old_oid': 16384, 'new_oid': 74890}
NESTED = '2738ef6e9b38f738a8cdf61102209217f7ed38abfc9a88080b9b0f8f7c1fea1b'
FAILED_STDOUT = 'b711534ad5a026cf64a34b84180488c2e0f2975584a92d1ca777cace5869ee3b'
KIND = 'darshan.retained-database-recovery.20261212.v1'
EFFECTS = {'PERSISTENT_UNIT_GUARD', 'ARM_MAINTENANCE_FENCE',
    'DISABLE_OLD_RESTART_POLICIES', 'STOP_OLD_NONSTORAGE', 'CAPTURE_PAIRING_SECURITY',
    'DATABASE_REINITIALIZATION', 'RESET_APPROVED_VALKEY'}

class RecoveryRefused(ValueError): pass
def require(ok, reason):
    if not ok: raise RecoveryRefused(reason)
def sha(data): return hashlib.sha256(data).hexdigest()

def require_failed_record(record):
    require(record.get('phase') == 'RECOVERY_REQUIRED' and
        record.get('database_mutation_started') is True and
        record.get('metadata_committed') is False and
        record.get('last_effect') == 'BOOTSTRAP_FRESH_ROLES' and
        record.get('error_class') == 'HostRefused' and record.get('database_split') == SPLIT,
        'EXACT_FAILED_BOOTSTRAP_DATABASE_BOUNDARY_REQUIRED')
    require(set(record.get('effect_receipts', {})) == EFFECTS and
        record.get('database_recovery_receipt') is None,
        'UNKNOWN_OR_ALREADY_RECOVERED_EFFECT_REFUSED')

def require_failed_command(value, state):
    require(value.get('argv') == ['bash', str(state/('package-'+NESTED)/'activate-replacement-database.sh'), str(state)] and
        value.get('exit_code') == 2 and value.get('stdout_bytes') == 85 and
        value.get('stdout_sha256') == FAILED_STDOUT and value.get('stderr_bytes') == 0 and
        value.get('stderr_sha256') == sha(b''), 'EXACT_CAPTURED_BOOTSTRAP_FAILURE_REQUIRED')

def authenticate(root, expected):
    """Authenticate all code before importing it; external trust is mandatory."""
    root = Path(root).absolute()
    # Bootstrap authenticates this file. No other packet Python executes yet.
    module_path = root/'checker_correction.py'
    require(sha(module_path.read_bytes()) == '73ad7d626c8ed3b032cc4423e3034b818a670d5f1f2d80d0993a9d4d6a57b029',
        'ORIGINAL_LOADER_PIN_REQUIRED')
    spec = importlib.util.spec_from_file_location('signed_original_loader', module_path)
    c = importlib.util.module_from_spec(spec); spec.loader.exec_module(c)
    key = '/etc/darshan/trust/release-signing.pem'
    require(sha(c.crypto(['openssl','pkey','-pubin','-in',key,'-outform','DER'])) == c.PIN,
        'INDEPENDENT_RECOVERY_TRUST_REQUIRED')
    manifest = c.raw(root/'RECOVERY_SHA256SUMS.txt')
    require(sha(manifest) == expected, 'RECOVERY_MANIFEST_MISMATCH')
    c.crypto(['openssl','dgst','-sha256','-verify',key,'-signature',str(root/'RECOVERY_SHA256SUMS.sig'),str(root/'RECOVERY_SHA256SUMS.txt')])
    entries = {}
    for line in manifest.decode().splitlines():
        m = re.fullmatch(r'([a-f0-9]{64})  ([A-Za-z0-9_.-]+)', line)
        require(m is not None and m[2] not in entries, 'INVALID_RECOVERY_MANIFEST')
        entries[m[2]] = m[1]
        require(sha(c.raw(root/m[2])) == m[1], 'RECOVERY_FILE_CHANGED:'+m[2])
    require(set(entries) == {'Recover-Staging.sh','bootstrap_recovery.py','checker_correction.py','POLICY.json','README.md'},
        'EXACT_RECOVERY_CLOSURE_REQUIRED')
    require({p.name for p in root.iterdir()} == set(entries)|{'RECOVERY_SHA256SUMS.txt','RECOVERY_SHA256SUMS.sig'},
        'EXTRA_RECOVERY_FILE')
    for p in (root, *root.parents, *root.iterdir()):
        s = p.lstat()
        require(not p.is_symlink() and s.st_uid == 0 and not s.st_mode & 0o022,
            'ROOT_OWNED_RECOVERY_INPUT_REQUIRED:'+str(p))
    policy = c.parse(c.raw(root/'POLICY.json'))
    require(policy == {'kind':KIND,'site':'pxe-drdo-single','environment':'staging',
        'address':'192.168.128.74','transaction_id':TX,'original_manifest_sha256':c.OUTER,
        'nested_manifest_sha256':NESTED,'allowed_phase':'RECOVERY_REQUIRED','last_effect':'BOOTSTRAP_FRESH_ROLES',
        'old_oid':16384,'new_oid':74890,'operation':'restore-original-only',
        'container_discovery':'full-id-listing-only-v1',
        'authorization_ref':'operator-chat:20261212-signed-recovery',
        'valid_until':'2026-12-18T23:59:59+05:30'}, 'EXACT_SIGNED_RECOVERY_POLICY_REQUIRED')
    require(datetime.datetime.now(datetime.timezone.utc) <= datetime.datetime.fromisoformat(policy['valid_until']),
        'STAGING_RECOVERY_APPROVAL_EXPIRED')
    return c, policy, sha(c.raw(root/'POLICY.json'))

def attach_full_id_discovery(engine):
    """Correct only the six exact Docker listing commands; inspect stays strict.

    The immutable original actuator requests shortened IDs then requires64hex.
    No prefix resolution/expansion or name-based admission is introduced here.
    """
    original=engine.host
    class FullIdDiscoveryHost(type(original)):
        def command(self,args,*,stdin=None,env=None):
            argv=[str(x) for x in args]
            prefixes=[['docker','ps','-aq','--filter',
                'label=com.docker.compose.project=darshan-pxe-drdo-single-'+role]
                for role in ('data','valkey','backend','cms','media','observability')]
            if argv in prefixes:
                argv=argv[:3]+['--no-trunc']+argv[3:]
            return super().command(argv,stdin=stdin,env=env)
    adapted=object.__new__(FullIdDiscoveryHost);adapted.__dict__.update(original.__dict__)
    engine.host=adapted
    return adapted

def inspect_locked(engine, parent, config, policy_sha, c, legacy):
    """All checks here are read-only; caller holds transaction + global locks."""
    h = engine.host
    require(h.held, 'GLOBAL_RECOVERY_LOCK_REQUIRED')
    record = engine._load(); require_failed_record(record)
    engine._require_effect_authority(record)
    require(record['identity']['transaction_id'] == TX and record['preservation']['old_database_oid'] == SPLIT['old_oid'],
        'RECOVERY_IDENTITY_CHANGED')
    require(sha(legacy.protected_read(parent.path)) == config['original_hashes']['journal'] and
        sha(legacy.protected_read(parent.path.parent/'preservation.json')) == config['original_hashes']['preservation'],
        'ORIGINAL_R2_EVIDENCE_CHANGED')
    require(record['supersession_parent'] == {'path':str(parent.path), 'sha256':config['original_hashes']['journal'],
        'identity':dict(parent.identity), 'policy_sha256':policy_sha}, 'ORIGINAL_SUPERSESSION_POLICY_CHANGED')
    binding = record['supersession_readmission']
    legacy.load_extension(binding,state=parent.path.parent,identity=parent.identity,package=parent.host.package)
    require(binding['path'] == str(parent.path.parent/legacy.EXTENSION_NAME), 'ORIGINAL_READMISSION_PATH_CHANGED')
    commands = legacy.protected_read(h.state/'commands.jsonl').splitlines()
    require(bool(commands), 'FAILED_COMMAND_RECEIPT_REQUIRED')
    require_failed_command(json.loads(commands[-1]), h.state)
    require(not (h.state/'bootstrap-entry.v1.sh').exists() and not (h.state/'bootstrap-entry.v1.sh').is_symlink(),
        'DIFFERENT_BOOTSTRAP_ENTRY_REQUIRES_REVIEW')
    require(not (h.state/'rollback-entry').exists() and not (h.state/'rollback-entry').is_symlink(),
        'RECOVERY_ALREADY_STARTED_USE_RECORDED_RECOVERY')
    status = engine.publisher.status(engine.site)
    require(status['phase'] == 'PREPARED' and status['fenced'] is True, 'EXACT_FENCED_METADATA_REQUIRED')
    metadata = engine.publisher._load()
    split = c.parse(legacy.protected_read(h.state/'database-split.json'))
    require(split == dict(SPLIT, new_database='darshan', retired_database='darshan_retired_20261212_580acf7') and
        metadata.get('replacement_databases') == split, 'DATABASE_SPLIT_AND_METADATA_CHANGED')
    # Suppress command-log writes by read-only database probes, never their checks.
    previous = getattr(h,'read_only_admission',False); h.read_only_admission = True
    try:
        b = h._locked_effect()
        require(h.security_identity_required() is True, 'PAIRING_SECURITY_PRESERVATION_REQUIRED')
        module, context, bounds = h._security_inputs()
        receipt = c.parse(legacy.protected_read(h.state/'security-export-receipt.json'))
        require(receipt == record['effect_receipts']['CAPTURE_PAIRING_SECURITY'], 'SECURITY_EXPORT_RECEIPT_CHANGED')
        h._validate_security_export(module, context, bounds, receipt)
        require(h.verify_database_split(SPLIT) is True, 'RETAINED_DATABASE_OR_EMPTY_NEW_DATABASE_CHANGED')
        cohort = h._current_site_containers()
        require({x['Name'].lstrip('/') for _,x in cohort} == {x['name'] for x in b['containers']} and
            all(x['HostConfig']['RestartPolicy']['Name']=='no' for _,x in cohort), 'RECOVERY_COHORT_RESTART_FENCE_CHANGED')
        require(all(not x['State']['Running'] for role,x in cohort
            if not (role=='data' and x['Config']['Labels'].get('com.docker.compose.service') in ('postgres','minio'))
            and not (role=='valkey' and x['Config']['Labels'].get('com.docker.compose.service')=='valkey')),
            'APPLICATION_STARTED_AFTER_CAPTURED_FAILURE')
        h._preserved()
    finally: h.read_only_admission = previous
    return {'status':'PASS','scope':'EXACT_FAILED_BOOTSTRAP_RETAINED_DATABASE_RECOVERY_ADMISSION',
        'transaction_id':TX,'old_database_oid':16384,'new_database_oid':74890,
        'pairing_security_packet_verified':True,'effects_performed':False,
        'operation_supported':'restore-original-only','forward_bootstrap':'BLOCKED_PENDING_EXACT_ADMISSION_DIAGNOSIS'}

def attach_recovery_admission(engine, parent, config, parent_policy_sha, c, legacy, policy_sha):
    """Original rollback retains its lock/effect protocol; admit inside that lock."""
    original = engine.host
    class AdmittedRecoveryHost(type(original)):
        @contextmanager
        def global_lock(self):
            with super().global_lock():
                inspect_locked(engine,parent,config,parent_policy_sha,c,legacy)
                journal = legacy.protected_read(engine.path)
                legacy.immutable_record(self.state/('bootstrap-recovery-'+policy_sha+'.json'), {
                    'kind':KIND,'policy_sha256':policy_sha,'identity':dict(engine.identity),
                    'failed_journal_sha256':sha(journal),'failed_journal_base64':base64.b64encode(journal).decode(),
                    'original_records_replaced':False,'operation':'ORIGINAL_TYPED_ROLLBACK'})
                yield
    adapted = object.__new__(AdmittedRecoveryHost); adapted.__dict__.update(original.__dict__)
    engine.host = adapted
    return adapted

def execute(c, config_loader, package, operation, policy_sha):
    control, legacy, config, values, parent_policy_sha = config_loader(package)
    control.host_module.staging_identity()
    state = Path('/var/lib/darshan/single-vm/pxe-drdo-single/replacement-transactions')
    parent_state = state/'replacement-20261211-f3ceb27-r2'
    for p in (parent_state/'journal.json', state/TX/'journal.json'): legacy.protected_read(p)
    parent, old_host = control.open_controller(parent_state/('package-'+config['original_hashes']['package_manifest']),
        config['original_hashes']['package_manifest'], resolve_active=False)
    engine, host = control.open_controller(Path(package)/config['new_package_path'], NESTED, resolve_active=False)
    old_host.controller_manifest_sha256 = host.controller_manifest_sha256 = c.OUTER
    host.active_journal_path = engine.path
    host=attach_full_id_discovery(engine)
    if operation == 'verify':
        with engine._locked(),host.global_lock():
            return inspect_locked(engine,parent,config,parent_policy_sha,c,legacy)
    attach_recovery_admission(engine,parent,config,parent_policy_sha,c,legacy,policy_sha)
    # Existing engine performs fencing, typed inverse SQL/OID readback, original
    # roles with a fresh managed Media, preservation/health, then metadata/fence.
    result = engine.rollback()
    return {'status':'PASS','phase':result['phase'],'transaction_id':TX,
        'operation':'RESTORED_PREVIOUS_RELEASE_NOT_NEW_PATCH','old_database_oid':16384,
        'retained_failed_database_oid':74890,'target_playback':'NOT RUN','production_activation':False}

def main():
    p=argparse.ArgumentParser();p.add_argument('--package',required=True)
    p.add_argument('--expected-manifest-sha256',required=True)
    p.add_argument('--operation',choices=['verify','restore-original'],required=True)
    a=p.parse_args()
    try:
        require(os.geteuid()==0,'LOCAL_SUDO_REQUIRED')
        c,policy,policy_sha=authenticate(Path(__file__).absolute().parent,a.expected_manifest_sha256)
        result=execute(c,c.load_original,a.package,a.operation,policy_sha)
        print(json.dumps(result,indent=2));return 0
    except Exception as error:
        safe = type(error).__name__ in {'RecoveryRefused','CorrectionRefused','HostRefused',
            'ReplacementTransactionRefused','MetadataRefused','ImportRefused','PreservationRefused'}
        print(json.dumps({'status':'BLOCKED','error_class':type(error).__name__,
            'reason':str(error) if safe else 'PROTECTED_RECOVERY_REVIEW_REQUIRED',
            'no_blind_retry':True}));return 2

if __name__=='__main__': raise SystemExit(main())

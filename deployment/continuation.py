"""Public R2 continuation adapter over the retained replacement engine.

All code comes from the independently verified current outer package. The
historical signed package and failed parent stay immutable inputs, never code
selected by a CLI path. A signed continuation binding authorizes only this R2.
"""
import hashlib,json
from pathlib import Path
import re,sys
from deployment.contract.site import ContractError,canonical_sha256,load_json

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/single-vm'))
import replacement_control as control
from legacy_import import import_continuation,verified_import_policy,load_extension
from single_vm_update import PIN

SITE='pxe-drdo-single'
TRANSACTION='replacement-20261211-f3ceb27-r2'
OLD='2026-12-02-3e8604b-single-vm'
RELEASE='2026-12-11-f3ceb27-single-vm-replacement'
HASH=re.compile('[a-f0-9]{64}')
def require(value,reason):
    if not value:raise ContractError(reason)
def sha(raw):return hashlib.sha256(raw).hexdigest()

def continuation_binding(package_path,intent,descriptor,trust_receipt):
    package=Path(package_path).absolute()
    require(trust_receipt.get('status')=='PASS' and trust_receipt.get('descriptor_sha256')==canonical_sha256(descriptor),
            'VERIFIED_CONTINUATION_DESCRIPTOR_REQUIRED')
    manifest=control.host_module.read(package/'checksums/PACKAGE_SHA256SUMS.txt')
    require(sha(manifest)==trust_receipt.get('manifest_sha256'),'CONTINUATION_OUTER_MANIFEST_CHANGED')
    entries=dict((name,digest) for digest,name in (line.split('  ',1) for line in manifest.decode().splitlines()))
    name='site/continuation.json';raw=control.host_module.read(package/name)
    require(entries.get(name)==sha(raw),'SIGNED_CONTINUATION_BINDING_REQUIRED')
    config=load_json(raw)
    required={'schema_version','kind','site','environment','release','from_release','transaction_id',
        'original_manifest_sha256','original_package_key_sha256','original_state_path','original_package_path',
        'original_hashes','import_policy'}
    require(set(config)==required and type(config['schema_version']) is int and config['schema_version']==1 and
        config['kind']=='R2_PRE_FENCE_CONTINUATION','VERSIONED_R2_CONTINUATION_REQUIRED')
    require(config['site']==descriptor['site']==intent['site']==SITE and
        config['environment']==descriptor['environment']==intent['environment']=='staging' and
        config['release']==descriptor['release']==intent['release']==RELEASE and config['from_release']==OLD and
        config['transaction_id']==intent.get('transaction_id')==TRANSACTION and intent['action'] in ('resume','recover'),
        'EXACT_R2_CONTINUATION_CONTEXT_REQUIRED')
    require(intent.get('from_release',OLD)==OLD,'R2_ORIGINAL_RELEASE_CHANGED')
    require(isinstance(config['original_manifest_sha256'],str) and HASH.fullmatch(config['original_manifest_sha256']) and config['original_package_key_sha256']==PIN,
            'INDEPENDENT_ORIGINAL_R2_PACKAGE_BINDING_REQUIRED')
    state=Path('/var/lib/darshan/single-vm')/SITE/'replacement-transactions'/TRANSACTION
    require(config['original_state_path']==str(state) and
        config['original_package_path']==str(state/('package-'+config['original_manifest_sha256'])),
        'CANONICAL_ORIGINAL_R2_PATHS_REQUIRED')
    require(isinstance(config['original_hashes'],dict) and set(config['original_hashes'])==
        {'journal','preservation','metadata','site_model','replacement_contract','package_manifest'} and
        all(isinstance(value,str) and HASH.fullmatch(value) for value in config['original_hashes'].values()) and
        config['original_hashes']['package_manifest']==config['original_manifest_sha256'],
        'EXACT_ORIGINAL_R2_HASHES_REQUIRED')
    policy=config['import_policy']
    require(isinstance(policy,dict) and set(policy)=={'path','sha256','signature_path','public_key_path','authority_sha256'} and
        all(isinstance(policy[key],str) and HASH.fullmatch(policy[key]) for key in ('sha256','authority_sha256')),
        'SIGNED_IMPORT_POLICY_PINS_REQUIRED')
    values={}
    for field in ('path','signature_path','public_key_path'):
        name=policy[field]
        require(isinstance(name,str) and name in entries and not Path(name).is_absolute() and '..' not in Path(name).parts,
                'MANIFESTED_IMPORT_POLICY_INPUTS_REQUIRED')
        value=control.host_module.read(package/name)
        require(sha(value)==entries[name],'IMPORT_POLICY_PAYLOAD_CHANGED')
        values[field]=value
    signed=verified_import_policy(values['path'],values['signature_path'],values['public_key_path'],policy['sha256'],policy['authority_sha256'])
    require(signed.get('original_hashes')==config['original_hashes'] and
        all(signed.get(key)==config[key] for key in ('site','environment','from_release','transaction_id')) and
        signed.get('to_release')==config['release'],'R2_IMPORT_POLICY_CONTEXT_CHANGED')
    return config,values

def _execute_r2_continuation(*,package_path,intent,descriptor,inventory,trust_receipt):
    config,values=continuation_binding(package_path,intent,descriptor,trust_receipt)
    control.host_module.staging_identity()
    engine,host=control.open_controller(config['original_package_path'],config['original_manifest_sha256'])
    host.controller_manifest_sha256=trust_receipt['manifest_sha256']
    original=Path(config['original_state_path'])/'journal.json'
    require(sha(control.host_module.read(original,private=True))==config['original_hashes']['journal'] and
            sha(control.host_module.read(original.with_name('preservation.json'),private=True))==config['original_hashes']['preservation'],
            'ORIGINAL_R2_EVIDENCE_CHANGED')
    if engine.path!=original:
        extension=load_extension(engine._load().get('legacy_import'),state=config['original_state_path'],identity=engine.identity,package=host.package)
        require(extension['original_hashes']==config['original_hashes'] and
                extension['controller_manifest_sha256']==trust_receipt['manifest_sha256'] and
                extension['policy_sha256']==config['import_policy']['sha256'],'ACTIVE_R2_CONTROLLER_OR_POLICY_CHANGED')
    if intent['action']=='resume':
        control.approval_current(host.contract)
        if engine.path==original:
            engine=import_continuation(engine,policy_raw=values['path'],policy_signature=values['signature_path'],
                external_public_key=values['public_key_path'],expected_policy_hash=config['import_policy']['sha256'],
                expected_key_fingerprint=config['import_policy']['authority_sha256'],
                expected_package_key_fingerprint=config['original_package_key_sha256'])
            host.active_journal_path=engine.path
        record=engine._load()
        if record['phase']=='COMMITTED':
            with host.global_lock():
                health=host.verify_health_and_preservation()
                engine._check_health(health,record)
            phase='COMMITTED'
        else:phase=engine.apply()['phase']
    else:
        require(engine.path!=original,'R2_RECOVERY_REQUIRES_ACTIVE_ADMITTED_CHILD')
        phase=engine.rollback()['phase']
    return {'status':'PASS','scope':'EXISTING_R2_REPLACEMENT_ENGINE','phase':phase,'identity':dict(engine.identity),
        'original_parent_preserved':True,'staging_acceptance':'NOT RUN','desktop_playback':'NOT RUN',
        'production_activation':False}


def execute_r2_continuation(**kwargs):
    try:return _execute_r2_continuation(**kwargs)
    except ContractError:raise
    except Exception as error:
        known={'HostRefused','ReplacementTransactionRefused','MetadataRefused','ImportRefused'}
        raise ContractError(str(error) if type(error).__name__ in known else
            'R2_CONTINUATION_REQUIRES_PROTECTED_JOURNAL_REVIEW:'+type(error).__name__) from None

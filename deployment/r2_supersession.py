"""Narrow signed new-release successor to the untouched failed staging R2.

This adapter reuses locked legacy readmission, StatePublisher and the existing
replacement engine. It cannot adopt an arbitrary failed transaction, mutate the
old release, turn an upgrade failure into a reset, or grant production authority.
"""
import hashlib
import json
from pathlib import Path, PurePosixPath
import re

from deployment.contract.site import ContractError, canonical_sha256, load_json, require
from deployment.contract.trust import _regular_bytes
from deployment.continuation import control, SITE, TRANSACTION, OLD, RELEASE, PIN
from legacy_import import locked_readmission, load_extension, protected_read, verified_import_policy

PATH = 'site/r2-supersession.json'
HASH = re.compile(r'[a-f0-9]{64}')
ORIGINAL_MANIFEST = '9900ff1c94b6cb80be6e0bb48fb982e92895cc5cadaa24d087f5f044e0eec8f8'


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _relative(value):
    require(isinstance(value, str) and value and '\\' not in value and ':' not in value,
            'R2_SUPERSESSION_MANIFESTED_PATH_REQUIRED')
    path = PurePosixPath(value)
    require(not path.is_absolute() and str(path) == value and
            all(p not in ('.', '..', '') for p in value.split('/')),
            'R2_SUPERSESSION_MANIFESTED_PATH_REQUIRED')
    return value


def supersession_binding(package_path, intent, descriptor, trust_receipt):
    package = Path(package_path).absolute()
    require(trust_receipt.get('status') == 'PASS' and
            trust_receipt.get('descriptor_sha256') == canonical_sha256(descriptor),
            'VERIFIED_SUPERSESSION_DESCRIPTOR_REQUIRED')
    # These are signed package bytes, not protected host state. The same pure
    # verifier must run on a normal-user builder before publication. Root-only
    # target reads remain protected_read()/host admission in the actuator.
    manifest = _regular_bytes(package / 'checksums/PACKAGE_SHA256SUMS.txt', maximum=4*1024*1024)
    require(sha(manifest) == trust_receipt.get('manifest_sha256'), 'SUPERSESSION_OUTER_MANIFEST_CHANGED')
    entries = dict((name, digest) for digest, name in
                   (line.split('  ', 1) for line in manifest.decode().splitlines()))

    def read(name):
        name = _relative(name)
        require(name in entries, 'SIGNED_SUPERSESSION_INPUT_REQUIRED')
        raw = _regular_bytes(package / name)
        require(sha(raw) == entries[name], 'SUPERSESSION_INPUT_CHANGED:' + name)
        return raw

    raw = read(PATH)
    config = load_json(raw)
    required = {'schema_version', 'kind', 'site', 'environment', 'address', 'from_release',
                'release', 'transaction_id', 'authorization_ref', 'original_transaction_id',
                'original_release', 'original_hashes', 'original_package_key_sha256',
                'new_package_path', 'new_manifest_sha256', 'new_model_sha256',
                'new_contract_sha256', 'import_policy', 'security_preservation'}
    require(isinstance(config, dict) and set(config) == required and
            type(config['schema_version']) is int and config['schema_version'] == 1 and
            config['kind'] == 'R2_PRE_FENCE_RELEASE_SUPERSESSION', 'VERSIONED_R2_SUPERSESSION_REQUIRED')
    require(config['site'] == descriptor['site'] == intent['site'] == SITE and
            config['environment'] == descriptor['environment'] == intent['environment'] == 'staging' and
            config['address'] == '192.168.128.74' and config['from_release'] == OLD and
            config['release'] == descriptor['release'] == intent['release'] and
            config['release'] not in (OLD, RELEASE) and
            config['transaction_id'] == intent.get('transaction_id') != TRANSACTION and
            isinstance(config['transaction_id'], str) and
            re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}', config['transaction_id']) and
            intent['action'] in ('resume', 'recover') and
            intent.get('from_release') == OLD and
            config['authorization_ref'] == intent.get('authorization_ref') and
            isinstance(config['authorization_ref'], str) and bool(config['authorization_ref']) and
            config['original_transaction_id'] == TRANSACTION and config['original_release'] == RELEASE and
            config['original_package_key_sha256'] == PIN and
            config['security_preservation'] == 'retain-existing-security-v1',
            'EXACT_STAGING_R2_SUPERSESSION_SCOPE_REQUIRED')
    hashes = config['original_hashes']
    require(isinstance(hashes, dict) and set(hashes) ==
            {'journal', 'preservation', 'metadata', 'site_model', 'replacement_contract', 'package_manifest'} and
            all(isinstance(v, str) and HASH.fullmatch(v) for v in hashes.values()) and
            hashes['package_manifest'] == ORIGINAL_MANIFEST, 'EXACT_ORIGINAL_R2_PINS_REQUIRED')
    new_root = _relative(config['new_package_path'])
    require(new_root.startswith('payload/replacement/') and
            all(isinstance(config[k], str) and HASH.fullmatch(config[k]) for k in
                ('new_manifest_sha256', 'new_model_sha256', 'new_contract_sha256')),
            'NEW_SIGNED_REPLACEMENT_PACKAGE_REQUIRED')
    require(sha(read(new_root + '/checksums/PACKAGE_SHA256SUMS.txt')) == config['new_manifest_sha256'] and
            sha(read(new_root + '/SINGLE_VM.json')) == config['new_model_sha256'] and
            sha(read(new_root + '/REPLACEMENT.json')) == config['new_contract_sha256'],
            'NEW_REPLACEMENT_PACKAGE_BINDING_CHANGED')
    new_package = package / new_root
    control.verify_package(new_package, config['new_manifest_sha256'])
    model = load_json(read(new_root + '/SINGLE_VM.json'))
    contract = load_json(read(new_root + '/REPLACEMENT.json'))
    require(model.get('site') == contract.get('site') == SITE and
            model.get('environment') == contract.get('environment') == 'staging' and
            model.get('address') == contract.get('address') == config['address'] and
            model.get('release') == config['release'] and
            model.get('from_release') == contract.get('from_release') == OLD and
            contract.get('transaction_id') == config['transaction_id'] and
            contract.get('supersedes_transaction_id') == TRANSACTION and
            contract.get('security_preservation') == config['security_preservation'] and
            contract.get('authorization', {}).get('preserve_pairing_security_records') is True and
            contract.get('authorization', {}).get('production_activation') is False,
            'SECURITY_PRESERVING_SIGNED_REPLACEMENT_REQUIRED')
    control.approval_current(contract)
    policy = config['import_policy']
    require(isinstance(policy, dict) and set(policy) ==
            {'path', 'sha256', 'signature_path', 'public_key_path', 'authority_sha256'} and
            all(isinstance(policy[k], str) and HASH.fullmatch(policy[k]) for k in ('sha256', 'authority_sha256')),
            'SIGNED_R2_READMISSION_POLICY_REQUIRED')
    values = {k: read(policy[k]) for k in ('path', 'signature_path', 'public_key_path')}
    signed = verified_import_policy(values['path'], values['signature_path'], values['public_key_path'],
                                    policy['sha256'], policy['authority_sha256'])
    require(signed.get('original_hashes') == hashes and signed.get('site') == SITE and
            signed.get('environment') == 'staging' and signed.get('from_release') == OLD and
            signed.get('to_release') == RELEASE and signed.get('transaction_id') == TRANSACTION and
            signed.get('authorization_ref') == config['authorization_ref'], 'R2_READMISSION_POLICY_SCOPE_CHANGED')
    return config, values, sha(raw)


def _execute_r2_supersession(*, package_path, intent, descriptor, inventory, trust_receipt):
    config, values, policy_sha = supersession_binding(package_path, intent, descriptor, trust_receipt)
    control.host_module.staging_identity()
    state = Path('/var/lib/darshan/single-vm') / SITE / 'replacement-transactions' / TRANSACTION
    old_package = state / ('package-' + ORIGINAL_MANIFEST)
    parent, old_host = control.open_controller(old_package, ORIGINAL_MANIFEST, resolve_active=False)
    old_host.controller_manifest_sha256 = trust_receipt['manifest_sha256']
    require(parent.path == state / 'journal.json' and
            sha(protected_read(parent.path)) == config['original_hashes']['journal'] and
            sha(protected_read(state / 'preservation.json')) == config['original_hashes']['preservation'],
            'ORIGINAL_R2_TARGET_RECORDS_CHANGED_COLLECT_PROTECTED_EVIDENCE')
    successor, host = control.open_controller(Path(package_path) / config['new_package_path'],
                                             config['new_manifest_sha256'], resolve_active=False)
    host.controller_manifest_sha256 = trust_receipt['manifest_sha256']
    expected_parent = {'path': str(parent.path), 'sha256': config['original_hashes']['journal'],
                       'identity': dict(parent.identity), 'policy_sha256': policy_sha}
    if parent._continuation_file().exists() or parent._continuation_file().is_symlink():
        record = successor._load()
        require(record.get('supersession_parent') == expected_parent,
                'R2_SUPERSESSION_ALREADY_CLAIMED_OR_CHANGED')
        successor._require_effect_authority(record)
    else:
        require(intent['action'] == 'resume', 'R2_SUPERSESSION_NOT_PREPARED_USE_RESUME')
        policy = config['import_policy']

        def admit():
            return locked_readmission(parent, policy_raw=values['path'], policy_signature=values['signature_path'],
                external_public_key=values['public_key_path'], expected_policy_hash=policy['sha256'],
                expected_key_fingerprint=policy['authority_sha256'], expected_package_key_fingerprint=PIN)

        successor = parent.fork_pre_fence_supersession(successor, policy_sha256=policy_sha, admission=admit)
    # No copied boolean or inspection result is activation authority. The same
    # engine revalidates actual preservation under its global lock before effects.
    host.active_journal_path = successor.path
    if intent['action'] == 'recover':
        result = successor.rollback()
    else:
        record = successor._load()
        if record['phase'] == 'COMMITTED':
            with host.global_lock():
                successor._check_health(host.verify_health_and_preservation(), record)
            result = record
        else:
            result = successor.apply()
    return {'status': 'PASS', 'scope': 'STAGING_R2_NEW_RELEASE_SUPERSESSION',
            'phase': result['phase'], 'site': SITE, 'release': config['release'],
            'transaction_id': config['transaction_id'], 'original_parent_preserved': True,
            'pairing_security_preservation_required': True, 'staging_acceptance': 'NOT RUN',
            'desktop_playback': 'NOT RUN', 'production_activation': False}


def execute_r2_supersession(**kwargs):
    try:
        return _execute_r2_supersession(**kwargs)
    except ContractError:
        raise
    except Exception as error:
        known = {'HostRefused', 'ReplacementTransactionRefused', 'MetadataRefused', 'ImportRefused', 'PreservationRefused'}
        raise ContractError(str(error) if type(error).__name__ in known else
                            'R2_SUPERSESSION_REQUIRES_PROTECTED_REVIEW:' + type(error).__name__) from None

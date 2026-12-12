"""Signed staging-test delivery producer; collection is not mutation authority.

Shares canonical integrity/provenance/publication primitives with handoff.py.
There is no qualification receipt substitution and no target execution here.
"""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import json
import pathlib
import re
import shlex
import shutil
import sys
import tempfile
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from . import handoff as h
from deployment.contract.site import ContractError, validate_site_descriptor
from deployment.contract.staging_candidate import CONTRACT_PATH, SUPERSESSION_KIND, validate_staging_candidate
from deployment.offline.prerequisites import LINUX_CAPABILITIES, WINDOWS_CAPABILITIES

INPUT_KIND = 'darshan.staging-test-candidate-input.v1'
COMMANDS = ('candidate-plan', 'candidate-validate', 'candidate-generate')
CHECKS = {'source-regressions', 'native-helper', 'paired-start-identity-preservation', 'candidate-public-commands'}
NOT_RUN = 'NOT RUN'
R2_PATH = 'site/r2-supersession.json'
R2_MANUAL = 'FDE-R2-SUPERSESSION.md'
# These are executable inputs of the retained replacement engine, not an
# alternative executor. Generated bootstrap and role installer are checked below.
REPLACEMENT_SOURCES = frozenset(('replacement_host.py', 'check-preserved-live-inputs.py',
    'replacement_admission.py', 'replacement_actuation.py', 'replacement_control.py',
    'render-rollback-entry.py', 'preservation.py', 'database_fingerprint.py',
    'replacement_transaction.py', 'update_metadata.py', 'single_vm_update.py', 'legacy_import.py',
    'prepare-admin-input.sh', 'validate-admin-input.py', 'reinitialize-application-database.sql',
    'restore-retired-application-database.sql', 'reset-application-valkey.py',
    'manage-single-vm.sh', 'check-host.sh', 'security_identity_transfer.py',
    'security_identity_transfer.sql', 'security-identity-guard.py'))
REPLACEMENT_ROLES = ('data', 'valkey', 'backend', 'cms', 'media', 'observability')
REPLACEMENT_OPTIONAL_SOURCES = frozenset(('start-replacement.sh', 'authority-maintenance.sh'))


def fields(value, required, optional=()):
    h.require(isinstance(value, dict) and set(required) <= set(value) <= set(required) | set(optional),
              'CANDIDATE_FIELDS_UNSUPPORTED')


def pinned_path(base, value):
    return h.regular(h.configured_path(base, value))


def replacement_approval(runtime, value):
    try:
        runtime.control.approval_current(value)
    except runtime.control.host_module.HostRefused as error:
        raise h.HandoffError(str(error)) from None


def replacement_module(repo, filename):
    """Load only fixed committed local helpers, never supplied package code."""
    h.require(filename in ('render-replacement-bootstrap.py', 'render-security-identity-marker.py',
                           'security_identity_transfer.py'), 'CANDIDATE_CANONICAL_HELPER_REQUIRED')
    path = h.regular(repo / 'scripts/single-vm' / filename)
    spec = importlib.util.spec_from_file_location('_candidate_canonical_' + filename.replace('.', '_'), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def replacement_bootstrap(repo):
    module = replacement_module(repo, 'render-replacement-bootstrap.py')
    return module.render(h.regular(repo / 'scripts/single-vm/install-single-vm.sh').read_text()).encode()


def socket_auth_namespace(raw):
    """Read a literal explicit namespace; never execute a role environment."""
    values = []
    for line in raw.decode('utf-8').splitlines():
        key, separator, value = line.strip().partition('=')
        if separator and key == 'VALKEY_NAMESPACE':
            parsed = shlex.split(value, comments=True)
            h.require(len(parsed) == 1, 'R2_EXPLICIT_LITERAL_SOCKET_AUTH_NAMESPACE_REQUIRED')
            values.extend(parsed)
    h.require(len(values) == 1 and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9:._-]{0,127}', values[0]) and
              'device-socket-auth-replay' not in values[0], 'R2_EXPLICIT_LITERAL_SOCKET_AUTH_NAMESPACE_REQUIRED')
    return values[0]


def exact_role_archive(path, role, directory):
    expected = {role + '/' + name: pin for name, pin in h.inventory(directory).items()}
    observed = {}
    with h.tarfile.open(path, 'r:gz') as archive:
        for member in archive:
            name = str(h.safe_relative(member.name.rstrip('/')))
            h.require(name == role or name.startswith(role + '/'), 'R2_REPLACEMENT_ARCHIVE_ROOT_CHANGED')
            h.require(member.isdir() or member.isfile(), 'R2_REPLACEMENT_ARCHIVE_UNSAFE_MEMBER')
            h.require(name not in observed, 'R2_REPLACEMENT_ARCHIVE_DUPLICATE_MEMBER')
            # Track directories too: duplicate paths or a file/dir alias refuse.
            observed[name] = h.stream_digest(archive.extractfile(member)) if member.isfile() else None
    h.require({name: pin for name, pin in observed.items() if pin is not None} == expected,
              'R2_REPLACEMENT_ROLE_DIFFERS_FROM_VERIFIED_BUNDLE')


def r2_supersession_inputs(base, value, *, repo, bundle, descriptor, contract, key, key_pin):
    """Admit supplied signed bytes only; no journal, target probe or effect."""
    from deployment import r2_supersession as runtime
    fields(value, ('configuration', 'importPolicy', 'importPolicySignature', 'importAuthority',
                   'replacementRoot', 'fdeManual'))
    h.require(contract['kind'] == SUPERSESSION_KIND, 'R2_SUPERSESSION_V2_CONTRACT_REQUIRED')
    configuration = pinned_path(base, value['configuration'])
    signature = h.regular(pathlib.Path(str(configuration) + '.sig'))
    h.verify_signature(configuration, signature, key)
    config = h.read_json(configuration)
    fields(config, ('schema_version', 'kind', 'site', 'environment', 'address', 'from_release',
        'release', 'transaction_id', 'authorization_ref', 'original_transaction_id', 'original_release',
        'original_hashes', 'original_package_key_sha256', 'new_package_path', 'new_manifest_sha256',
        'new_model_sha256', 'new_contract_sha256', 'import_policy', 'security_preservation'))
    h.require(type(config['schema_version']) is int and config['schema_version'] == 1 and
        config['kind'] == 'R2_PRE_FENCE_RELEASE_SUPERSESSION' and
        config['site'] == descriptor['site'] == runtime.SITE and
        config['environment'] == descriptor['environment'] == 'staging' and config['address'] == '192.168.128.74' and
        config['release'] == descriptor['release'] == contract['delivery_release'] and
        config['release'] not in (runtime.OLD, runtime.RELEASE) and config['from_release'] == runtime.OLD and
        config['original_transaction_id'] == runtime.TRANSACTION and config['original_release'] == runtime.RELEASE and
        config['original_package_key_sha256'] == runtime.PIN == key_pin and
        config['security_preservation'] == 'retain-existing-security-v1' and
        isinstance(config['authorization_ref'], str) and bool(config['authorization_ref']) and
        all(scope['transaction_id'] == config['transaction_id'] for scope in contract['operation_scopes']) and
        contract['runtime_contract'] == {'path': R2_PATH, 'sha256': h.digest(configuration)},
        'R2_SUPERSESSION_CANDIDATE_BINDING_MISMATCH')
    h.require(all(descriptor['policy']['authorization_refs'].get(op) == config['authorization_ref']
                  for op in ('resume', 'recover')), 'R2_SUPERSESSION_AUTHORIZATION_REF_MISMATCH')
    hashes = config['original_hashes']
    fields(hashes, ('journal', 'preservation', 'metadata', 'site_model', 'replacement_contract', 'package_manifest'))
    h.require(all(isinstance(pin, str) and h.HASH.fullmatch(pin) for pin in hashes.values()) and
              hashes['package_manifest'] == runtime.ORIGINAL_MANIFEST, 'R2_EXACT_ORIGINAL_PINS_REQUIRED')
    policy = config['import_policy']
    fields(policy, ('path', 'sha256', 'signature_path', 'public_key_path', 'authority_sha256'))
    inputs = {'path': pinned_path(base, value['importPolicy']),
              'signature_path': pinned_path(base, value['importPolicySignature']),
              'public_key_path': pinned_path(base, value['importAuthority'])}
    signed = runtime.verified_import_policy(*(inputs[name].read_bytes() for name in
        ('path', 'signature_path', 'public_key_path')), policy['sha256'], policy['authority_sha256'])
    fields(signed, ('schema_version', 'kind', 'site', 'environment', 'transaction_id', 'from_release',
                    'to_release', 'original_hashes', 'allowed_added_fields', 'authorization_ref', 'valid_until'))
    from legacy_import import ADDED_KEYS
    h.require(type(signed['schema_version']) is int and signed['schema_version'] == 1 and
        signed['kind'] == 'LEGACY_PRE_FENCE_IMPORT' and signed['original_hashes'] == hashes and
        signed['site'] == runtime.SITE and signed['environment'] == 'staging' and
        signed['transaction_id'] == runtime.TRANSACTION and signed['from_release'] == runtime.OLD and
        signed['to_release'] == runtime.RELEASE and signed['authorization_ref'] == config['authorization_ref'] and
        isinstance(signed['allowed_added_fields'], list) and len(signed['allowed_added_fields']) == len(ADDED_KEYS) and
        set(signed['allowed_added_fields']) == ADDED_KEYS, 'R2_IMPORT_POLICY_SCOPE_CHANGED')
    replacement_approval(runtime, {'staging_approval_valid_through': signed['valid_until']})
    nested = h.configured_path(base, value['replacementRoot'])
    nested_key = h.regular(nested / 'trust/release-signing.pem')
    h.require(h.public_fingerprint(nested_key) == key_pin, 'R2_REPLACEMENT_SIGNER_PIN_MISMATCH')
    nested_files = h.checksum_manifest(nested, 'checksums/PACKAGE_SHA256SUMS.txt',
        'checksums/PACKAGE_SHA256SUMS.sig', key,
        {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'})
    archives = {f'transfer/{runtime.SITE}-{config["release"]}-{role}.tgz' for role in REPLACEMENT_ROLES}
    allowed = REPLACEMENT_SOURCES | REPLACEMENT_OPTIONAL_SOURCES | archives | {
        'SINGLE_VM.json', 'REPLACEMENT.json', 'activate-replacement-database.sh',
        'deployment/image_archive.py', 'transfer/install-signed-role.sh',
        'transfer/TRANSFER_MANIFEST.sha256', 'transfer/TRANSFER_MANIFEST.sig', 'trust/release-signing.pem'}
    h.require(set(nested_files) <= allowed, 'R2_UNKNOWN_SIGNED_REPLACEMENT_PAYLOAD_REFUSED')
    h.checksum_manifest(nested / 'transfer', 'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig', key,
                       {'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig'})
    for name, pin in (('checksums/PACKAGE_SHA256SUMS.txt', 'new_manifest_sha256'),
                      ('SINGLE_VM.json', 'new_model_sha256'), ('REPLACEMENT.json', 'new_contract_sha256')):
        h.require(h.digest(h.regular(nested / name)) == config[pin], 'R2_REPLACEMENT_BINDING_CHANGED')
    try:
        runtime.control.verify_package(nested, config['new_manifest_sha256'])
    except Exception as error:
        if type(error).__name__ == 'Refused':
            raise h.HandoffError(str(error)) from None
        raise
    model, replacement = (h.read_json(nested / name) for name in ('SINGLE_VM.json', 'REPLACEMENT.json'))
    h.require(model.get('installation_scope') == 'fresh-replacement' and
        model.get('volume_provisioning_mode') == 'require-existing' and
        model.get('site') == replacement.get('site') == runtime.SITE and
        model.get('environment') == replacement.get('environment') == 'staging' and
        model.get('address') == replacement.get('address') == config['address'] and
        model.get('release') == config['release'] and
        model.get('from_release') == replacement.get('from_release') == runtime.OLD and
        replacement.get('transaction_id') == config['transaction_id'] and
        replacement.get('supersedes_transaction_id') == runtime.TRANSACTION and
        replacement.get('security_preservation') == config['security_preservation'] and
        replacement.get('authorization', {}).get('preserve_pairing_security_records') is True and
        replacement.get('authorization', {}).get('production_activation') is False,
        'R2_SECURITY_PRESERVING_REPLACEMENT_REQUIRED')
    replacement_approval(runtime, replacement)
    marker = replacement_module(repo, 'render-security-identity-marker.py').render(
        h.regular(nested / 'REPLACEMENT.json').read_bytes(), site=config['site'], release=config['release'])
    replacement_module(repo, 'security_identity_transfer.py').validate_bounds(replacement.get('security_transfer_bounds'))
    backend = bundle / 'production/backend'
    h.require(replacement.get('preserve_socket_auth_namespace') ==
              socket_auth_namespace(h.regular(backend / '.env.production').read_bytes()) and
              type(replacement.get('security_cache_max_keys')) is int and
              1 <= replacement['security_cache_max_keys'] <= 2147483647,
              'R2_EXPLICIT_BOUNDED_SOCKET_AUTH_PRESERVATION_REQUIRED')
    h.require(h.regular(backend / 'SECURITY_IDENTITY_REQUIRED.json').read_bytes() ==
              (json.dumps(marker, sort_keys=True, indent=2) + '\n').encode(),
              'R2_CANONICAL_BACKEND_SECURITY_MARKER_REQUIRED')
    for name in ('security_identity_transfer.py', 'security_identity_transfer.sql', 'security-identity-guard.py'):
        h.require(h.digest(h.regular(backend / name)) == h.digest(h.regular(repo / 'scripts/single-vm' / name)),
                  'R2_CURRENT_BACKEND_SECURITY_SOURCE_REQUIRED:' + name)
    for name in REPLACEMENT_SOURCES:
        h.require(nested_files.get(name) == h.digest(h.regular(repo / 'scripts/single-vm' / name)),
                  'R2_CURRENT_REPLACEMENT_SOURCE_REQUIRED:' + name)
    for name in REPLACEMENT_OPTIONAL_SOURCES & set(nested_files):
        h.require(nested_files[name] == h.digest(h.regular(repo / 'scripts/single-vm' / name)),
                  'R2_CURRENT_REPLACEMENT_SOURCE_REQUIRED:' + name)
    h.require(nested_files.get('deployment/image_archive.py') == h.digest(h.regular(repo / 'deployment/image_archive.py')),
              'R2_CURRENT_IMAGE_ARCHIVE_REQUIRED')
    h.require(h.regular(nested / 'activate-replacement-database.sh').read_bytes() == replacement_bootstrap(repo),
              'R2_CANONICAL_BOOTSTRAP_REQUIRED')
    h.require(nested_files.get('transfer/install-signed-role.sh') ==
              h.digest(h.regular(bundle / 'transfer/install-signed-role.sh')), 'R2_CANONICAL_ROLE_INSTALLER_REQUIRED')
    expected_archives = {f'{runtime.SITE}-{config["release"]}-{role}.tgz' for role in REPLACEMENT_ROLES}
    actual_archives = {path.name for path in h.files(nested / 'transfer').values() if path.name.endswith('.tgz')}
    h.require(actual_archives == expected_archives, 'R2_EXACT_SIX_REPLACEMENT_ARCHIVES_REQUIRED')
    for role in REPLACEMENT_ROLES:
        exact_role_archive(nested / 'transfer' / f'{runtime.SITE}-{config["release"]}-{role}.tgz',
                           role, bundle / 'production' / role)
    manual = pinned_path(base, value['fdeManual'])
    h.require(bool(manual.read_text().strip()), 'R2_FDE_MANUAL_REQUIRED')
    h.scan_public_evidence(manual)
    root = str(h.safe_relative(config['new_package_path']))
    h.require(root.startswith('payload/replacement/'), 'R2_SIGNED_NESTED_PACKAGE_PATH_REQUIRED')
    assets = {R2_PATH: configuration, R2_PATH + '.sig': signature, R2_MANUAL: manual}
    for name, path in inputs.items():
        destination = str(h.safe_relative(policy[name]))
        h.require(destination not in assets, 'R2_SUPERSESSION_PAYLOAD_COLLISION')
        assets[destination] = path
    for name, path in h.files(nested).items():
        destination = root + '/' + name
        h.require(destination not in assets, 'R2_SUPERSESSION_PAYLOAD_COLLISION')
        assets[destination] = path
    h.require(len({name.casefold() for name in assets}) == len(assets), 'R2_SUPERSESSION_PAYLOAD_COLLISION')
    return {'assets': assets, 'config': config, 'nested': nested, 'nestedFiles': h.inventory(nested)}


def local_safety(path, source, helper, installer, key, *, include_metadata=False):
    h.verify_signature(path, pathlib.Path(str(path) + '.sig'), key)
    value = h.read_json(path)
    fields(value, ('schemaVersion', 'kind', 'sourceCommit', 'helperSha256', 'installerSha256', 'checks', 'criticalDefects'), ('acceptanceLimits',))
    h.require(value['schemaVersion'] == 1 and type(value['schemaVersion']) is int and
              value['kind'] in ('darshan.staging-candidate-local-safety.v1', 'darshan.staging-candidate-local-safety.v2') and
              value['sourceCommit'] == source and value['helperSha256'] == helper and
              value['installerSha256'] == installer and value['criticalDefects'] == [],
              'CANDIDATE_LOCAL_SAFETY_NOT_CLOSED')
    h.require(isinstance(value['checks'], dict) and set(value['checks']) == CHECKS,
              'CANDIDATE_ALL_LOCAL_SAFETY_CHECKS_REQUIRED')
    version2 = value['kind'] == 'darshan.staging-candidate-local-safety.v2'
    h.require(version2 == ('acceptanceLimits' in value), 'CANDIDATE_SAFETY_VERSION_LIMITS_REQUIRED')
    if version2:
        limits = value['acceptanceLimits']
        fields(limits, ('ordinaryWindowsInstallUpdate', 'stagingLifecycle', 'productionQualification'))
        fields(limits['ordinaryWindowsInstallUpdate'], ('status', 'reason'))
        h.require(limits['ordinaryWindowsInstallUpdate']['status'] in ('BLOCKED', 'NOT RUN') and
                  isinstance(limits['ordinaryWindowsInstallUpdate']['reason'], str) and
                  bool(limits['ordinaryWindowsInstallUpdate']['reason'].strip()) and
                  limits['stagingLifecycle'] == 'NOT RUN' and limits['productionQualification'] == 'NOT_QUALIFIED',
                  'CANDIDATE_PENDING_ACCEPTANCE_MUST_REMAIN_EXPLICIT')
    result = {}
    for name, check in value['checks'].items():
        fields(check, ('status', 'evidencePath', 'sha256'))
        h.require(check['status'] == 'PASS', 'CANDIDATE_LOCAL_SAFETY_CHECK_FAILED:' + name)
        relative = str(h.safe_relative(check['evidencePath']))
        evidence = h.regular(path.parent / relative)
        h.require(h.digest(evidence) == check['sha256'], 'CANDIDATE_LOCAL_SAFETY_EVIDENCE_CHANGED')
        h.scan_public_evidence(evidence)
        proof = h.read_json(evidence)
        h.require(proof.get('status') == 'PASS' and proof.get('sourceCommit') == source and
                  proof.get('helperSha256') == helper and proof.get('installerSha256') == installer,
                  'CANDIDATE_LOCAL_SAFETY_SOURCE_BINDING_REQUIRED')
        if name == 'paired-start-identity-preservation':
            h.require(proof.get('executionScope') == 'actual-owned-windows' and
                      proof.get('identityPreserved') is True and proof.get('hardResetObserved') is False,
                      'CANDIDATE_ACTUAL_PAIRED_START_IDENTITY_PROOF_REQUIRED')
            if version2:
                h.require(proof.get('authenticatedConnection') is True and
                          proof.get('currentPayloadRuntimeVerified') is True and
                          proof.get('startupScope') in ('owned-current-payload', 'public-installed-current-payload') and
                          proof.get('fullInstallerEffectsAcceptance') in ('BLOCKED', 'NOT RUN'),
                          'CANDIDATE_CURRENT_PAIRED_PAYLOAD_ACCEPTANCE_REQUIRED')
                frame = proof.get('visibleDefaultEvidence')
                fields(frame, ('evidencePath', 'sha256'))
                frame_name = str(h.safe_relative(frame['evidencePath']))
                h.require(frame_name not in result and frame_name != relative, 'CANDIDATE_DEFAULT_FRAME_EVIDENCE_COLLISION')
                frame_path = h.regular(path.parent / frame_name)
                with frame_path.open('rb') as stream:
                    magic = stream.read(8)
                h.require(magic == b'\x89PNG\r\n\x1a\n' and h.digest(frame_path) == frame['sha256'],
                          'CANDIDATE_ACTUAL_DEFAULT_FRAME_REQUIRED')
                h.scan_public_evidence(frame_path)
                result[frame_name] = frame_path
        if version2 and name == 'candidate-public-commands':
            h.require(proof.get('executionScope') == 'actual-owned-windows-public-readonly-and-denial' and
                      proof.get('semanticsVersion') == 2 and proof.get('ordinaryInstallUpdateAcceptance') in ('BLOCKED', 'NOT RUN'),
                      'CANDIDATE_PUBLIC_COMMAND_SAFETY_SCOPE_REQUIRED')
            for item, expected_exit, expected_status in (('readOnlyVerify', 0, 'PASS'), ('unsafeUpdateDenial', 20, 'BLOCKED')):
                reference = proof.get(item)
                fields(reference, ('evidencePath', 'sha256'))
                child_name = str(h.safe_relative(reference['evidencePath']))
                h.require(child_name not in result and child_name != relative, 'CANDIDATE_PUBLIC_COMMAND_EVIDENCE_COLLISION')
                child_path = h.regular(path.parent / child_name)
                h.require(h.digest(child_path) == reference['sha256'], 'CANDIDATE_PUBLIC_COMMAND_EVIDENCE_CHANGED')
                child = h.read_json(child_path)
                h.require(child.get('executionScope') == 'actual-owned-windows-public-command' and
                          child.get('sourceCommit') == source and child.get('helperSha256') == helper and
                          child.get('installerSha256') == installer and child.get('exitCode') == expected_exit and
                          child.get('applicationEffectsStarted') is False and
                          child.get('baselineAdoptionOrNsisIntentCreated') is False and
                          child.get('applicationPreservationBeforeSha256') == child.get('applicationPreservationAfterSha256') and
                          isinstance(child.get('applicationPreservationBeforeSha256'), str) and
                          h.HASH.fullmatch(child['applicationPreservationBeforeSha256']),
                          'CANDIDATE_PUBLIC_COMMAND_ACTUAL_NO_EFFECT_PROOF_REQUIRED')
                h.require(type(child.get('exitCode')) is int, 'CANDIDATE_PUBLIC_COMMAND_EXIT_INTEGER_REQUIRED')
                raw = child.get('result')
                h.require(isinstance(raw, dict) and raw.get('status') == expected_status,
                          'CANDIDATE_RAW_PUBLIC_RESULT_MUST_REMAIN_TRUTHFUL')
                if item == 'readOnlyVerify':
                    h.require(child.get('operation') == 'verify' and raw.get('scope') == 'VERIFIED_BYTES_ONLY',
                              'CANDIDATE_VERIFY_IS_BYTES_ONLY')
                else:
                    h.require(child.get('operation') == 'update' and child.get('entryPoint') == '--apply-release' and
                              child.get('expectedReason') == raw.get('reason') and
                              raw.get('reason') in ('DIRECTORY_SID_OWNER_MISMATCH', 'PROFILE_WRITABLE_BY_OTHER_PRINCIPAL',
                                'LOCAL_UPDATE_COMPLETE_PROFILE_AND_PROGRAM_REQUIRED', 'LOCAL_PARTIAL_PROFILE_MARKERS_PRESERVED',
                                'LOCAL_RUNTIME_REGISTRATION_OR_CACHE_NOT_ONE_APPROVED_PREDECESSOR',
                                'LOCAL_ENABLED_OR_CUSTOM_PRODUCT_TASK_UNSUPPORTED_USE_INSPECT_LOCAL',
                                'LOCAL_ALTERNATIVE_PROFILE_PRESENT_REQUIRES_INSPECTION', 'LOCAL_PROFILE_CONFIGURATION_SCHEMA_UNSUPPORTED',
                                'LOCAL_QA_PROFILE_NOT_ADMITTED', 'REGULAR_FILE_REQUIRED') and
                              raw.get('application_effects') == 'NONE',
                              'CANDIDATE_EXPECTED_UNSAFE_INSTALLATION_DENIAL_REQUIRED')
                    native_ref = child.get('nativeFacts')
                    fields(native_ref, ('evidencePath', 'sha256'))
                    native_name = str(h.safe_relative(native_ref['evidencePath']))
                    h.require(native_name not in result and native_name not in (relative, child_name),
                              'CANDIDATE_NATIVE_FACTS_EVIDENCE_COLLISION')
                    native_path = h.regular(path.parent / native_name)
                    h.require(h.digest(native_path) == native_ref['sha256'] == raw.get('report_sha256'),
                              'CANDIDATE_NATIVE_FACTS_RAW_RECEIPT_BINDING_REQUIRED')
                    native = h.read_json(native_path)
                    h.require(isinstance(native, dict), 'CANDIDATE_NATIVE_FACTS_OBJECT_REQUIRED')
                    observation = native.get('observation', {})
                    context = child.get('testContext')
                    fields(context, ('site', 'environment', 'release', 'manifestSha256', 'localPolicyAsset',
                                     'localPolicySha256', 'programRoot', 'profileRoot', 'transactionId', 'sid'))
                    binding = observation.get('binding', {}) if isinstance(observation, dict) else {}
                    h.require(isinstance(observation, dict) and isinstance(binding, dict) and
                              context['environment'] in ('qa', 'staging'),
                              'CANDIDATE_ACTUAL_ORDINARY_INSPECTION_HEADER_REQUIRED')
                    h.require(native.get('schema_version') == 1 and native.get('kind') == 'READ_ONLY_LOCAL_RELEASE_OBSERVATION' and
                              native.get('status') == 'BLOCKED' and native.get('reason') == raw['reason'] and
                              native.get('application_effects') == 'NONE' and native.get('report_signed') is False and
                              observation.get('kind') == 'LOCAL_FACTS_UNDER_SIGNED_RELEASE_POLICY' and
                              observation.get('report_signed') is False and observation.get('operation') == 'update' and
                              observation.get('policy_asset') == context['localPolicyAsset'] and
                              observation.get('policy_sha256') == context['localPolicySha256'] and
                              observation.get('program_root') == context['programRoot'] and
                              observation.get('profile_root') == context['profileRoot'] and
                              all(binding.get(k) == context[v] for k,v in (('site','site'),('environment','environment'),
                                ('release','release'),('manifest_sha256','manifestSha256'),('transaction_id','transactionId'),('sid','sid'))) and
                              all(isinstance(context[k], str) and h.HASH.fullmatch(context[k]) for k in
                                  ('manifestSha256','localPolicySha256')) and
                              all(isinstance(context[k], str) and bool(context[k]) for k in
                                  ('programRoot','profileRoot','transactionId','sid','site','release')),
                              'CANDIDATE_ACTUAL_ORDINARY_INSPECTION_HEADER_REQUIRED')
                    h.safe_relative(context['localPolicyAsset'])
                    h.scan_public_evidence(native_path)
                    result[native_name] = native_path
                h.scan_public_evidence(child_path)
                result[child_name] = child_path
        result[relative] = evidence
    h.scan_public_evidence(path)
    return (result, value) if include_metadata else result


def windows_delivery(base, value, descriptor, installer, installer_hash, bundle):
    fields(value, ('configTemplate', 'runtimeManifest'), ('localAdmission',))
    template_path, runtime_path = (pinned_path(base, value[x]) for x in ('configTemplate', 'runtimeManifest'))
    template, runtime = h.read_json(template_path), h.read_json(runtime_path)
    fields(runtime, ('schemaVersion', 'fullInstallerSha256', 'architecture', 'files', 'uninstallerSha256'))
    h.require(type(runtime['schemaVersion']) is int and runtime['schemaVersion'] == 1 and
              runtime['fullInstallerSha256'] == installer_hash and runtime['architecture'] == 'x64' and
              h.HASH.fullmatch(runtime['uninstallerSha256'] or ''), 'CANDIDATE_WINDOWS_RUNTIME_IDENTITY_REQUIRED')
    mapping = runtime['files']
    h.require(isinstance(mapping, dict) and len(mapping) >= 3 and
              {'DARSHAN-Player.exe', 'resources/app.asar', 'resources/native/windows-cache-read-guard.exe'} <= set(mapping),
              'CANDIDATE_COMPLETE_WINDOWS_RUNTIME_REQUIRED')
    h.require(len({name.casefold() for name in mapping}) == len(mapping), 'CANDIDATE_WINDOWS_CASE_ALIAS')
    for name, digest in mapping.items():
        h.safe_relative(name)
        h.require(isinstance(digest, str) and h.HASH.fullmatch(digest), 'CANDIDATE_WINDOWS_RUNTIME_PIN_REQUIRED')
    fields(template, ('player',))
    player = template['player']
    h.require(isinstance(player, dict) and {'runtime', 'backend', 'transportTls'} <= set(player),
              'CANDIDATE_STATIC_WINDOWS_TEMPLATE_REQUIRED')
    h.require(player['transportTls'].get('enabled') is True and
              player['transportTls'].get('strictCertificateValidation') is True,
              'CANDIDATE_STRICT_WINDOWS_TLS_REQUIRED')
    for path in (template_path, runtime_path):
        h.scan_public_evidence(path)
    ca = h.regular(bundle / 'production/backend/certs/transport-ca.crt')
    h.require(h.digest(ca) == descriptor['tls']['ca_sha256'], 'CANDIDATE_WINDOWS_CA_BYTES_MISMATCH')
    assets = {'windows/config.template.json': template_path, 'windows/runtime-manifest.json': runtime_path,
              'windows/transport-ca.crt': ca}
    if 'localAdmission' in value:
        assets.update(windows_local_admission(base, value['localAdmission'], descriptor, runtime,
                                             installer.name, template_path, assets))
    return assets, template


def windows_local_admission(base, value, descriptor, runtime, installer_name, template_path, reserved):
    # Release capabilities are signed here. SID, roots, native reports and tasks
    # can only be discovered by the native helper on the actual target.
    fields(value, ('siteDescriptor', 'deploymentDescriptor', 'policy', 'assets'))
    site_path, deployment_path, policy_path = (pinned_path(base, value[x]) for x in
        ('siteDescriptor', 'deploymentDescriptor', 'policy'))
    site = validate_site_descriptor(h.read_json(site_path))
    h.require({k: v for k, v in site.items() if k != 'policy'} ==
              {k: v for k, v in descriptor.items() if k != 'policy'},
              'CANDIDATE_WINDOWS_SITE_BODY_MISMATCH')
    permitted = {'fresh', 'update', 'resume', 'recover', 'verify'}
    h.require(set(site['policy']['allowed_actions']) <= permitted and
              {'verify'} <= set(site['policy']['allowed_actions']) and
              site['policy']['valid_from'] == descriptor['policy']['valid_from'] and
              site['policy']['valid_until'] == descriptor['policy']['valid_until'],
              'CANDIDATE_WINDOWS_EXPLICIT_POLICY_REQUIRED')
    deployment, policy = h.read_json(deployment_path), h.read_json(policy_path)
    fields(deployment, ('schema_version', 'site_descriptor', 'site', 'environment', 'release',
                        'profile', 'runtime', 'local_admission_policy'))
    h.require(type(deployment['schema_version']) is int and deployment['schema_version'] == 1 and
              deployment['site_descriptor'] == 'windows/site-descriptor.json' and
              deployment['local_admission_policy'] == 'windows/local-admission-policy.json' and
              all(deployment[k] == descriptor[k] for k in ('site', 'environment', 'release')),
              'CANDIDATE_WINDOWS_DESCRIPTOR_CONTEXT_REQUIRED')
    fields(deployment['profile'], ('schema', 'compatible_from_schemas', 'config_template', 'transport_ca_asset'))
    compatible = deployment['profile']['compatible_from_schemas']
    h.require(isinstance(deployment['profile']['schema'], str) and
              re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', deployment['profile']['schema']) and
              isinstance(compatible, list) and all(isinstance(x, str) and
                  re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', x) for x in compatible) and
              len(set(compatible)) == len(compatible) and
              deployment['profile']['config_template'] == 'windows/config.template.json' and
              deployment['profile']['transport_ca_asset'] == 'windows/transport-ca.crt',
              'CANDIDATE_WINDOWS_STATIC_ASSET_PATHS_REQUIRED')
    fields(deployment['runtime'], ('installer', 'files', 'uninstaller_sha256'))
    h.require(deployment['runtime'] == {'installer': 'windows/' + installer_name,
              'files': runtime['files'], 'uninstaller_sha256': runtime['uninstallerSha256']},
              'CANDIDATE_WINDOWS_RUNTIME_DESCRIPTOR_CHANGED')
    fields(policy, ('schema_version', 'kind', 'site', 'environment', 'release', 'driver',
        'profile_layout', 'profile_schema_rule', 'allowed_operations', 'supported_os', 'predecessors',
        'candidate_uninstaller', 'fresh_cached_installers', 'transport_expectations', 'task_policy'))
    h.require(type(policy['schema_version']) is int and policy['schema_version'] == 1 and
              policy['kind'] == 'DARSHAN_WINDOWS_LOCAL_ADMISSION_V1' and
              all(policy[k] == descriptor[k] for k in ('site', 'environment', 'release')) and
              policy['driver'] == 'owned-user-nsis-v2' and
              policy['profile_layout'] == 'electron-userdata-v1' and
              policy['profile_schema_rule'] == 'PAIRED_NATIVE_JSON_V1' and
              policy['task_policy'] == 'REQUIRE_PRODUCT_TASKS_ABSENT',
              'CANDIDATE_WINDOWS_LOCAL_POLICY_CONTEXT_REQUIRED')
    transport = policy['transport_expectations']
    fields(transport, ('compatibility_generation', 'maximum_age_seconds'), ('server_release_id',))
    h.require(type(transport['compatibility_generation']) is int and 1 <= transport['compatibility_generation'] <= 2147483647 and
              type(transport['maximum_age_seconds']) is int and 1 <= transport['maximum_age_seconds'] <= 120 and
              ('server_release_id' not in transport or transport['server_release_id'] == descriptor['release']),
              'CANDIDATE_WINDOWS_SIGNED_TRANSPORT_EXPECTATIONS_REQUIRED')
    operations = policy['allowed_operations']
    h.require(isinstance(operations, list) and bool(operations) and len(set(operations)) == len(operations) and
              set(operations) <= {'fresh', 'update'} and set(operations) <= set(site['policy']['allowed_actions']),
              'CANDIDATE_WINDOWS_LOCAL_OPERATIONS_REQUIRED')
    fields(policy['supported_os'], ('minimum_inclusive', 'maximum_exclusive', 'minimum_dotnet_release'))
    h.require(all(isinstance(policy['supported_os'][k], str) and
                  re.fullmatch(r'[0-9]+(?:\.[0-9]+){1,3}', policy['supported_os'][k]) for k in
                  ('minimum_inclusive', 'maximum_exclusive')) and
              type(policy['supported_os']['minimum_dotnet_release']) is int and
              394802 <= policy['supported_os']['minimum_dotnet_release'] <= 2147483647,
              'CANDIDATE_WINDOWS_EXPLICIT_OS_BOUNDS_REQUIRED')
    def version(value):
        parts = tuple(int(x) for x in value.split('.'))
        h.require(all(0 <= x <= 2147483647 for x in parts), 'CANDIDATE_WINDOWS_EXPLICIT_OS_BOUNDS_REQUIRED')
        return parts + (0,) * (4 - len(parts))
    h.require(version(policy['supported_os']['minimum_inclusive']) <
              version(policy['supported_os']['maximum_exclusive']),
              'CANDIDATE_WINDOWS_EXPLICIT_OS_BOUNDS_REQUIRED')
    h.require(isinstance(value['assets'], dict), 'CANDIDATE_WINDOWS_LOCAL_ASSET_MAP_REQUIRED')
    assets = {str(h.safe_relative(name)): pinned_path(base, path) for name, path in value['assets'].items()}
    h.require(all(name.startswith('windows/') for name in assets) and
              len({name.casefold() for name in assets}) == len(assets) and
              not {name.casefold() for name in assets} &
                  {name.casefold() for name in (*reserved, 'windows/site-descriptor.json',
                    'windows/deployment.json', 'windows/local-admission-policy.json')},
              'CANDIDATE_WINDOWS_LOCAL_ASSET_COLLISION')
    required = {policy['candidate_uninstaller']}
    h.require(policy['candidate_uninstaller'] in assets and
              h.digest(assets[policy['candidate_uninstaller']]) == runtime['uninstallerSha256'],
              'CANDIDATE_WINDOWS_UNINSTALLER_BYTES_REQUIRED')
    predecessors = policy['predecessors']
    h.require(isinstance(predecessors, list) and len(predecessors) <= 8 and
              ('update' not in operations or bool(predecessors)),
              'CANDIDATE_WINDOWS_APPROVED_PREDECESSORS_REQUIRED')
    releases = set()
    for predecessor in predecessors:
        fields(predecessor, ('release', 'retained_installer', 'runtime_files',
                            'original_uninstaller_sha256', 'profile_schema'))
        release = predecessor['release']
        h.require(isinstance(release, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', release) and
                  release != descriptor['release'] and release not in releases and
                  predecessor['retained_installer'] in assets and
                  h.file_prefix(assets[predecessor['retained_installer']]) == b'MZ' and
                  isinstance(predecessor['original_uninstaller_sha256'], str) and
                  h.HASH.fullmatch(predecessor['original_uninstaller_sha256']) and
                  predecessor['profile_schema'] == deployment['profile']['schema'] and
                  predecessor['profile_schema'] in deployment['profile']['compatible_from_schemas'],
                  'CANDIDATE_WINDOWS_PREDECESSOR_CONTEXT_REQUIRED')
        releases.add(release); required.add(predecessor['retained_installer'])
        mapping = predecessor['runtime_files']
        h.require(isinstance(mapping, dict) and len(mapping) > 3 and
                  {'DARSHAN-Player.exe', 'resources/app.asar', 'resources/native/windows-cache-read-guard.exe'} <= set(mapping) and
                  len({name.casefold() for name in mapping}) == len(mapping),
                  'CANDIDATE_WINDOWS_PREDECESSOR_RUNTIME_REQUIRED')
        for name, pin in mapping.items():
            h.safe_relative(name)
            h.require(isinstance(pin, str) and h.HASH.fullmatch(pin), 'CANDIDATE_WINDOWS_PREDECESSOR_RUNTIME_REQUIRED')
    cached = policy['fresh_cached_installers']
    h.require(isinstance(cached, list) and 1 <= len(cached) <= 16 and
              all(isinstance(x, str) for x in cached) and len({x.casefold() for x in cached}) == len(cached),
              'CANDIDATE_WINDOWS_CACHE_CAPABILITY_REQUIRED')
    for name in cached:
        if name == 'ABSENT':
            continue
        h.require(name in assets and h.file_prefix(assets[name]) == b'MZ',
                  'CANDIDATE_WINDOWS_CACHE_CAPABILITY_REQUIRED')
        required.add(name)
    h.require(set(assets) == required, 'CANDIDATE_WINDOWS_UNDECLARED_LOCAL_ASSET')
    for path in (site_path, deployment_path, policy_path):
        h.scan_public_evidence(path)
    assets.update({'windows/site-descriptor.json': site_path, 'windows/deployment.json': deployment_path,
                   'windows/local-admission-policy.json': policy_path})
    return assets


def prerequisites(path, descriptor, bundle):
    value = h.read_json(path)
    fields(value, ('schemaVersion', 'kind', 'networkPolicy', 'automaticDowngrade', 'targets'))
    h.require(type(value['schemaVersion']) is int and value['schemaVersion'] == 1 and
              value['kind'] == 'darshan.staging-candidate-prerequisites.v1' and
              value['networkPolicy'] == 'deny' and value['automaticDowngrade'] is False,
              'CANDIDATE_OFFLINE_DECLARATIONS_REQUIRED')
    hosts = {host['id']: host for host in descriptor['hosts']}
    targets, seen, roles, payloads = value['targets'], set(), set(), {}
    h.require(isinstance(targets, list) and bool(targets), 'CANDIDATE_OFFLINE_TARGETS_REQUIRED')
    for target in targets:
        fields(target, ('id', 'platform', 'roles', 'requirements'))
        tid, platform, assigned = target['id'], target['platform'], target['roles']
        fields(platform, ('os', 'version', 'architecture'))
        h.require(tid in hosts and tid not in seen and all(isinstance(x, str) and x for x in platform.values()),
                  'CANDIDATE_OFFLINE_TARGET_IDENTITY_INVALID')
        seen.add(tid)
        linux = hosts[tid]['platform'] == 'linux'
        h.require(platform['os'] == ('ubuntu' if linux else 'windows') and
                  platform['architecture'] in (('amd64', 'arm64') if linux else ('x64',)),
                  'CANDIDATE_OFFLINE_PLATFORM_MISMATCH')
        h.require(isinstance(assigned, list) and bool(assigned) and len(set(assigned)) == len(assigned) and
                  set(assigned) <= set(h.ROLES if linux else ('player',)), 'CANDIDATE_OFFLINE_ROLES_INVALID')
        h.require(not roles & set(assigned), 'CANDIDATE_OFFLINE_ROLE_ASSIGNED_TWICE')
        roles.update(assigned)
        for role in assigned if linux else ():
            rows = (bundle / 'production' / role / 'images/IMAGE_MANIFEST.tsv').read_text().splitlines()
            h.require(all(row.split('\t')[3] == platform['architecture'] for row in rows),
                      'CANDIDATE_IMAGE_TARGET_ARCHITECTURE_MISMATCH')
        requirements, by_id = target['requirements'], {}
        h.require(isinstance(requirements, list) and bool(requirements), 'CANDIDATE_BASE_REQUIREMENTS_REQUIRED')
        for requirement in requirements:
            fields(requirement, ('id', 'version', 'architecture', 'dependencies', 'provider'))
            rid = requirement['id']
            h.require(isinstance(rid, str) and re.fullmatch(r'[A-Za-z0-9.+_-]{1,128}', rid) and rid not in by_id and
                      isinstance(requirement['version'], str) and bool(requirement['version']) and
                      not any(c in requirement['version'] for c in '*<>|') and
                      requirement['architecture'] in (platform['architecture'], 'all') and
                      isinstance(requirement['dependencies'], list), 'CANDIDATE_EXACT_BASE_REQUIREMENT_REQUIRED')
            by_id[rid] = requirement
            provider = requirement['provider']
            if provider.get('kind') == 'target-installed-unverified':
                fields(provider, ('kind', 'inspection'))
                h.require(provider['inspection'] == 'REQUIRED_TARGET_COLLECTION', 'CANDIDATE_INSPECTION_REQUIRED')
            else:
                fields(provider, ('kind', 'path', 'sha256', 'format', 'metadataPath', 'metadataSha256'))
                h.require(provider['kind'] == 'offline', 'CANDIDATE_INSTALLED_INVENTORY_NOT_AUTHORIZED')
                for name, pin in (('path', 'sha256'), ('metadataPath', 'metadataSha256')):
                    relative = str(h.safe_relative(provider[name]))
                    h.require(relative.casefold() != 'prerequisites.json', 'CANDIDATE_OFFLINE_RESERVED_PATH')
                    payload = h.regular(path.parent / relative)
                    h.require(h.digest(payload) == provider[pin], 'CANDIDATE_OFFLINE_PAYLOAD_CHANGED')
                    h.require(relative not in payloads, 'CANDIDATE_DUPLICATE_OFFLINE_PAYLOAD')
                    payloads[relative] = payload
                expected = {'id': rid, 'version': requirement['version'], 'architecture': requirement['architecture'],
                            'platform': platform, 'dependencies': requirement['dependencies']}
                h.require(h.read_json(payloads[provider['metadataPath']]) == expected,
                          'CANDIDATE_NATIVE_PACKAGE_METADATA_MISMATCH')
                payload = payloads[provider['path']]
                h.require(provider['format'] in (('deb',) if linux else ('exe', 'msi')) and
                          payload.suffix.lower() == '.' + provider['format'], 'CANDIDATE_OFFLINE_FORMAT_MISMATCH')
                with payload.open('rb') as stream:
                    magic = stream.read(8)
                h.require(magic == b'!<arch>\n' if linux else
                          (magic.startswith(b'MZ') if provider['format'] == 'exe' else magic == b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'),
                          'CANDIDATE_NATIVE_PACKAGE_FILE_SHAPE_MISMATCH')
        h.require((LINUX_CAPABILITIES if linux else WINDOWS_CAPABILITIES) <= set(by_id),
                  'CANDIDATE_BASE_CAPABILITY_MISSING')
        for requirement in requirements:
            dependencies = requirement['dependencies']
            h.require(all(isinstance(x, dict) and set(x) == {'id', 'version'} and x['id'] in by_id and
                          by_id[x['id']]['version'] == x['version'] for x in dependencies) and
                      len({x['id'] for x in dependencies}) == len(dependencies), 'CANDIDATE_BASE_DEPENDENCY_CLOSURE_MISSING')
    h.require(seen == set(hosts) and roles == set(h.ROLES) | {'player'}, 'CANDIDATE_COMPLETE_DECLARED_TARGET_CLOSURE_REQUIRED')
    h.scan_public_evidence(path)
    return payloads


def validate(config_path, release_key, release_pin, repo=h.ROOT):
    repo, config_path = pathlib.Path(repo).absolute(), h.regular(config_path).absolute()
    base, config = config_path.parent, h.read_json(config_path)
    fields(config, ('schemaVersion', 'kind', 'branch', 'sourceCommit', 'siteName', 'releaseId', 'bundleRoot',
                    'components', 'componentSourceCommits', 'sitePolicy', 'nativeHelper', 'windowsInstaller',
                    'windowsDelivery', 'prerequisites', 'candidateContract', 'localSafety', 'publicEvidence'),
           ('legacyR2', 'r2Supersession'))
    h.require(type(config['schemaVersion']) is int and config['schemaVersion'] == 1 and config['kind'] == INPUT_KIND and
              config['branch'] == 'release-01', 'CANDIDATE_INPUT_KIND_REQUIRED')
    h.require(h.public_fingerprint(release_key) == release_pin, 'INDEPENDENT_TRUST_PIN_MISMATCH')
    source = config['sourceCommit']
    h.require(isinstance(source, str) and re.fullmatch('[a-f0-9]{40}', source) and
              h.run(['git', '-C', repo, 'rev-parse', 'HEAD']).decode().strip() == source, 'SOURCE_COMMIT_MISMATCH')
    implementation = h.implementation_inventory(repo)
    runtime = h.runtime_inventory(implementation)
    h.require(h.RUNTIME_LINUX_FILES <= set(runtime) and all('scripts/single-vm/' + n in runtime for n in h.RUNTIME_ENGINE_FILES)
              and h.WINDOWS_BUILD_FILES <= set(implementation), 'CANDIDATE_CURRENT_RUNTIME_CLOSURE_REQUIRED')
    capabilities = h.verified_runtime_capabilities(repo, implementation, h.OPERATIONS)
    lifecycle = h.verified_complete_lifecycle(repo, implementation)
    h.require(not h.run(['git', '-C', repo, 'status', '--porcelain', '--untracked-files=all', '--',
                        'deployment', 'scripts/bundle', 'scripts/export', 'scripts/bootstrap', 'scripts/single-vm', 'scripts/site-time']).strip(),
              'IMPLEMENTATION_MUST_BE_COMMITTED_AND_CLEAN')
    site, release = config['siteName'], config['releaseId']
    h.require(all(isinstance(x, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', x) for x in (site, release)),
              'SITE_OR_RELEASE_INVALID')
    fields(config['components'], ('server', 'cms', 'media', 'player'))
    fields(config['componentSourceCommits'], ('server', 'cms', 'media', 'player'))
    paths = {name: h.configured_path(base, path) for name, path in config['components'].items()}
    manifests, component_files = h.verified_artifacts(repo, paths, release, config['componentSourceCommits'])
    bundle = h.configured_path(base, config['bundleRoot'])
    configuration = h.verify_bundle(repo, bundle, release_key, site, release, manifests)
    h.require_supported_recovery_mode(configuration, h.OPERATIONS, repo, bundle)
    policy_path = pinned_path(base, config['sitePolicy'])
    h.verify_signature(policy_path, pathlib.Path(str(policy_path) + '.sig'), release_key)
    policy = h.read_json(policy_path)
    h.require(policy.get('schemaVersion') == 1 and policy.get('siteName') == site and policy.get('releaseId') == release,
              'SITE_POLICY_IDENTITY_MISMATCH')
    h.sensitive_policy(bundle, policy, 'staging', release_pin)
    h.require(policy.get('descriptor', {}).get('path') == 'descriptor.json' and
              policy['descriptor'].get('signaturePath') == 'descriptor.json.sig', 'DELIVERABLE_DESCRIPTOR_PATHS_REQUIRED')
    descriptor_path = h.regular(policy_path.parent / 'descriptor.json')
    h.require(h.digest(descriptor_path) == policy['descriptor'].get('sha256'), 'DESCRIPTOR_HASH_MISMATCH')
    h.verify_signature(descriptor_path, pathlib.Path(str(descriptor_path) + '.sig'), release_key)
    descriptor = validate_site_descriptor(h.read_json(descriptor_path))
    h.require(descriptor['site'] == site and descriptor['release'] == release and descriptor['environment'] == 'staging',
              'CANDIDATE_DESCRIPTOR_CONTEXT_REQUIRED')
    contract_path = pinned_path(base, config['candidateContract'])
    h.verify_signature(contract_path, pathlib.Path(str(contract_path) + '.sig'), release_key)
    contract = validate_staging_candidate(h.read_json(contract_path), descriptor=descriptor)
    h.require(contract['source_commit'] == source, 'CANDIDATE_CONTRACT_SOURCE_MISMATCH')
    h.require((contract['kind'] == SUPERSESSION_KIND) == ('r2Supersession' in config),
              'CANDIDATE_V2_R2_SUPERSESSION_INPUTS_REQUIRED')
    fields(config['nativeHelper'], ('path', 'manifestPath'))
    fields(config['windowsInstaller'], ('path', 'sha256', 'kind'))
    helper, helper_manifest_path = (pinned_path(base, config['nativeHelper'][x]) for x in ('path', 'manifestPath'))
    installer = pinned_path(base, config['windowsInstaller']['path'])
    helper_hash, installer_hash = h.digest(helper), h.digest(installer)
    h.require(helper.name == 'Deploy-Player.exe' and h.file_prefix(helper) == h.file_prefix(installer) == b'MZ' and
              config['windowsInstaller']['kind'] == 'full-nsis' and config['windowsInstaller']['sha256'] == installer_hash,
              'MATCHING_FULL_WINDOWS_INSTALLER_REQUIRED')
    manifest = h.read_json(helper_manifest_path)
    h.require(manifest.get('contractSchemaVersion') == 1 and manifest.get('sourceCommit') == source and
              manifest.get('releaseId') == release and manifest.get('architecture') == 'x64' and
              manifest.get('targetFramework') == '.NETFramework,Version=v4.6.2' and
              manifest.get('executableSha256') == helper_hash and manifest.get('installerSha256') == installer_hash and
              manifest.get('embeddedReleasePublicKeySha256') == release_pin, 'NATIVE_HELPER_PROVENANCE_MISMATCH')
    h.require(any(pin == installer_hash and name.lower().endswith('.exe') for name, pin in component_files['player'].items()) and
              any(h.digest(path) == installer_hash for name, path in h.files(bundle / 'production/electron').items() if name.lower().endswith('.exe')),
              'CANDIDATE_INSTALLER_CANONICAL_CLOSURE_MISMATCH')
    windows_assets, template = windows_delivery(base, config['windowsDelivery'], descriptor, installer, installer_hash, bundle)
    if 'localAdmission' in config['windowsDelivery']:
        h.require(component_files['player'].get('RUNTIME_MANIFEST.json') ==
                  h.digest(windows_assets['windows/runtime-manifest.json']),
                  'CANDIDATE_WINDOWS_RUNTIME_MUST_MATCH_CANONICAL_EXPORT')
    semantic = h.verify_mapping(bundle, configuration, descriptor, h.read_json, h.digest, template)
    prerequisites_path = pinned_path(base, config['prerequisites'])
    payloads = prerequisites(prerequisites_path, descriptor, bundle)
    safety_path = pinned_path(base, config['localSafety'])
    evidence, safety_value = local_safety(safety_path, source, helper_hash, installer_hash, release_key, include_metadata=True)
    if safety_value['kind'] == 'darshan.staging-candidate-local-safety.v2':
        h.require('windows/local-admission-policy.json' in windows_assets,
                  'CANDIDATE_SAFETY_V2_SUPPORTED_LOCAL_ENTRY_REQUIRED')
    h.require(isinstance(config['publicEvidence'], dict), 'CANDIDATE_PUBLIC_EVIDENCE_MAP_REQUIRED')
    for relative, path in config['publicEvidence'].items():
        relative = str(h.safe_relative(relative))
        h.require(relative.casefold() not in {name.casefold() for name in evidence} and
                  relative.casefold() not in ('local-safety.json', 'local-safety.json.sig'), 'CANDIDATE_EVIDENCE_COLLISION')
        evidence[relative] = pinned_path(base, path)
        h.scan_public_evidence(evidence[relative])
    supersession = r2_supersession_inputs(base, config['r2Supersession'], repo=repo, bundle=bundle,
        descriptor=descriptor, contract=contract, key=release_key, key_pin=release_pin) if 'r2Supersession' in config else None
    bindings = {'sourceCommit': source, 'implementationFiles': implementation, 'runtimeFiles': runtime,
                'runtimeCapabilities': capabilities, 'lifecycleCoverage': lifecycle, 'componentFiles': component_files,
                'bundleManifestSha256': h.digest(bundle / 'SHA256SUMS.txt'), 'sitePolicySha256': h.digest(policy_path),
                'descriptorSha256': h.digest(descriptor_path), 'nativeHelperSha256': helper_hash,
                'nativeHelperManifestSha256': h.digest(helper_manifest_path), 'windowsInstallerSha256': installer_hash,
                'candidateContractSha256': h.digest(contract_path), 'localSafetySha256': h.digest(safety_path),
                'prerequisitesSha256': h.digest(prerequisites_path), 'semanticMapping': semantic,
                'windowsAssets': {name: h.digest(path) for name, path in windows_assets.items()}}
    if supersession:
        bindings['r2SupersessionFiles'] = {name: h.digest(path) for name, path in supersession['assets'].items()}
    legacy = None
    if 'legacyR2' in config:
        fields(config['legacyR2'], ('path',))
        legacy = h.configured_path(base, config['legacyR2']['path'])
        h.require(h.digest(legacy / 'checksums/PACKAGE_SHA256SUMS.txt') ==
                  '9900ff1c94b6cb80be6e0bb48fb982e92895cc5cadaa24d087f5f044e0eec8f8' and
                  h.public_fingerprint(legacy / 'trust/release-signing.pem') ==
                  '7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c', 'CANDIDATE_EXACT_LEGACY_R2_REQUIRED')
        h.checksum_manifest(legacy, 'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig',
                            legacy / 'trust/release-signing.pem', {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'})
    planned = {'runtime/bundle/' + name: digest for name, digest in h.inventory(bundle).items()}
    planned.update({'runtime/' + name: digest for name, digest in runtime.items()})
    planned.update({name: h.digest(path) for name, path in windows_assets.items()})
    planned.update({'offline/' + name: h.digest(path) for name, path in payloads.items()})
    planned.update({'evidence/' + name: h.digest(path) for name, path in evidence.items()})
    planned.update({'deploy.sh': h.digest(repo / 'deployment/deploy.sh'), 'Deploy-Player.exe': helper_hash,
                    'windows/helper-manifest.json': h.digest(helper_manifest_path),
                    'windows/' + installer.name: installer_hash, 'site/policy.json': h.digest(policy_path),
                    'site/policy.json.sig': h.digest(pathlib.Path(str(policy_path) + '.sig')),
                    'site/descriptor.json': h.digest(descriptor_path),
                    'site/descriptor.json.sig': h.digest(pathlib.Path(str(descriptor_path) + '.sig')),
                    'offline/prerequisites.json': h.digest(prerequisites_path),
                    'evidence/local-safety.json': h.digest(safety_path),
                    'evidence/local-safety.json.sig': h.digest(pathlib.Path(str(safety_path) + '.sig')),
                    CONTRACT_PATH: h.digest(contract_path), CONTRACT_PATH + '.sig': h.digest(pathlib.Path(str(contract_path) + '.sig')),
                    'trust/release-signing.pem': h.digest(pathlib.Path(release_key)),
                    'RECOVERY.md': h.digest(repo / 'deployment/package/RECOVERY.md')})
    if legacy:
        planned.update({'legacy/r2-original/' + name: digest for name, digest in h.inventory(legacy).items()})
    if supersession:
        h.require(not {name.casefold() for name in planned} &
                  {name.casefold() for name in supersession['assets']}, 'R2_SUPERSESSION_PAYLOAD_COLLISION')
        planned.update(bindings['r2SupersessionFiles'])
    h.require(len({name.casefold() for name in planned}) == len(planned), 'CANDIDATE_CASE_COLLIDING_PAYLOAD')
    for binding in contract.get('input_bindings', {}).values():
        h.require(planned.get(binding['path']) == binding['sha256'], 'CANDIDATE_DECLARED_INPUT_BINDING_CHANGED')
    for scope in contract['operation_scopes']:
        for item in scope['required_inputs']:
            h.require(item['collection_command'][0] in planned, 'CANDIDATE_COLLECTION_TOOL_NOT_PLANNED')
    inputs = [policy_path, pathlib.Path(str(policy_path) + '.sig'), descriptor_path, pathlib.Path(str(descriptor_path) + '.sig'),
              helper, helper_manifest_path, installer, contract_path, pathlib.Path(str(contract_path) + '.sig'), prerequisites_path,
              safety_path, pathlib.Path(str(safety_path) + '.sig'), pathlib.Path(release_key), *windows_assets.values(),
              *payloads.values(), *evidence.values(), *(supersession['assets'].values() if supersession else ())]
    return dict(config=config, repo=repo, releaseKey=pathlib.Path(release_key), releasePin=release_pin, bundle=bundle,
                bundleFiles=h.inventory(bundle), bindings=bindings, policy=policy_path, descriptor=descriptor_path,
                helper=helper, helperManifest=helper_manifest_path, installer=installer, windowsAssets=windows_assets,
                contract=contract_path, contractValue=contract, prerequisites=prerequisites_path, payloads=payloads,
                safety=safety_path, safetyValue=safety_value, evidence=evidence, legacy=legacy, legacyFiles=h.inventory(legacy) if legacy else {},
                supersession=supersession,
                plannedFiles=planned,
                copyInputHashes={str(path): h.digest(path) for path in inputs})


def generate(value, destination, signing_key):
    destination = pathlib.Path(destination).absolute()
    h.require(not destination.exists() and not destination.is_symlink() and
              not any(p.is_symlink() for p in destination.parents), 'OUTPUT_ALREADY_EXISTS_OR_LINKED')
    h.require(destination != value['repo'] and value['repo'] not in destination.parents, 'HANDOFF_OUTPUT_MUST_BE_OUTSIDE_SOURCE')
    h.require(h.private_public_fingerprint(h.regular(signing_key)) == value['releasePin'], 'HANDOFF_SIGNER_PIN_MISMATCH')
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = pathlib.Path(tempfile.mkdtemp(prefix='.darshan-staging-candidate-', dir=destination.parent))
    def copy(source, name):
        target = temporary / h.safe_relative(name)
        h.require(not target.exists() and not target.is_symlink(), 'CANDIDATE_PAYLOAD_COLLISION')
        h.copy_file(source, target)
    try:
        for name, path in h.files(value['bundle']).items():
            copy(path, 'runtime/bundle/' + name)
        h.require(h.inventory(temporary / 'runtime/bundle') == value['bundleFiles'], 'BUNDLE_CHANGED_DURING_ASSEMBLY')
        for name in value['bindings']['runtimeFiles']:
            copy(value['repo'] / name, 'runtime/' + name)
        for source, name in ((value['repo'] / 'deployment/deploy.sh', 'deploy.sh'), (value['helper'], 'Deploy-Player.exe'),
                             (value['helperManifest'], 'windows/helper-manifest.json'),
                             (value['installer'], 'windows/' + value['installer'].name),
                             (value['policy'], 'site/policy.json'), (pathlib.Path(str(value['policy']) + '.sig'), 'site/policy.json.sig'),
                             (value['descriptor'], 'site/descriptor.json'), (pathlib.Path(str(value['descriptor']) + '.sig'), 'site/descriptor.json.sig'),
                             (value['contract'], CONTRACT_PATH), (pathlib.Path(str(value['contract']) + '.sig'), CONTRACT_PATH + '.sig'),
                             (value['prerequisites'], 'offline/prerequisites.json'), (value['safety'], 'evidence/local-safety.json'),
                             (pathlib.Path(str(value['safety']) + '.sig'), 'evidence/local-safety.json.sig'),
                             (value['releaseKey'], 'trust/release-signing.pem')):
            copy(source, name)
        for name, path in value['windowsAssets'].items():
            copy(path, name)
        for name, path in value['payloads'].items():
            copy(path, 'offline/' + name)
        for name, path in value['evidence'].items():
            copy(path, 'evidence/' + name)
        if value['legacy']:
            for name, path in h.files(value['legacy']).items():
                copy(path, 'legacy/r2-original/' + name)
            h.require(h.inventory(temporary / 'legacy/r2-original') == value['legacyFiles'], 'LEGACY_R2_CHANGED_DURING_ASSEMBLY')
        if value['supersession']:
            for name, path in value['supersession']['assets'].items():
                copy(path, name)
        for binding in value['contractValue'].get('input_bindings', {}).values():
            h.require(h.digest(h.regular(temporary / h.safe_relative(binding['path']))) == binding['sha256'],
                      'CANDIDATE_DECLARED_INPUT_BINDING_CHANGED')
        copy(value['repo'] / 'deployment/package/RECOVERY.md', 'RECOVERY.md')
        for name, digest in value['plannedFiles'].items():
            h.require(h.digest(h.regular(temporary / h.safe_relative(name))) == digest,
                      'CANDIDATE_COPIED_INPUT_PIN_CHANGED')
        h.write_json(temporary / 'IMPLEMENTATION_PROVENANCE.json', value['bindings'])
        h.write_json(temporary / 'HANDOFF.json', {'schemaVersion': 1, 'kind': 'darshan.staging-test-candidate.v1',
            'siteName': value['config']['siteName'], 'releaseId': value['config']['releaseId'],
            'sourceCommit': value['config']['sourceCommit'], 'state': 'SIGNED_STAGING_TEST_CANDIDATE',
            'productionQualification': 'NOT_QUALIFIED', 'targetAcceptance': NOT_RUN,
            'localSafetyAcceptanceLimits': value['safetyValue'].get('acceptanceLimits'),
            'mandatoryTargetChecks': {name: NOT_RUN for name in h.GATES},
            'mutationAuthority': 'EXACT_R2_SUPERSESSION_REQUIRES_LOCKED_TARGET_READMISSION' if value['supersession'] else
                                 'REQUIRES_NEW_VERIFIED_OPERATION_CONTRACT',
            'windowsMutationAuthority': 'SIGNED_RELEASE_POLICY_REQUIRES_NATIVE_LOCAL_ADMISSION' if
                'windows/local-admission-policy.json' in value['windowsAssets'] else
                'NOT_INCLUDED_TARGET_PLAN_AND_ADMISSION_REQUIRED',
            'runtimeBundlePath': 'runtime/bundle', 'candidateContract': CONTRACT_PATH,
            'runtimeFiles': {'runtime/' + name: digest for name, digest in value['bindings']['runtimeFiles'].items()},
            'semanticMapping': value['bindings']['semanticMapping'], 'targetNetworkPolicy': 'deny', 'automaticDowngrade': False,
            'legacyR2': {'path': 'legacy/r2-original', 'purpose': 'HISTORICAL_RECOVERY_ONLY_NOT_CURRENT_ROLES'} if value['legacy'] else None})
        # Re-admit the copied signed evidence, not mutable source paths. This
        # catches a changed child between input validation and later copy pins.
        copied_evidence, copied_safety = local_safety(temporary / 'evidence/local-safety.json',
            value['config']['sourceCommit'], value['bindings']['nativeHelperSha256'],
            value['bindings']['windowsInstallerSha256'], value['releaseKey'], include_metadata=True)
        h.require(copied_safety == value['safetyValue'] and
                  h.read_json(temporary / 'HANDOFF.json')['localSafetyAcceptanceLimits'] == copied_safety.get('acceptanceLimits'),
                  'CANDIDATE_COPIED_SAFETY_SEMANTICS_CHANGED')
        (temporary / 'checksums').mkdir(mode=0o700)
        sums = temporary / 'checksums/PACKAGE_SHA256SUMS.txt'
        sums.write_text(''.join(digest + '  ' + name + '\n' for name, digest in h.inventory(temporary).items()))
        signature = temporary / 'checksums/PACKAGE_SHA256SUMS.sig'
        h.run(['openssl', 'dgst', '-sha256', '-sign', signing_key, '-out', signature, sums])
        h.checksum_manifest(temporary, 'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig',
                           value['releaseKey'], {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'})
        verify_candidate_output(temporary, value, h.digest(sums))
        for source, digest in value['copyInputHashes'].items():
            h.require(h.digest(h.regular(source)) == digest, 'INPUT_CHANGED_DURING_ASSEMBLY')
        for name, digest in value['bindings']['implementationFiles'].items():
            h.require(h.digest(value['repo'] / name) == digest, 'SOURCE_CHANGED_DURING_ASSEMBLY')
        receipt = {'schemaVersion': 1, 'kind': 'darshan.independent-bootstrap-receipt.v1',
            'deliveryKind': 'darshan.staging-test-candidate.v1', 'packageManifestSha256': h.digest(sums),
            'releasePublicKeySha256': value['releasePin'],
            'bootstrapFiles': {name: h.digest(temporary / name) for name in ('deploy.sh', 'Deploy-Player.exe')},
            'productionQualification': 'NOT_QUALIFIED', 'targetAcceptance': NOT_RUN,
            'deliveryRequirement': 'Verify via independent approved channel BEFORE executing any delivered byte.'}
        h.publish_noreplace(temporary, destination)
        return {'status': 'SIGNED_STAGING_TEST_CANDIDATE', 'output': str(destination),
                'productionQualification': 'NOT_QUALIFIED', 'targetAcceptance': NOT_RUN, 'independentBootstrapReceipt': receipt}
    except BaseException:
        shutil.rmtree(temporary)
        raise


def verify_candidate_bindings(package, value, manifest_sha256):
    """Pure sealed runtime bindings only; not complete delivery verification."""
    from deployment.staging_candidate import load_candidate
    descriptor, contract, trust = load_candidate(package, expected_manifest_sha256=manifest_sha256,
        trust_anchor_path=value['releaseKey'], trust_anchor_sha256=value['releasePin'])
    h.require(contract == value['contractValue'], 'CANDIDATE_ASSEMBLED_CONTRACT_CHANGED')
    if value['supersession']:
        from deployment.r2_supersession import supersession_binding
        config = value['supersession']['config']
        for scope in contract['operation_scopes']:
            intent = {'schema_version': 1, 'action': scope['operation'],
                **{name: descriptor[name] for name in ('site', 'environment', 'release')},
                'transaction_id': scope['transaction_id'], 'from_release': scope['from_release'],
                'authorization_ref': config['authorization_ref']}
            try:
                observed, _, _ = supersession_binding(package, intent, descriptor, trust)
            except Exception as error:
                if type(error).__name__ in ('HostRefused', 'Refused', 'ImportRefused'):
                    raise h.HandoffError(str(error)) from None
                raise
            h.require(observed == config, 'CANDIDATE_ASSEMBLED_SUPERSESSION_CHANGED')

    return descriptor, contract, trust


def verify_candidate_output(package, value, manifest_sha256):
    """Complete assembled delivery readback; never target effects."""
    descriptor, contract, trust = verify_candidate_bindings(package, value, manifest_sha256)
    _, safety = local_safety(package / 'evidence/local-safety.json', value['config']['sourceCommit'],
        value['bindings']['nativeHelperSha256'], value['bindings']['windowsInstallerSha256'],
        value['releaseKey'], include_metadata=True)
    h.require(safety == value['safetyValue'] and
              h.read_json(package / 'HANDOFF.json')['localSafetyAcceptanceLimits'] == safety.get('acceptanceLimits'),
              'CANDIDATE_ASSEMBLED_SAFETY_LIMITS_CHANGED')
    # Recheck endpoint/TLS/local capability semantics on the copied payload too;
    # newly computed copy hashes cannot authenticate a late semantic mutation.
    delivery = {'configTemplate': 'windows/config.template.json', 'runtimeManifest': 'windows/runtime-manifest.json'}
    if 'localAdmission' in value['config']['windowsDelivery']:
        h.require(h.digest(package / 'windows/runtime-manifest.json') ==
                  value['bindings']['componentFiles']['player'].get('RUNTIME_MANIFEST.json'),
                  'CANDIDATE_ASSEMBLED_RUNTIME_DIFFERS_FROM_CANONICAL_EXPORT')
        delivery['localAdmission'] = {'siteDescriptor': 'windows/site-descriptor.json',
            'deploymentDescriptor': 'windows/deployment.json', 'policy': 'windows/local-admission-policy.json',
            'assets': {name: name for name in value['config']['windowsDelivery']['localAdmission']['assets']}}
    copied_assets, template = windows_delivery(package, delivery, descriptor,
        package / 'windows' / value['installer'].name, value['bindings']['windowsInstallerSha256'], package / 'runtime/bundle')
    h.require(set(copied_assets) == set(value['windowsAssets']), 'CANDIDATE_ASSEMBLED_WINDOWS_CLOSURE_CHANGED')
    observed_mapping = h.verify_mapping(package / 'runtime/bundle', h.read_json(package / 'runtime/bundle/CONFIGURATION_MANIFEST.json'),
        descriptor, h.read_json, h.digest, template)
    h.require(observed_mapping == value['bindings']['semanticMapping'], 'CANDIDATE_ASSEMBLED_ENDPOINT_MAPPING_CHANGED')

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=COMMANDS)
    parser.add_argument('--config', required=True, type=pathlib.Path)
    parser.add_argument('--release-trust-key', required=True, type=pathlib.Path)
    parser.add_argument('--release-trust-sha256', required=True)
    parser.add_argument('--output', type=pathlib.Path)
    parser.add_argument('--signing-key', type=pathlib.Path)
    args = parser.parse_args(argv)
    try:
        value = validate(args.config, args.release_trust_key, args.release_trust_sha256)
        if args.command == 'candidate-generate':
            h.require(args.output is not None and args.signing_key is not None, 'OUTPUT_AND_EXTERNAL_SIGNER_REQUIRED')
            result = generate(value, args.output, args.signing_key)
        else:
            result = {'status': 'VALIDATED_STAGING_TEST_CANDIDATE_INPUTS', 'command': args.command,
                      'productionQualification': 'NOT_QUALIFIED', 'targetAcceptance': NOT_RUN,
                      'mutationAuthority': False, 'targetActions': False, 'downloads': False}
        print(json.dumps(result, indent=2))
        return 0
    except (h.HandoffError, ContractError, OSError, ValueError, KeyError, TypeError, AttributeError, IndexError,
            h.subprocess.SubprocessError, h.tarfile.TarError) as error:
        print(json.dumps({'status': 'BLOCKED', 'command': args.command,
                          'reason': str(error) if isinstance(error, (h.HandoffError, ContractError)) else type(error).__name__,
                          'handoffWritten': False, 'targetActions': False, 'downloads': False}))
        return 2

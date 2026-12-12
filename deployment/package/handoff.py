#!/usr/bin/env python3
"""One fail-closed offline handoff generator; consumes canonical artifacts, never builds apps."""
from __future__ import annotations
import argparse
import ctypes
import datetime
import errno
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'deployment/offline'))
from deployment.contract.site import validate_site_descriptor, canonical_sha256, ContractError
from deployment.recovery.forward import validate_strategy as validate_forward_strategy
from deployment.capabilities import assess_runtime_capabilities, assess_complete_lifecycle
from semantic_mapping import SemanticError, verify_mapping
from prerequisites import ClosureError, digest, regular, safe_relative, validate_closure

CAPABILITY_SOURCE = 'deployment/capabilities.py'
TRUSTED_CAPABILITY_SHA256 = digest(ROOT / CAPABILITY_SOURCE)

GATES = ('contract-v1', 'discovery-v1', 'preservation-v1', 'transaction-crash-v1',
         'recovery-modes-v1', 'windows-helper-native-v1', 'windows-paired-update-v1',
         'windows-playback-v1', 'offline-closure-v1', 'asset-parity-v1',
         'lifecycle-final-commands-v1', 'package-integrity-v1')
ROLES = ('data', 'valkey', 'backend', 'cms', 'observability', 'media', 'recovery')
OPERATIONS = {'fresh', 'update', 'reset', 'legacy-cms', 'resume', 'recover', 'verify', 'status'}
HASH = re.compile(r'[a-f0-9]{64}')


class HandoffError(ValueError):
    pass


def require(condition, reason):
    if not condition:
        raise HandoffError(reason)


def run(argv, *, cwd=None, env=None):
    result = subprocess.run(list(map(str, argv)), cwd=cwd, env=env, capture_output=True)
    require(result.returncode == 0, 'VERIFICATION_COMMAND_FAILED:' + pathlib.Path(str(argv[0])).name)
    return result.stdout


def read_json(path):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result, 'DUPLICATE_JSON_KEY')
            result[key] = value
        return result
    require(regular(path).stat().st_size <= 16 * 1024 * 1024, 'STRUCTURED_INPUT_SIZE_LIMIT')
    def nonfinite(_):
        raise HandoffError('NONFINITE_JSON_NUMBER')
    value = json.loads(regular(path).read_text(), object_pairs_hook=unique, parse_constant=nonfinite)
    require(isinstance(value, dict), 'JSON_OBJECT_REQUIRED')
    return value


def files(root):
    root = pathlib.Path(root)
    require(root.is_dir() and not root.is_symlink(), 'DIRECTORY_REQUIRED')
    result = {}
    for current, directories, names in os.walk(root, followlinks=False):
        for name in directories + names:
            candidate = pathlib.Path(current) / name
            require(not candidate.is_symlink(), 'SYMLINK_FORBIDDEN')
        for name in names:
            p = regular(pathlib.Path(current) / name)
            require(p.stat().st_nlink == 1, 'HARDLINK_FORBIDDEN')
            relative = p.relative_to(root).as_posix()
            safe_relative(relative)
            result[relative] = p
    require(len({name.casefold() for name in result}) == len(result), 'CASE_COLLIDING_PAYLOAD_PATH')
    return dict(sorted(result.items()))


def inventory(root):
    return {name: digest(path) for name, path in files(root).items()}


def public_fingerprint(key):
    run(['openssl', 'rsa', '-pubin', '-in', regular(key), '-noout'])
    der = run(['openssl', 'pkey', '-pubin', '-in', regular(key), '-outform', 'DER'])
    return hashlib.sha256(der).hexdigest()


def verify_signature(payload, signature, key):
    run(['openssl', 'dgst', '-sha256', '-verify', regular(key), '-signature', regular(signature), regular(payload)])


def checksum_manifest(root, name, signature, key, exclusions):
    root = pathlib.Path(root)
    verify_signature(root / name, root / signature, key)
    expected = {}
    for line in regular(root / name).read_text().splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})  (.+)', line)
        require(match is not None, 'MALFORMED_CHECKSUM_MANIFEST')
        relative = match[2].removeprefix('./')
        safe_relative(relative)
        require(relative not in expected and relative not in exclusions, 'DUPLICATE_OR_RESERVED_CHECKSUM_PATH')
        expected[relative] = match[1]
    actual = files(root)
    require(set(expected) == set(actual) - set(exclusions), 'SIGNED_PAYLOAD_CLOSURE_MISMATCH')
    for relative, value in expected.items():
        require(digest(actual[relative]) == value, 'SIGNED_PAYLOAD_CHECKSUM_MISMATCH')
    return expected


def implementation_inventory(repo):
    """Only committed/staged source paths; ignored local keys are never a payload.

    Clean-tree validation below rejects staged/untracked changes before release.
    The gate receipt binds these exact tracked implementation bytes.
    """
    prefixes = ('deployment', 'scripts/bundle', 'scripts/export', 'scripts/bootstrap',
                'scripts/single-vm', 'scripts/site-time')
    tracked = run(['git', '-C', repo, 'ls-files', '-z', '--', *prefixes]).decode().split('\0')
    result = {}
    for name in tracked:
        if not name:
            continue
        safe_relative(name)
        if '__pycache__' in pathlib.PurePosixPath(name).parts or name.endswith('.pyc'):
            continue
        path = regular(repo / name)
        require(path.stat().st_nlink == 1, 'HARDLINK_FORBIDDEN')
        result[name] = digest(path)
    return dict(sorted(result.items()))


RUNTIME_ENGINE_FILES = frozenset((
    'authority-maintenance.sh', 'check-host.sh', 'check-preserved-live-inputs.py', 'database_fingerprint.py',
    'inspect-single-vm.py', 'install-single-vm.sh', 'legacy_import.py', 'manage-single-vm.sh', 'prepare-admin-input.sh',
    'preservation.py', 'recover-old-cms.sh', 'reinitialize-application-database.sql', 'render-rollback-entry.py',
    'replacement_actuation.py', 'replacement_admission.py',
    'replacement_control.py', 'replacement_host.py', 'replacement_transaction.py', 'reset-application-valkey.py',
    'security_identity_transfer.py', 'security_identity_transfer.sql', 'security-identity-guard.py',
    'restore-retired-application-database.sql', 'single_vm_update.py', 'start-replacement.sh',
    'update_metadata.py', 'validate-admin-input.py', 'verify-package.sh'))


RUNTIME_LINUX_FILES = frozenset((
    'deployment/__init__.py', 'deployment/main.py', 'deployment/linux.py', 'deployment/image_archive.py', 'deployment/continuation.py', 'deployment/r2_supersession.py', 'deployment/staging_candidate.py',
    CAPABILITY_SOURCE, 'deployment/contract/__init__.py', 'deployment/contract/site.py',
    'deployment/contract/trust.py', 'deployment/contract/staging_candidate.py', 'deployment/discovery/__init__.py', 'deployment/discovery/inventory.py',
    'deployment/discovery/admission.py', 'deployment/offline/prerequisites.py',
    'deployment/recovery/__init__.py', 'deployment/recovery/crypto.py', 'deployment/recovery/evidence.py',
    'deployment/recovery/preflight.py', 'deployment/recovery/forward.py'))

WINDOWS_BUILD_FILES = frozenset('deployment/windows/' + name for name in (
    'build.cmd', 'src/DeploymentCore.cs', 'src/DeployPlayer.cs', 'src/OwnedFreshNsis.cs',
    'src/PreservationAdmission.cs', 'src/NativePreservation.cs', 'src/OwnedPairedNsis.cs',
    'src/NativeDoctorAcceptance.cs', 'src/NativeProfileAdoption.cs',
    'src/ProfileCheckpoint.cs', 'src/ManagedTaskLease.cs', 'src/ManagedLaunchResolver.cs',
    'src/NativeLaunchSecurity.cs', 'src/NativeLocalAdmission.cs'))
BACKEND_RECOVERY_FILES = frozenset(('deployment/__init__.py', 'deployment/recovery/__init__.py',
    'deployment/recovery/crypto.py', 'deployment/recovery/evidence.py', 'deployment/recovery/preflight.py',
    'scripts/single-vm/database_fingerprint.py'))


def runtime_inventory(implementation):
    """Separate deliverable Linux runtime from full tested-source provenance."""
    result = {}
    for name, value in implementation.items():
        path = pathlib.PurePosixPath(name)
        engine = path.parent.as_posix() == 'scripts/single-vm' and path.name in RUNTIME_ENGINE_FILES
        if name in RUNTIME_LINUX_FILES or engine:
            result[name] = value
    return dict(sorted(result.items()))


def verified_runtime_capabilities(repo, implementation, operations):
    """Use only this generator's trusted registry, bound to exact delivered source.

    Signed policies and gate claims cannot register an unimplemented adapter.
    No source from the supplied repository is imported or executed here.
    """
    require(implementation.get(CAPABILITY_SOURCE) == TRUSTED_CAPABILITY_SHA256 and
            digest(regular(pathlib.Path(repo) / CAPABILITY_SOURCE)) == TRUSTED_CAPABILITY_SHA256 and
            digest(regular(ROOT / CAPABILITY_SOURCE)) == TRUSTED_CAPABILITY_SHA256,
            'MATCHING_GENERATOR_CAPABILITY_SOURCE_REQUIRED')
    assessment = assess_runtime_capabilities(operations)
    require(isinstance(assessment, dict) and set(assessment) == {'schema_version', 'status',
            'supported_operations', 'unsupported_operations'} and type(assessment.get('schema_version')) is int and
            assessment['schema_version'] == 1, 'RUNTIME_CAPABILITY_ASSESSMENT_INVALID')
    require(assessment['status'] == 'PASS' and assessment['unsupported_operations'] == [] and
            assessment['supported_operations'] == sorted(set(operations)),
            'UNSUPPORTED_PUBLIC_RUNTIME_OPERATIONS')
    return assessment


def verified_complete_lifecycle(repo, implementation):
    """Source-owned case coverage cannot be enabled by policies or signed labels."""
    require(implementation.get(CAPABILITY_SOURCE) == TRUSTED_CAPABILITY_SHA256 and
            digest(regular(pathlib.Path(repo) / CAPABILITY_SOURCE)) == TRUSTED_CAPABILITY_SHA256 and
            digest(regular(ROOT / CAPABILITY_SOURCE)) == TRUSTED_CAPABILITY_SHA256,
            'MATCHING_GENERATOR_CAPABILITY_SOURCE_REQUIRED')
    assessment = assess_complete_lifecycle()
    require(isinstance(assessment, dict) and set(assessment) == {'status', 'unsupported_cases'} and
            isinstance(assessment['unsupported_cases'], list) and
            all(isinstance(case, str) and bool(case) for case in assessment['unsupported_cases']),
            'LIFECYCLE_COVERAGE_ASSESSMENT_INVALID')
    require(assessment['status'] == 'PASS' and assessment['unsupported_cases'] == [],
            'INCOMPLETE_SOURCE_LIFECYCLE_CASES')
    return assessment


def configured_path(base, value):
    require(isinstance(value, str) and bool(value), 'INPUT_PATH_REQUIRED')
    p = pathlib.Path(value)
    p = p if p.is_absolute() else base / p
    require(not any(part.is_symlink() for part in (p, *p.parents)), 'INPUT_SYMLINK_FORBIDDEN')
    return p.absolute()


def verified_artifacts(repo, paths, release, sources):
    run(['node', repo / 'scripts/bundle/verify-package-provenance.mjs', '--release', release,
         '--server', paths['server'], '--cms', paths['cms'], '--player', paths['player'], '--platforms', 'windows'])
    run(['node', repo / 'scripts/export/artifact-manifest.mjs', 'verify', '--output', paths['media'],
         '--release', release, '--component', 'media', '--platform', 'linux'])
    manifests, hashes = {}, {}
    for component, directory in paths.items():
        current_files = files(directory)
        found = []
        for name, path in current_files.items():
            if pathlib.PurePosixPath(name).name != 'ARTIFACT_MANIFEST.json':
                continue
            manifest = read_json(path)
            if component == 'player' and manifest.get('platform') != 'windows':
                continue
            require(manifest.get('sourceCommit') == sources[component] and manifest.get('sourceTreeClean') is True,
                    'COMPONENT_SOURCE_MISMATCH')
            require(HASH.fullmatch(manifest.get('lockfileSha256') or '') is not None or component == 'media',
                    'COMPONENT_LOCK_PROVENANCE_REQUIRED')
            found.append(manifest)
        require(len(found) == 1, 'EXACT_COMPONENT_MANIFEST_REQUIRED')
        manifests[component] = found[0]
        hashes[component] = {name: digest(path) for name, path in current_files.items()}
    return manifests, hashes


def canonical_verifier_bytes(repo):
    source = regular(repo / 'scripts/bundle/assemble-runtime-bundle.sh').read_text()
    marker = 'cat > "$BUNDLE_ROOT/verify-bundle.sh" <<\'EOF\'\n'
    require(source.count(marker) == 1, 'CANONICAL_BUNDLE_VERIFIER_NOT_FOUND')
    return source.split(marker, 1)[1].split('\nEOF\n', 1)[0].encode() + b'\n'


def verify_bundle(repo, bundle, key, site, release, manifests):
    checksum_manifest(bundle, 'SHA256SUMS.txt', 'BUNDLE_MANIFEST.sig', key,
                      {'SHA256SUMS.txt', 'BUNDLE_MANIFEST.sig'})
    configuration = read_json(bundle / 'CONFIGURATION_MANIFEST.json')
    require(configuration.get('siteName') == site and configuration.get('releaseId') == release and
            configuration.get('profile') == 'production', 'CANONICAL_BUNDLE_IDENTITY_MISMATCH')
    provenance = configuration.get('componentProvenance', {})
    require(provenance.get('server') == manifests['server'] and provenance.get('cms') == manifests['cms'] and
            provenance.get('media') == manifests['media'] and manifests['player'] in provenance.get('players', []),
            'CANONICAL_COMPONENT_PROVENANCE_MISMATCH')
    require((bundle / 'verify-bundle.sh').read_bytes() == canonical_verifier_bytes(repo),
            'CANONICAL_VERIFIER_BYTES_MISMATCH')
    # Only after independent signature, exact closure and source verifier parity.
    run(['bash', bundle / 'verify-bundle.sh'], cwd=bundle,
        env={'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'DARSHAN_RELEASE_TRUST_KEY': str(key)})
    for role in ROLES:
        directory = bundle / 'production' / role
        checksum_manifest(directory, 'ROLE_MANIFEST.sha256', 'ROLE_MANIFEST.sig', key,
                          {'ROLE_MANIFEST.sha256', 'ROLE_MANIFEST.sig'})
        if role in ROLES:
            require((directory / 'images/IMAGE_MANIFEST.tsv').is_file(), 'RUNNABLE_ROLE_IMAGE_METADATA_REQUIRED')
            rows = (directory / 'images/IMAGE_MANIFEST.tsv').read_text().splitlines()
            require(bool(rows), 'EMPTY_ROLE_IMAGE_METADATA')
            for row in rows:
                fields = row.split('\t')
                require(len(fields) == 6 and fields[4] == 'linux' and
                        fields[3] in ('amd64', 'arm64') and re.fullmatch(r'sha256:[a-f0-9]{64}', fields[2]) and
                        re.fullmatch(r'sha256:[a-f0-9]{64}', fields[5]), 'ROLE_IMAGE_PLATFORM_OR_IDENTITY_MISSING')
                safe_relative(fields[0])
                require((directory / 'images' / fields[0]).is_file(), 'ROLE_OFFLINE_IMAGE_MISSING')
        require((directory / 'verify-role.sh').is_file(), 'ROLE_VERIFICATION_REQUIRED')
    # Transfer files must be a byte-identical representation of the signed roles;
    # neither nested links nor a hidden supplement may escape the outer closure.
    transfer = bundle / 'transfer'
    checksum_manifest(transfer, 'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig', key,
                      {'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig'})
    archives = list(transfer.glob('*.tgz'))
    require(len(archives) == len(ROLES), 'ALL_ROLE_TRANSFER_ARCHIVES_REQUIRED')
    seen = set()
    for archive in archives:
        with tarfile.open(archive, 'r:gz') as stream:
            members = stream.getmembers()
            require(all(m.isdir() or m.isfile() for m in members), 'UNSAFE_TRANSFER_ARCHIVE_MEMBER')
            payload = {}
            roots = set()
            for member in members:
                path = safe_relative(member.name.rstrip('/'))
                roots.add(path.parts[0])
                if member.isfile():
                    require(member.name not in payload, 'DUPLICATE_TRANSFER_MEMBER')
                    payload[member.name] = stream_digest(stream.extractfile(member))
            require(len(roots) == 1 and next(iter(roots)) in ROLES, 'TRANSFER_ROLE_ROOT_MISMATCH')
            role = next(iter(roots))
            require(role not in seen, 'DUPLICATE_TRANSFER_ROLE')
            seen.add(role)
            require(payload == {f'{role}/{name}': value for name, value in inventory(bundle / 'production' / role).items()},
                    'TRANSFER_ROLE_BYTES_MISMATCH')
    return configuration


def canonical_backend_script_bytes(repo, name):
    require(name in ('recovery-preflight.sh', 'upgrade.sh'), 'UNSUPPORTED_BACKEND_TEMPLATE')
    source = regular(pathlib.Path(repo) / 'scripts/bundle/assemble-runtime-bundle.sh').read_text()
    marker = 'cat > "$target_dir/' + name + '" <<EOF\n'
    require(source.count(marker) == 1, 'CANONICAL_BACKEND_TEMPLATE_NOT_FOUND')
    template = source.split(marker, 1)[1].split('\nEOF\n', 1)[0]
    template = template.replace('$env_file', '.env.production')
    require(re.search(r'(?<!\\)[$`]', template) is None, 'UNSUPPORTED_BACKEND_TEMPLATE_EXPANSION')
    # Restricted unquoted-heredoc expansion; never evaluate shell or supplied code.
    return (re.sub(r'\\([$`\\\n])', lambda m: '' if m[1] == '\n' else m[1], template) + '\n').encode()


def require_supported_recovery_mode(configuration, operations, repo=None, bundle=None):
    modes = [entry.get('value') for entry in configuration.get('configuration', [])
             if isinstance(entry, dict) and entry.get('key') == 'BACKUP_MODE']
    require(len(modes) == 1 and modes[0] in ('APPLICATION_OFFHOST', 'EXTERNAL_SIDECAR'),
            'SIGNED_BACKUP_MODE_REQUIRED')
    if modes[0] == 'EXTERNAL_SIDECAR' and set(operations) & {'update', 'reset', 'recover', 'resume'}:
        require(repo is not None and bundle is not None,
                'EXTERNAL_SIDECAR_MODE_AWARE_ROLE_PREFLIGHT_NOT_IMPLEMENTED')
        backend = pathlib.Path(bundle) / 'production/backend'
        names = {line.split('  ', 1)[1].removeprefix('./') for line in
                 regular(backend / 'ROLE_MANIFEST.sha256').read_text().splitlines()}
        require(BACKEND_RECOVERY_FILES | {'recovery-preflight.sh', 'upgrade.sh'} <= names,
                'SIGNED_BACKEND_RECOVERY_RUNTIME_CLOSURE_REQUIRED')
        for name in BACKEND_RECOVERY_FILES:
            require(digest(regular(backend / name)) == digest(regular(pathlib.Path(repo) / name)),
                    'CURRENT_BACKEND_RECOVERY_RUNTIME_CLOSURE_REQUIRED')
        for name in ('recovery-preflight.sh', 'upgrade.sh'):
            require(regular(backend / name).read_bytes() == canonical_backend_script_bytes(repo, name),
                    'CANONICAL_BACKEND_MODE_DISPATCH_REQUIRED')


def absolute_target_path(value):
    require(isinstance(value, str) and value.startswith('/') and '\\' not in value and
            all(ord(c) >= 32 and ord(c) != 127 for c in value) and
            pathlib.PurePosixPath(value).as_posix() == value and
            not {'..', '.'} & set(value.split('/')), 'CANONICAL_ABSOLUTE_TARGET_PATH_REQUIRED')
    return value


def verified_site_inputs(base, config, descriptor, scenario, bundle, repo, release_key, configuration):
    """Authenticate typed static inputs; protected target references are never copied."""
    supplied = config.get('linuxExecution', {})
    require(isinstance(supplied, dict) and set(supplied) == {'path', 'assets'} and supplied['assets'] == {},
            'EXPLICIT_LINUX_EXECUTION_INPUT_REQUIRED')
    path = regular(configured_path(base, supplied['path']))
    signature = regular(pathlib.Path(str(path) + '.sig'))
    verify_signature(path, signature, release_key)
    execution = read_json(path)
    fields = {'schema_version', 'runtime_profile', 'site', 'environment', 'release', 'descriptor_sha256',
              'archives', 'installer', 'manager', 'model', 'admin_password_file', 'acceptance_password_file',
              'backup_mode', 'recovery_requests', 'cache_snapshot_bounds', 'database_compatibility', 'legacy'}
    require(set(execution) == fields and type(execution['schema_version']) is int and execution['schema_version'] == 2 and
            execution['runtime_profile'] == 'STRICT_TLS_SINGLE_VM_PRODUCTION_ROLES' and
            scenario['topology'] == 'single-vm', 'LINUX_EXECUTION_PROFILE_OR_TOPOLOGY_UNSUPPORTED')
    require(all(execution[k] == descriptor[k] for k in ('site', 'environment', 'release')) and
            execution['descriptor_sha256'] == canonical_sha256(descriptor), 'LINUX_EXECUTION_DESCRIPTOR_MISMATCH')
    archives = {}
    for archive in (bundle / 'transfer').glob('*.tgz'):
        with tarfile.open(archive, 'r:gz') as stream:
            role = pathlib.PurePosixPath(next(iter(stream)).name).parts[0]
        if role != 'recovery':
            archives[role] = 'runtime/bundle/transfer/' + archive.name
    require(execution['archives'] == archives and set(archives) == set(ROLES) - {'recovery'} and
            execution['installer'] == 'runtime/bundle/transfer/install-signed-role.sh' and
            execution['manager'] == 'runtime/scripts/single-vm/manage-single-vm.sh',
            'CANONICAL_EXECUTION_PAYLOAD_MAPPING_REQUIRED')
    regular(bundle / 'transfer/install-signed-role.sh')
    model = execution['model']
    require(isinstance(model, dict) and all(model.get(k) == descriptor[k] for k in
            ('site', 'environment', 'release', 'volumes')), 'EXECUTION_MODEL_DESCRIPTOR_MISMATCH')
    modes = [e['value'] for e in configuration['configuration'] if e.get('key') == 'BACKUP_MODE']
    require(modes == [execution['backup_mode']], 'EXECUTION_BACKUP_MODE_MISMATCH')
    for key in ('admin_password_file', 'acceptance_password_file'):
        if execution[key] is not None:
            absolute_target_path(execution[key])
    requests = execution['recovery_requests']
    require(isinstance(requests, dict) and set(requests) <= {'update', 'reset', 'recover'},
            'EXECUTION_RECOVERY_REQUESTS_INVALID')
    for binding in requests.values():
        require(isinstance(binding, dict) and set(binding) == {'path', 'sha256'} and
                HASH.fullmatch(binding.get('sha256') or '') is not None, 'EXECUTION_RECOVERY_BINDING_INVALID')
        absolute_target_path(binding['path'])
    bounds = execution['cache_snapshot_bounds']
    require(bounds is None or isinstance(bounds, dict) and set(bounds) == {'max_keys', 'max_payload_bytes'} and
            all(type(v) is int and v > 0 for v in bounds.values()), 'EXECUTION_CACHE_BOUNDS_INVALID')
    compatibility = execution['database_compatibility']
    require(compatibility is None or isinstance(compatibility, dict) and
            set(compatibility) == {'from_release', 'schema_version', 'schema_sha256', 'ledger_sha256'} and
            re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', compatibility.get('from_release') or '') and
            type(compatibility['schema_version']) is int and compatibility['schema_version'] >= 0 and
            all(HASH.fullmatch(compatibility[k] or '') for k in ('schema_sha256', 'ledger_sha256')),
            'EXECUTION_DATABASE_COMPATIBILITY_INVALID')
    legacy = execution['legacy']
    require(legacy is None or isinstance(legacy, dict) and
            set(legacy) == {'project', 'containers', 'files', 'backend_binding'} and
            legacy['project'] == 'darshan-pxe-drdo-cms' and isinstance(legacy['containers'], list) and
            bool(legacy['containers']) and isinstance(legacy['files'], dict) and bool(legacy['files']),
            'EXECUTION_LEGACY_SCOPE_INVALID')
    result = {'site/execution.json': path, 'site/execution.json.sig': signature}
    forward = config.get('updateForwardRecovery')
    if forward is not None:
        require(isinstance(forward, dict) and set(forward) == {'path'},
                'EXPLICIT_UPDATE_FORWARD_RECOVERY_INPUT_REQUIRED')
        forward_path = regular(configured_path(base, forward['path']))
        forward_signature = regular(pathlib.Path(str(forward_path) + '.sig'))
        verify_signature(forward_path, forward_signature, release_key)
        strategy = read_json(forward_path)
        tx, previous = strategy.get('transaction_id'), strategy.get('from_release')
        require(isinstance(tx, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}', tx) and
                isinstance(previous, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', previous) and
                previous != descriptor['release'], 'FORWARD_RECOVERY_ORIGINAL_TRANSACTION_REQUIRED')
        try:
            validate_forward_strategy(strategy, descriptor=descriptor, transaction_id=tx,
                                      from_release=previous, execution_sha256=digest(path))
        except ContractError as error:
            raise HandoffError(str(error)) from None
        if compatibility is not None:
            require(previous == compatibility['from_release'], 'FORWARD_ORIGINAL_RELEASE_COMPATIBILITY_MISMATCH')
        result.update({'site/update-forward-recovery.json': forward_path,
                       'site/update-forward-recovery.json.sig': forward_signature})
    continuation = config.get('continuation')
    if continuation is not None:
        require(isinstance(continuation, dict) and set(continuation) == {'path', 'assets'},
                'EXPLICIT_CONTINUATION_INPUT_REQUIRED')
        path = regular(configured_path(base, continuation['path']))
        signature = regular(pathlib.Path(str(path) + '.sig'))
        verify_signature(path, signature, release_key)
        value = read_json(path)
        fields = {'schema_version', 'kind', 'site', 'environment', 'release', 'from_release', 'transaction_id',
                  'original_manifest_sha256', 'original_package_key_sha256', 'original_state_path',
                  'original_package_path', 'original_hashes', 'import_policy'}
        require(set(value) == fields and type(value['schema_version']) is int and value['schema_version'] == 1 and
                value['kind'] == 'R2_PRE_FENCE_CONTINUATION' and
                value['site'] == descriptor['site'] == 'pxe-drdo-single' and
                value['environment'] == descriptor['environment'] == 'staging' and
                value['release'] == descriptor['release'] == '2026-12-11-f3ceb27-single-vm-replacement' and
                value['from_release'] == '2026-12-02-3e8604b-single-vm' and
                value['transaction_id'] == 'replacement-20261211-f3ceb27-r2', 'EXACT_R2_CONTINUATION_CONTEXT_REQUIRED')
        original = value['original_manifest_sha256']
        pins = re.findall(r"^PIN = '([a-f0-9]{64})'$", regular(pathlib.Path(repo) /
                          'scripts/single-vm/single_vm_update.py').read_text(), re.M)
        require(HASH.fullmatch(original or '') is not None and
                len(pins) == 1 and value['original_package_key_sha256'] == pins[0],
                'CONTINUATION_ORIGINAL_PACKAGE_PINS_REQUIRED')
        state = '/var/lib/darshan/single-vm/pxe-drdo-single/replacement-transactions/' + value['transaction_id']
        require(value['original_state_path'] == state and value['original_package_path'] == state + '/package-' + original,
                'CANONICAL_ORIGINAL_R2_PATHS_REQUIRED')
        hashes = value['original_hashes']
        require(isinstance(hashes, dict) and set(hashes) == {'journal', 'preservation', 'metadata', 'site_model',
                'replacement_contract', 'package_manifest'} and hashes['package_manifest'] == original and
                all(HASH.fullmatch(h or '') for h in hashes.values()), 'EXACT_ORIGINAL_R2_HASHES_REQUIRED')
        policy = value['import_policy']
        require(isinstance(policy, dict) and set(policy) == {'path', 'signature_path', 'public_key_path', 'sha256',
                'authority_sha256'} and all(HASH.fullmatch(policy[k] or '') for k in ('sha256', 'authority_sha256')),
                'SIGNED_IMPORT_POLICY_PINS_REQUIRED')
        require(isinstance(continuation['assets'], dict) and set(continuation['assets']) ==
                {policy[k] for k in ('path', 'signature_path', 'public_key_path')}, 'EXACT_CONTINUATION_ASSETS_REQUIRED')
        for name, source in continuation['assets'].items():
            safe_relative(name)
            require(name.startswith('site/') and name not in result and name not in
                    ('site/descriptor.json', 'site/policy.json', 'site/continuation.json', 'site/continuation.json.sig') and
                    name.casefold() not in {n.casefold() for n in result}, 'CONTINUATION_ASSET_PATH_RESERVED')
            result[name] = regular(configured_path(base, source))
        authority = result[policy['public_key_path']]
        require(public_fingerprint(authority) == policy['authority_sha256'] and
                digest(result[policy['path']]) == policy['sha256'], 'CONTINUATION_IMPORT_POLICY_PIN_MISMATCH')
        verify_signature(result[policy['path']], result[policy['signature_path']], authority)
        signed = read_json(result[policy['path']])
        require(set(signed) == {'schema_version', 'kind', 'site', 'environment', 'transaction_id', 'from_release',
                'to_release', 'original_hashes', 'allowed_added_fields', 'authorization_ref', 'valid_until'} and
                signed.get('kind') == 'LEGACY_PRE_FENCE_IMPORT' and type(signed.get('schema_version')) is int and
                signed['schema_version'] == 1 and
                signed.get('original_hashes') == hashes and all(signed.get(k) == value[k] for k in
                ('site', 'environment', 'from_release', 'transaction_id')) and signed.get('to_release') == value['release'],
                'CONTINUATION_IMPORT_POLICY_CONTEXT_MISMATCH')
        require(isinstance(signed['authorization_ref'], str) and bool(signed['authorization_ref']) and
                isinstance(signed['allowed_added_fields'], list) and len(signed['allowed_added_fields']) == 3 and
                set(signed['allowed_added_fields']) == {'preservation_schema_version', 'volume_objects', 'database_fingerprint'},
                'CONTINUATION_IMPORT_SCOPE_INVALID')
        end = datetime.datetime.fromisoformat(signed['valid_until'].replace('Z', '+00:00'))
        require(end.tzinfo is not None and datetime.datetime.now(datetime.timezone.utc) <= end,
                'CONTINUATION_IMPORT_APPROVAL_EXPIRED')
        result.update({'site/continuation.json': path, 'site/continuation.json.sig': signature})
    for source in result.values():
        scan_public_evidence(source)
    return result


def private_public_fingerprint(path):
    output = run(['openssl', 'pkey', '-in', path, '-pubout', '-outform', 'DER'])
    return hashlib.sha256(output).hexdigest()


def certificate_public_fingerprint(path):
    pem = run(['openssl', 'x509', '-in', path, '-pubkey', '-noout'])
    output = subprocess.run(['openssl', 'pkey', '-pubin', '-outform', 'DER'], input=pem, capture_output=True)
    require(output.returncode == 0, 'CERTIFICATE_PUBLIC_KEY_INVALID')
    return hashlib.sha256(output.stdout).hexdigest()


def sensitive_policy(bundle, policy, environment, key_pin):
    require(policy.get('environment') == environment and policy.get('defaultSensitiveDistribution') == 'deny',
            'SITE_SENSITIVE_POLICY_REQUIRED')
    permitted = {}
    for item in policy.get('sensitiveInputs', []):
        relative = str(safe_relative(item.get('path')))
        require(relative not in permitted and item.get('role') in (*ROLES, 'player'), 'INVALID_SENSITIVE_POLICY_SCOPE')
        require(relative.startswith(f"production/{item['role'] if item['role'] != 'player' else 'electron'}/"),
                'SENSITIVE_ROLE_PATH_MISMATCH')
        require(HASH.fullmatch(item.get('sha256', '')) is not None and
                item.get('classification') in ('leaf-key', 'runtime-secret', 'site-configuration', 'device-issuer-key'),
                'SENSITIVE_POLICY_HASH_AND_CLASS_REQUIRED')
        permitted[relative] = item
    transport_certs = [p for name, p in files(bundle).items() if pathlib.PurePosixPath(name).name == 'transport-ca.crt']
    transport_pins = {certificate_public_fingerprint(p) for p in transport_certs}
    actual_sensitive = set()
    for name, path in files(bundle).items():
        # Transfer archives are checked byte for byte against these role trees.
        is_sensitive = name.endswith('.key') or '/secrets/' in name or '/worker-secrets/' in name or name.endswith('/.env.production')
        private_marker = False
        if not name.startswith('transfer/') and path.suffix.lower() not in ('.tar', '.tgz', '.gz', '.exe', '.msi', '.deb'):
            with path.open('rb') as stream:
                tail = b''
                for block in iter(lambda: stream.read(65536), b''):
                    data = tail + block
                    if re.search(rb'-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----', data):
                        private_marker = True
                        break
                    tail = data[-80:]
        require(not name.lower().endswith(('transport-ca.key', '.pfx', '.p12')) and
                'release-signing.key' not in name.lower(), 'TRANSPORT_CA_OR_RELEASE_PRIVATE_KEY_FORBIDDEN')
        if name.endswith('.key'):
            private_marker = True
        if private_marker:
            is_sensitive = True
            pin = private_public_fingerprint(path)
            require(pin != key_pin and pin not in transport_pins and 'transport-ca.key' not in name and
                    'release-signing' not in name, 'TRANSPORT_CA_OR_RELEASE_PRIVATE_KEY_FORBIDDEN')
        if not is_sensitive:
            continue
        require(name in permitted and digest(path) == permitted[name]['sha256'], 'UNAPPROVED_SENSITIVE_INPUT')
        actual_sensitive.add(name)
        item = permitted[name]
        require(path.stat().st_mode & 0o007 == 0 and path.stat().st_mode & 0o020 == 0,
                'SENSITIVE_INPUT_PERMISSIONS_UNSAFE')
        if name.endswith('/device-ca.key') or item['classification'] == 'device-issuer-key':
            exception = policy.get('deviceIssuerException', {})
            require(environment == 'staging' and name == 'production/backend/certs/device-ca.key' and
                    item['classification'] == 'device-issuer-key' and exception == {
                        'environment': 'staging', 'role': 'backend', 'path': name, 'sha256': digest(path),
                        'publicKeySha256': private_public_fingerprint(path), 'siteName': policy['siteName'],
                        'releaseId': policy['releaseId']}, 'DEVICE_ISSUER_DISTRIBUTION_FORBIDDEN')
        elif private_marker:
            require(item['classification'] == 'leaf-key', 'PRIVATE_KEY_CLASSIFICATION_REQUIRED')
            # A renamed CA key cannot use the leaf-key exception.
            certs = [p for n, p in files(bundle).items() if n.endswith(('.crt', '.pem'))]
            matches = [p for p in certs if certificate_public_fingerprint(p) == pin]
            require(bool(matches), 'LEAF_KEY_CERTIFICATE_REQUIRED')
            for certificate in matches:
                require(b'CA:TRUE' not in run(['openssl', 'x509', '-in', certificate, '-noout', '-text']),
                        'CA_PRIVATE_KEY_REQUIRES_DEVICE_EXCEPTION')
    require(actual_sensitive == set(permitted), 'SITE_POLICY_STALE_SENSITIVE_INPUTS')


def verified_windows_adapter(repo, base, config, descriptor, installer, installer_hash):
    supplied = config.get('windowsDeployment', {})
    path = regular(configured_path(base, supplied.get('path')))
    adapter = read_json(path)
    require(adapter.get('schema_version') == 1 and adapter.get('site_descriptor') == 'site/descriptor.json' and
            all(adapter.get(key) == descriptor[key] for key in ('site', 'environment', 'release')),
            'WINDOWS_DESCRIPTOR_IDENTITY_MISMATCH')
    required_adapter = {'schema_version', 'site_descriptor', 'site', 'environment', 'release',
                        'profile', 'runtime', 'recovery_report'}
    require(required_adapter <= set(adapter) <= required_adapter | {'inspection_plan'},
            'COMPLETE_WINDOWS_DESCRIPTOR_REQUIRED')
    profile = adapter['profile']
    require(isinstance(profile, dict) and {'schema', 'compatible_from_schemas', 'config_template'} <= set(profile) and
            set(profile) <= {'schema', 'compatible_from_schemas', 'config_template', 'transport_ca_asset'} and
            isinstance(profile.get('schema'), str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', profile['schema']) and
            isinstance(profile.get('compatible_from_schemas'), list) and
            bool(profile['compatible_from_schemas']) and
            len(set(profile['compatible_from_schemas'])) == len(profile['compatible_from_schemas']) and
            all(isinstance(s, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', s)
                for s in profile['compatible_from_schemas']), 'WINDOWS_PROFILE_COMPATIBILITY_REQUIRED')
    runtime = adapter['runtime']
    require(isinstance(runtime, dict) and set(runtime) == {'installer', 'files', 'uninstaller_sha256'} and
            runtime.get('installer') == 'windows/' + installer.name, 'WINDOWS_INSTALLER_PATH_MISMATCH')
    expected = runtime.get('files', {})
    require(isinstance(expected, dict) and {'DARSHAN-Player.exe', 'resources/app.asar',
            'resources/native/windows-cache-read-guard.exe'} <= set(expected), 'WINDOWS_RUNTIME_FILE_CLOSURE_REQUIRED')
    seen = set()
    for name, value in expected.items():
        safe_relative(name)
        require(name.casefold() not in seen and HASH.fullmatch(value) is not None, 'WINDOWS_RUNTIME_PATH_OR_HASH_INVALID')
        seen.add(name.casefold())
    assets = supplied.get('assets', {})
    require(isinstance(assets, dict) and profile.get('config_template') in assets and
            adapter['recovery_report'] in assets and
            ('transport_ca_asset' not in profile or profile['transport_ca_asset'] in assets),
            'WINDOWS_CONFIG_AND_RECOVERY_ASSETS_REQUIRED')
    result = {'windows/deployment.json': path}
    for name, source in assets.items():
        safe_relative(name)
        require(name.startswith('windows/') and name not in ('windows/deployment.json', 'windows/helper-manifest.json', 'windows/retained-artifact-manifest.json',
                runtime['installer']), 'WINDOWS_ASSET_PATH_RESERVED')
        require(name.casefold() not in {key.casefold() for key in result}, 'WINDOWS_ASSET_CASE_COLLISION')
        result[name] = regular(configured_path(base, source))
    template = read_json(result[profile['config_template']])
    require(isinstance(template.get('player'), dict) and
            {'runtime', 'backend', 'transportTls'} <= set(template['player']), 'WINDOWS_PLAYER_TEMPLATE_REQUIRED')
    if 'transport_ca_asset' in profile:
        require(digest(result[profile['transport_ca_asset']]) == descriptor['tls']['ca_sha256'],
                'WINDOWS_TRANSPORT_CA_ASSET_MISMATCH')
    recovery = read_json(result[adapter['recovery_report']])
    fields = {'schema_version', 'driver', 'operation', 'sid', 'site', 'environment', 'target_machine', 'os_version',
              'to_release', 'profile_schema', 'profile_compatibility', 'program_root', 'profile_root',
              'candidate_installer_sha256', 'candidate_uninstaller', 'original_cached_installer_sha256', 'preserved_tasks', 'managed_tasks'}
    paired = {'from_release', 'retained_installer', 'runtime_files', 'original_uninstaller_sha256',
              'profile_preservation', 'transport_expectations'}
    adoption = {'installed_record_sha256', 'adoption_report'}
    launch = {'managed_launch'}
    require(fields <= set(recovery) and set(recovery) <= fields | paired | adoption | launch and
            type(recovery.get('schema_version')) is int and recovery['schema_version'] == 3 and
            recovery.get('driver') == 'owned-user-nsis-v2' and recovery.get('operation') in ('fresh', 'update'),
            'WINDOWS_NATIVE_EFFECT_PLAN_REQUIRED')
    require(recovery.get('site') == descriptor['site'] and
            recovery.get('environment') == descriptor['environment'] and recovery.get('to_release') == descriptor['release'] and
            recovery.get('profile_schema') == profile['schema'] and
            recovery.get('profile_compatibility') == 'PRESERVE_WITHOUT_MIGRATION' and
            re.fullmatch(r'S-1-5-21-(?:[0-9]+-){3}[0-9]+', recovery.get('sid') or '') and
            all(isinstance(recovery[k], str) and bool(recovery[k]) for k in ('target_machine', 'os_version')),
            'WINDOWS_EFFECT_PLAN_CONTEXT_MISMATCH')
    program = recovery['program_root']
    profile_root = recovery['profile_root']
    suffix = '\\Programs\\darshan-player'
    require(isinstance(program, str) and pathlib.PureWindowsPath(program).is_absolute() and
            not program.startswith('\\') and program.endswith(suffix) and
            str(pathlib.PureWindowsPath(program)) == program and
            pathlib.PureWindowsPath(program).as_posix().find('/../') == -1 and
            profile_root == program[:-len(suffix)] + '\\DARSHAN\\Sites\\' + descriptor['site'],
            'WINDOWS_EFFECT_PLAN_USER_ROOTS_REQUIRED')
    require(recovery['candidate_installer_sha256'] == installer_hash and
            recovery['candidate_uninstaller'] in result and
            file_prefix(result[recovery['candidate_uninstaller']]) == b'MZ' and
            runtime['uninstaller_sha256'] == digest(result[recovery['candidate_uninstaller']]),
            'WINDOWS_MATCHING_CANDIDATE_UNINSTALLER_REQUIRED')
    cached = recovery['original_cached_installer_sha256']
    require(cached == 'ABSENT' or isinstance(cached, str) and HASH.fullmatch(cached),
            'WINDOWS_ORIGINAL_CACHED_INSTALLER_PIN_REQUIRED')
    tasks = recovery['preserved_tasks']
    require(isinstance(tasks, list) and all(isinstance(t, str) and t.startswith('\\') and
            not any(ord(c) < 32 for c in t) for t in tasks) and
            len({t.casefold() for t in tasks}) == len(tasks), 'WINDOWS_PRESERVED_TASK_SCOPE_INVALID')
    referenced = {profile['config_template'], adapter['recovery_report'], recovery['candidate_uninstaller']}
    managed = recovery['managed_tasks']
    require(isinstance(managed, list), 'WINDOWS_EXPLICIT_MANAGED_TASK_SCOPE_REQUIRED')
    names=set()
    for task in managed:
        require(isinstance(task,dict) and set(task)=={'name','xml_sha256','security_sha256','action_asset','arguments_sha256'} and
                task['name'] in tasks and task['name'].casefold() not in names and
                all(isinstance(task[k],str) and HASH.fullmatch(task[k]) for k in ('xml_sha256','security_sha256','arguments_sha256')),
                'WINDOWS_MANAGED_TASK_BINDINGS_INVALID')
        names.add(task['name'].casefold());asset=task['action_asset']
        if asset=='Deploy-Player.exe':
            require(file_prefix(regular(configured_path(base,config['nativeHelper']['path'])))==b'MZ',
                    'WINDOWS_MANAGED_BOOTSTRAP_IMAGE_REQUIRED')
        else:
            require(asset in result and asset.lower().endswith('.exe') and file_prefix(result[asset])==b'MZ',
                    'WINDOWS_MANAGED_NATIVE_ACTION_ASSET_REQUIRED')
            referenced.add(asset)
    if 'transport_ca_asset' in profile:
        referenced.add(profile['transport_ca_asset'])
    if recovery['operation'] == 'update':
        referenced.add(recovery.get('retained_installer'))
        if 'adoption_report' in recovery:referenced.add(recovery['adoption_report'])
    if 'managed_launch' in recovery:referenced.add(recovery['managed_launch'])
    if 'inspection_plan' in adapter:
        require(isinstance(adapter['inspection_plan'], str) and adapter['inspection_plan'] in result and
                recovery['operation'] == 'update',
                'WINDOWS_PAIRED_INSPECTION_ASSET_REQUIRED')
        inspection = read_json(result[adapter['inspection_plan']])
        inspection_fields = {'sid', 'site', 'environment', 'target_machine', 'os_version',
            'from_release', 'profile_schema', 'program_root', 'profile_root', 'retained_installer',
            'runtime_files', 'original_uninstaller_sha256', 'preserved_tasks'}
        require(isinstance(inspection, dict) and set(inspection) == inspection_fields | {'schema_version'} and
                type(inspection['schema_version']) is int and inspection['schema_version'] == 1 and
                inspection_fields <= set(recovery) and
                all(inspection[k] == recovery[k] for k in inspection_fields),
                'WINDOWS_INSPECTION_PREDECESSOR_SCOPE_MISMATCH')
        referenced.add(adapter['inspection_plan'])
        scan_public_evidence(result[adapter['inspection_plan']])
    require(set(assets) == referenced, 'WINDOWS_UNREFERENCED_ASSET')
    for name in (profile['config_template'], adapter['recovery_report']):
        scan_public_evidence(result[name])
    if recovery['operation'] == 'fresh':
        require(set(recovery) == fields | (launch & set(recovery)) and not supplied.get('retainedArtifact'), 'FRESH_PLAN_HAS_PAIRED_STATE')
        if 'managed_launch' in recovery:
            verified_managed_launch(result[recovery['managed_launch']], recovery, runtime, installer_hash,
                                    descriptor, None)
        return result
    require(fields | paired <= set(recovery) and len(set(recovery)&adoption)==1 and cached != 'ABSENT' and
            recovery['from_release'] != descriptor['release'] and
            isinstance(recovery['from_release'], str) and
            re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', recovery['from_release']) and
            all(isinstance(recovery[k], str) and HASH.fullmatch(recovery[k])
                for k in ('original_uninstaller_sha256',)) and
            recovery['profile_preservation']=='RETAIN_ORIGINAL_NATIVE_PROFILE',
            'WINDOWS_PAIRED_EFFECT_PLAN_BINDINGS_REQUIRED')
    expectation=recovery['transport_expectations']
    require(isinstance(expectation,dict) and set(expectation)=={'server_release_id','compatibility_generation','maximum_age_seconds'} and
            isinstance(expectation['server_release_id'],str) and 0<len(expectation['server_release_id'])<=128 and
            type(expectation['compatibility_generation']) is int and expectation['compatibility_generation']>=1 and
            type(expectation['maximum_age_seconds']) is int and 1<=expectation['maximum_age_seconds']<=120,
            'WINDOWS_SIGNED_PAIRED_TRANSPORT_EXPECTATIONS_REQUIRED')
    realtime=template['player'].get('realtime')
    require(isinstance(realtime,dict) and realtime.get('enabled') is True and realtime.get('signedAuthEnabled') is True and
            realtime.get('deviceNamespace')=='/device','WINDOWS_SIGNED_DEVICE_PROTOCOL_REQUIRED')
    if 'installed_record_sha256' in recovery:
        require(isinstance(recovery['installed_record_sha256'],str) and HASH.fullmatch(recovery['installed_record_sha256']),
                'WINDOWS_INSTALLED_RECORD_PIN_REQUIRED')
    else:
        report=read_json(result[recovery['adoption_report']])
        require(set(report)=={'schema_version','mode','binding','full_installer_sha256','native_discovery_sha256','launch_security_sha256','identity'} and
                type(report['schema_version']) is int and report['schema_version']==1 and report['mode']=='EXPLICIT_NATIVE_DISCOVERY' and
                isinstance(report['native_discovery_sha256'],str) and HASH.fullmatch(report['native_discovery_sha256']) and
                isinstance(report['launch_security_sha256'],str) and HASH.fullmatch(report['launch_security_sha256']),
                'WINDOWS_SIGNED_NATIVE_ADOPTION_REPORT_REQUIRED')
        binding=report['binding']
        require(isinstance(binding,dict) and set(binding)=={'sid','site','environment','release','program_root','profile_root','profile_schema'} and
                all(binding[k]==recovery[k] for k in ('sid','site','environment','program_root','profile_root','profile_schema')) and
                binding['release']==recovery['from_release'],'WINDOWS_ADOPTION_CONTEXT_MISMATCH')
        identity=report['identity']
        require(isinstance(identity,dict) and set(identity)=={'auth_serial_sha256','device_id_sha256','certificate_der_sha256','private_key_sha256',
                'identity_ca_sha256','credential_sha256','device_state_sha256','cert_meta_sha256'} and
                all(isinstance(v,str) and (HASH.fullmatch(v) or (k in ('credential_sha256','cert_meta_sha256') and v=='ABSENT')) for k,v in identity.items()),
                'WINDOWS_NATIVE_IDENTITY_BINDINGS_REQUIRED')
        scan_public_evidence(result[recovery['adoption_report']])
    retained = recovery.get('retained_installer')
    require(retained in result and retained.lower().endswith('.exe') and file_prefix(result[retained]) == b'MZ' and
            digest(result[retained]) != installer_hash, 'WINDOWS_MATCHING_RETAINED_INSTALLER_REQUIRED')
    if 'adoption_report' in recovery:
        require(report['full_installer_sha256']==digest(result[retained]),'WINDOWS_ADOPTION_INSTALLER_PIN_MISMATCH')
    if 'managed_launch' in recovery:
        verified_managed_launch(result[recovery['managed_launch']], recovery, runtime, installer_hash,
                                descriptor, digest(result[retained]))
    retained_artifact = supplied.get('retainedArtifact', {})
    retained_root = configured_path(base, retained_artifact.get('path'))
    retained_manifest = read_json(retained_root / 'ARTIFACT_MANIFEST.json')
    require(retained_manifest.get('sourceCommit') == retained_artifact.get('sourceCommit') and
            retained_manifest.get('releaseId') == retained_artifact.get('releaseId') == recovery['from_release'],
            'RETAINED_INSTALLER_PROVENANCE_MISMATCH')
    run(['node', repo / 'scripts/export/artifact-manifest.mjs', 'verify', '--output', retained_root,
         '--release', retained_artifact.get('releaseId'), '--component', 'electron', '--platform', 'windows'])
    require(any(digest(path) == digest(result[retained]) for name, path in files(retained_root).items()
                if name.lower().endswith('.exe')), 'RETAINED_INSTALLER_NOT_IN_VERIFIED_ARTIFACT')
    result['windows/retained-artifact-manifest.json'] = retained_root / 'ARTIFACT_MANIFEST.json'
    require(isinstance(recovery.get('runtime_files'), dict) and {'DARSHAN-Player.exe', 'resources/app.asar',
            'resources/native/windows-cache-read-guard.exe'} <= set(recovery['runtime_files']) and
            all(HASH.fullmatch(value) is not None for value in recovery['runtime_files'].values()),
            'WINDOWS_RETAINED_RUNTIME_CLOSURE_REQUIRED')
    for name in recovery['runtime_files']:
        safe_relative(name)
    require(len({n.casefold() for n in recovery['runtime_files']}) == len(recovery['runtime_files']),
            'WINDOWS_RETAINED_RUNTIME_PATH_COLLISION')
    return result


def verified_managed_launch(path, recovery, runtime, installer_hash, descriptor, retained_hash):
    """Validate signed native launch scope; no task or process is operated here."""
    value=read_json(path)
    required={'schema_version','sid','site','environment','program_root','profile_root','managed_task',
              'runtime_sets','transactions'}
    require(required<=set(value)<=required|{'package_resolution','retained_installed_record_sha256'} and
            type(value['schema_version']) is int and value['schema_version']==1,
            'WINDOWS_MANAGED_LAUNCH_POLICY_REQUIRED')
    if 'package_resolution' in value:
        resolution=value['package_resolution']
        require(isinstance(resolution,dict) and set(resolution)=={'schema_version','strategy'} and
                type(resolution['schema_version']) is int and resolution['schema_version']==1 and
                resolution['strategy']=='JOURNAL_BOUND_SAME_SCOPE_V1',
                'WINDOWS_MANAGED_PACKAGE_RESOLUTION_INVALID')
    if 'retained_installed_record_sha256' in value:
        require('package_resolution' in value and isinstance(value['retained_installed_record_sha256'],str) and
                HASH.fullmatch(value['retained_installed_record_sha256']),
                'WINDOWS_MANAGED_RETAINED_RECORD_PIN_INVALID')
        require('installed_record_sha256' not in recovery or
                recovery['installed_record_sha256']==value['retained_installed_record_sha256'],
                'WINDOWS_MANAGED_RETAINED_RECORD_PIN_CONTRADICTS_RECOVERY')
    require(all(value[k]==recovery[k] for k in ('sid','site','environment','program_root','profile_root')) and
            value['managed_task'] in [task['name'] for task in recovery['managed_tasks']],
            'WINDOWS_MANAGED_LAUNCH_CONTEXT_MISMATCH')
    expected={descriptor['release']:{'release':descriptor['release'],'full_installer_sha256':installer_hash,
              'uninstaller_sha256':runtime['uninstaller_sha256'],'files':runtime['files']}}
    if retained_hash is not None:
        previous=recovery['from_release'];expected[previous]={'release':previous,'full_installer_sha256':retained_hash,
            'uninstaller_sha256':recovery['original_uninstaller_sha256'],'files':recovery['runtime_files']}
    sets=value['runtime_sets']
    require(isinstance(sets,list) and len(sets)==len(expected) and all(isinstance(item,dict) and
            set(item)=={'release','full_installer_sha256','uninstaller_sha256','files'} for item in sets) and
            len({item['release'] for item in sets})==len(sets) and
            {item['release']:item for item in sets}==expected,'WINDOWS_MANAGED_LAUNCH_RUNTIME_MISMATCH')
    transactions=value['transactions'];seen=set()
    require(isinstance(transactions,list) and bool(transactions),'WINDOWS_MANAGED_LAUNCH_TRANSACTIONS_REQUIRED')
    for binding in transactions:
        require(isinstance(binding,dict) and {'schema_version','transaction_id','site','environment','release','manifest_sha256','sid'}<=set(binding) and
                set(binding)<={'schema_version','transaction_id','site','environment','release','manifest_sha256','sid','adopt_profile'} and
                type(binding['schema_version']) is int and binding['schema_version']==1 and
                all(binding[k]==value[k] for k in ('site','environment','sid')) and binding['release'] in expected and
                isinstance(binding['transaction_id'],str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}',binding['transaction_id']) and
                binding['transaction_id'] not in seen and ('adopt_profile' not in binding or binding['adopt_profile'] is True) and
                isinstance(binding['manifest_sha256'],str) and
                (HASH.fullmatch(binding['manifest_sha256']) or
                 (binding['manifest_sha256']=='@CURRENT_MANIFEST@' and binding['release']==descriptor['release'])),
                'WINDOWS_MANAGED_LAUNCH_TRANSACTION_BINDING_INVALID')
        seen.add(binding['transaction_id'])
    scan_public_evidence(path)


def scan_public_evidence(path):
    require(path.stat().st_size <= 16 * 1024 * 1024, 'SCOPED_EVIDENCE_SIZE_LIMIT')
    data = path.read_bytes()
    require(re.search(rb'-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----', data) is None,
            'PRIVATE_KEY_IN_PUBLIC_EVIDENCE')
    if path.suffix.lower() == '.json':
        value = read_json(path)
        def visit(node):
            if isinstance(node, dict):
                for key, entry in node.items():
                    if re.search(r'(?i)(?:^|_)(?:password|secret|access_token|refresh_token|private_key)$', key):
                        require(entry in (None, '', '[redacted]', '[REDACTED]'), 'SECRET_IN_PUBLIC_EVIDENCE')
                    visit(entry)
            elif isinstance(node, list):
                for entry in node:
                    visit(entry)
        visit(value)


def validate(config_path, release_key, release_pin, gate_key, gate_pin, repo=ROOT):
    repo = pathlib.Path(repo).absolute()
    config_path = regular(config_path).absolute()
    base = config_path.parent
    config = read_json(config_path)
    require(config.get('schemaVersion') == 1 and config.get('contractVersion') == 1 and
            config.get('branch') == 'release-01', 'HANDOFF_CONTRACT_UNSUPPORTED')
    require(public_fingerprint(release_key) == release_pin and public_fingerprint(gate_key) == gate_pin,
            'INDEPENDENT_TRUST_PIN_MISMATCH')
    require(release_pin != gate_pin, 'INDEPENDENT_GATE_AUTHORITY_REQUIRED')
    source = config.get('sourceCommit', '')
    require(re.fullmatch(r'[a-f0-9]{40}', source) is not None and
            run(['git', '-C', repo, 'rev-parse', 'HEAD']).decode().strip() == source, 'SOURCE_COMMIT_MISMATCH')
    site, release = config.get('siteName', ''), config.get('releaseId', '')
    require(all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', value) for value in (site, release)),
            'SITE_OR_RELEASE_INVALID')
    scenario = config.get('scenario', {})
    require(set(scenario) == {'topology', 'environment', 'operations'} and scenario['topology'] in ('single-vm', 'split-vm') and
            scenario['environment'] in ('staging', 'production') and isinstance(scenario['operations'], list) and
            set(scenario['operations']) == OPERATIONS and len(scenario['operations']) == len(OPERATIONS),
            'COMPLETE_EXPLICIT_SCENARIO_REQUIRED')
    implementation = implementation_inventory(repo)
    runtime_capabilities = verified_runtime_capabilities(repo, implementation, scenario['operations'])
    lifecycle_coverage = verified_complete_lifecycle(repo, implementation)
    bundle = configured_path(base, config.get('bundleRoot'))
    component_paths = config.get('components', {})
    require(set(component_paths) == {'server', 'cms', 'media', 'player'}, 'ALL_COMPONENT_INPUTS_REQUIRED')
    paths = {name: configured_path(base, value) for name, value in component_paths.items()}
    component_sources = config.get('componentSourceCommits', {})
    require(set(component_sources) == set(paths) and all(isinstance(value, str) and
            re.fullmatch(r'[a-f0-9]{40}', value) for value in component_sources.values()),
            'EXPLICIT_COMPONENT_SOURCE_COMMITS_REQUIRED')
    manifests, hashes = verified_artifacts(repo, paths, release, component_sources)
    configuration = verify_bundle(repo, bundle, release_key, site, release, manifests)
    require_supported_recovery_mode(configuration, scenario['operations'], repo, bundle)
    policy_path = configured_path(base, config.get('sitePolicy'))
    verify_signature(policy_path, pathlib.Path(str(policy_path) + '.sig'), release_key)
    policy = read_json(policy_path)
    require(policy.get('schemaVersion') == 1 and policy.get('siteName') == site and policy.get('releaseId') == release,
            'SITE_POLICY_IDENTITY_MISMATCH')
    sensitive_policy(bundle, policy, scenario['environment'], release_pin)
    require(policy.get('descriptor', {}).get('path') == 'descriptor.json' and
            policy.get('descriptor', {}).get('signaturePath') == 'descriptor.json.sig',
            'DELIVERABLE_DESCRIPTOR_PATHS_REQUIRED')
    descriptor_path = configured_path(policy_path.parent, policy.get('descriptor', {}).get('path'))
    descriptor_signature = configured_path(policy_path.parent, policy.get('descriptor', {}).get('signaturePath'))
    require(digest(regular(descriptor_path)) == policy['descriptor'].get('sha256'), 'DESCRIPTOR_HASH_MISMATCH')
    verify_signature(descriptor_path, descriptor_signature, release_key)
    descriptor = validate_site_descriptor(read_json(descriptor_path))
    require(descriptor['site'] == site and descriptor['release'] == release and
            descriptor['environment'] == scenario['environment'] and
            set(descriptor['policy']['allowed_actions']) == set(scenario['operations']),
            'DESCRIPTOR_IDENTITY_OR_OPERATION_MISMATCH')
    site_inputs = verified_site_inputs(base, config, descriptor, scenario, bundle, repo, release_key, configuration)
    require('update' not in scenario['operations'] or 'site/update-forward-recovery.json' in site_inputs,
            'COMPLETE_HANDOFF_UPDATE_RECOVERY_STRATEGY_REQUIRED')
    helper_config = config.get('nativeHelper', {})
    helper = regular(configured_path(base, helper_config.get('path')))
    helper_manifest_path = regular(configured_path(base, helper_config.get('manifestPath')))
    helper_manifest = read_json(helper_manifest_path)
    installer_config = config.get('windowsInstaller', {})
    installer = regular(configured_path(base, installer_config.get('path')))
    require(helper.name == 'Deploy-Player.exe' and file_prefix(helper) == b'MZ' and
            file_prefix(installer) == b'MZ', 'NATIVE_WINDOWS_EXECUTABLE_REQUIRED')
    helper_hash, installer_hash = digest(helper), digest(installer)
    require(helper_manifest.get('contractSchemaVersion') == 1 and helper_manifest.get('sourceCommit') == source and
            helper_manifest.get('releaseId') == release and helper_manifest.get('architecture') == 'x64' and
            helper_manifest.get('targetFramework') == '.NETFramework,Version=v4.6.2' and
            helper_manifest.get('executableSha256') == helper_hash and
            helper_manifest.get('installerSha256') == installer_hash and
            helper_manifest.get('embeddedReleasePublicKeySha256') == release_pin, 'NATIVE_HELPER_PROVENANCE_MISMATCH')
    require(installer_config.get('kind') == 'full-nsis' and installer_config.get('sha256') == installer_hash,
            'MATCHING_FULL_WINDOWS_INSTALLER_REQUIRED')
    require(any(value == installer_hash and name.lower().endswith('.exe') for name, value in hashes['player'].items()),
            'INSTALLER_NOT_IN_VERIFIED_PLAYER_ARTIFACT')
    require(any(digest(path) == installer_hash for name, path in files(bundle / 'production/electron').items()
                if name.lower().endswith('.exe')), 'CANONICAL_BUNDLE_WINDOWS_INSTALLER_MISMATCH')
    windows_assets = verified_windows_adapter(repo, base, config, descriptor, installer, installer_hash)
    adapter = read_json(windows_assets['windows/deployment.json'])
    semantic_mapping = verify_mapping(bundle, configuration, descriptor, read_json, digest,
        read_json(windows_assets[adapter['profile']['config_template']]))
    entrypoint = regular(repo / 'deployment/deploy.sh')
    prerequisite_path = regular(configured_path(base, config.get('prerequisites')))
    prerequisite_manifest = read_json(prerequisite_path)
    required_sources = ('deployment/contract/__init__.py', 'deployment/discovery/__init__.py',
        CAPABILITY_SOURCE,
        'deployment/package/handoff.py', 'deployment/package/semantic_mapping.py',
        'deployment/offline/prerequisites.py', 'deployment/windows/src/DeployPlayer.cs',
        'deployment/windows/src/DeploymentCore.cs', 'deployment/windows/src/OwnedFreshNsis.cs', 'deployment/main.py', 'deployment/contract/site.py', 'deployment/contract/trust.py',
        'deployment/discovery/inventory.py', 'deployment/discovery/admission.py',
        'scripts/single-vm/replacement_transaction.py', 'scripts/single-vm/replacement_host.py',
        'scripts/single-vm/replacement_actuation.py', 'scripts/single-vm/update_metadata.py',
        'scripts/single-vm/preservation.py', 'scripts/single-vm/legacy_import.py')
    require(all(name in implementation for name in required_sources), 'CANONICAL_CONTROLLER_ENGINE_CLOSURE_REQUIRED')
    require(WINDOWS_BUILD_FILES <= set(implementation), 'NATIVE_HELPER_BUILD_SOURCE_CLOSURE_REQUIRED')
    runtime_files = runtime_inventory(implementation)
    require(RUNTIME_LINUX_FILES <= set(runtime_files), 'LINUX_MODULE_DEPENDENCY_CLOSURE_REQUIRED')
    require(all('scripts/single-vm/' + name in runtime_files for name in RUNTIME_ENGINE_FILES),
            'CANONICAL_ENGINE_DEPENDENCY_CLOSURE_REQUIRED')
    require(all(name in runtime_files for name in required_sources if not name.startswith(('deployment/package/', 'deployment/windows/'))),
            'DELIVERABLE_LINUX_RUNTIME_CLOSURE_REQUIRED')
    bindings = {'sourceCommit': source, 'implementationFiles': implementation, 'runtimeFiles': runtime_files,
                'runtimeCapabilities': runtime_capabilities, 'lifecycleCoverage': lifecycle_coverage, 'componentFiles': hashes,
                'bundleManifestSha256': digest(bundle / 'SHA256SUMS.txt'), 'sitePolicySha256': digest(policy_path),
                'prerequisitesSha256': digest(prerequisite_path), 'nativeHelperSha256': helper_hash,
                'nativeHelperManifestSha256': digest(helper_manifest_path), 'windowsInstallerSha256': installer_hash,
                'linuxEntrypointSha256': digest(entrypoint), 'semanticMapping': semantic_mapping,
                'siteInputs': {name: digest(path) for name, path in site_inputs.items()},
                'windowsAssets': {name: digest(path) for name, path in windows_assets.items()}}
    receipt_path = regular(configured_path(base, config.get('gateReceipt')))
    verify_signature(receipt_path, pathlib.Path(str(receipt_path) + '.sig'), gate_key)
    receipt = read_json(receipt_path)
    require(receipt.get('schemaVersion') == 1 and receipt.get('kind') == 'darshan.handoff-gates.v1' and
            receipt.get('siteName') == site and receipt.get('releaseId') == release and
            receipt.get('scenario') == scenario and receipt.get('bindings') == bindings,
            'GATE_RECEIPT_BINDINGS_MISMATCH')
    require(receipt.get('syntheticOnly') is False, 'SYNTHETIC_EVIDENCE_CANNOT_AUTHORIZE_HANDOFF')
    qualified = receipt.get('qualifiedTargets', {})
    require(isinstance(qualified, dict) and bool(qualified), 'QUALIFIED_TARGETS_REQUIRED')
    windows_targets = {tid for tid, target in qualified.items() if target.get('platform', {}).get('os') == 'windows'}
    linux_targets = set(qualified) - windows_targets
    require(bool(windows_targets) and bool(linux_targets), 'LINUX_AND_WINDOWS_TARGETS_REQUIRED')
    runtime_gates = {'transaction-crash-v1', 'recovery-modes-v1', 'windows-helper-native-v1',
                     'windows-paired-update-v1', 'windows-playback-v1', 'offline-closure-v1',
                     'lifecycle-final-commands-v1'}
    gate_map, evidence = {}, {}
    for gate in receipt.get('gates', []):
        gid = gate.get('id')
        require(gid in GATES and gid not in gate_map, 'UNKNOWN_OR_DUPLICATE_GATE')
        require(gate.get('status') == 'PASS' and gate.get('evidenceClass') == 'actual' and
                gate.get('scenario') == scenario, 'REQUIRED_GATE_NOT_ACTUALLY_PASSED:' + gid)
        if gid in runtime_gates:
            expected_targets = windows_targets if gid.startswith('windows-') else (set(qualified) if gid == 'offline-closure-v1' else linux_targets)
            require(gate.get('executionScope') == 'qualified-target' and
                    isinstance(gate.get('targetIds'), list) and set(gate['targetIds']) == expected_targets and
                    len(gate['targetIds']) == len(expected_targets), 'ACTUAL_TARGET_GATE_REQUIRED:' + gid)
        inputs = gate.get('inputs')
        require(isinstance(inputs, list) and bool(inputs), 'GATE_INPUT_EVIDENCE_REQUIRED:' + gid)
        for item in inputs:
            relative = str(safe_relative(item.get('path')))
            path = regular(receipt_path.parent / relative)
            require(digest(path) == item.get('sha256'), 'GATE_EVIDENCE_CHECKSUM_MISMATCH')
            require(item.get('classification') == 'public-scoped-evidence', 'PRIVATE_GATE_EVIDENCE_REFUSED')
            scan_public_evidence(path)
            evidence[relative] = path
        gate_map[gid] = gate
    require(set(gate_map) == set(GATES), 'REQUIRED_IMPLEMENTATION_OR_TEST_GATE_MISSING')
    payloads = validate_closure(prerequisite_manifest, prerequisite_path.parent, qualified)
    descriptor_hosts = {host['id']: host for host in descriptor['hosts']}
    require(set(descriptor_hosts) == set(qualified), 'DESCRIPTOR_TARGET_SET_MISMATCH')
    linux_assignment = {}
    for target in prerequisite_manifest['targets']:
        host = descriptor_hosts[target['id']]
        expected_platform = 'windows' if target['platform']['os'] == 'windows' else 'linux'
        require(host['platform'] == expected_platform, 'DESCRIPTOR_TARGET_PLATFORM_MISMATCH')
        observed = read_json(prerequisite_path.parent / safe_relative(target['inventoryPath']))
        require(observed.get('targetId') == target['id'] and observed.get('addresses') == host['addresses'],
                'TARGET_INVENTORY_HOST_IDENTITY_MISMATCH')
        if expected_platform == 'linux':
            for role in target['roles']:
                require(role not in linux_assignment, 'AMBIGUOUS_LINUX_ROLE_TARGET')
                linux_assignment[role] = target['platform']['architecture']
                metadata = (bundle / 'production' / role / 'images/IMAGE_MANIFEST.tsv').read_text()
                require(all(row.split('\t')[3] == target['platform']['architecture'] for row in metadata.splitlines()),
                        'ROLE_IMAGE_TARGET_ARCHITECTURE_MISMATCH')
        else:
            adapter = read_json(windows_assets['windows/deployment.json'])
            recovery = read_json(windows_assets[adapter['recovery_report']])
            require(recovery.get('target_machine') == observed.get('machine') and bool(observed.get('machine')) and
                    recovery.get('sid') == observed.get('sid') and bool(observed.get('sid')) and
                    recovery.get('os_version') == target['platform']['version'],
                    'WINDOWS_RECOVERY_TARGET_IDENTITY_MISMATCH')
    require((len(linux_targets) == 1 if scenario['topology'] == 'single-vm' else len(linux_targets) >= 6),
            'QUALIFIED_TARGET_TOPOLOGY_MISMATCH')
    # Immutable source provenance cannot be claimed for modified implementation bytes.
    dirty = run(['git', '-C', repo, 'status', '--porcelain', '--untracked-files=all', '--',
                 'deployment', 'scripts/bundle', 'scripts/export', 'scripts/bootstrap', 'scripts/single-vm', 'scripts/site-time'])
    require(not dirty.strip(), 'IMPLEMENTATION_MUST_BE_COMMITTED_AND_CLEAN')
    return {'config': config, 'bindings': bindings, 'bundle': bundle, 'paths': paths, 'manifests': manifests,
            'policy': policy_path, 'descriptor': descriptor_path, 'descriptorSignature': descriptor_signature,
            'helper': helper, 'helperManifest': helper_manifest_path, 'installer': installer,
            'entrypoint': entrypoint, 'prerequisites': prerequisite_path, 'payloads': payloads,
            'receipt': receipt_path, 'evidence': evidence, 'repo': repo, 'releaseKey': pathlib.Path(release_key),
            'gateKey': pathlib.Path(gate_key), 'releasePin': release_pin, 'gatePin': gate_pin,
            'configuration': configuration, 'windowsAssets': windows_assets, 'bundleFiles': inventory(bundle),
            'siteInputs': site_inputs,
            'copyInputHashes': {str(path): digest(path) for path in
                (policy_path, pathlib.Path(str(policy_path) + '.sig'), descriptor_path, descriptor_signature,
                 helper, helper_manifest_path, installer, prerequisite_path, receipt_path,
                 pathlib.Path(str(receipt_path) + '.sig'), pathlib.Path(release_key), pathlib.Path(gate_key),
                 *evidence.values(), *windows_assets.values(), *site_inputs.values(), *(item['path'] for item in payloads))}}


def stream_digest(stream):
    result = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b''):
        result.update(block)
    return result.hexdigest()


def file_prefix(path):
    with regular(path).open('rb') as stream:
        return stream.read(2)


def publish_noreplace(source, destination):
    # POSIX rename may replace an existing empty directory. A handoff must never
    # overwrite even one created after the initial existence check.
    if sys.platform == 'linux':
        libc = ctypes.CDLL(None, use_errno=True)
        rename = getattr(libc, 'renameat2', None)
        require(rename is not None, 'ATOMIC_NO_REPLACE_PUBLISH_UNAVAILABLE')
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        result = rename(-100, os.fsencode(source), -100, os.fsencode(destination), 1)
        if result != 0:
            code = ctypes.get_errno()
            require(code != errno.EEXIST, 'OUTPUT_ALREADY_EXISTS')
            raise OSError(code, 'Atomic publication failed')
    elif sys.platform == 'win32':
        os.rename(source, destination)  # Windows rename refuses an existing destination.
    else:
        raise HandoffError('ATOMIC_NO_REPLACE_PUBLISH_UNAVAILABLE')


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + '\n')
    path.chmod(0o600)


def copy_file(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    shutil.copy2(regular(source), destination)
    require(digest(source) == digest(destination), 'COPY_CHECKSUM_MISMATCH')


def generate(validated, destination, signing_key):
    """Assemble only; no application build, installer execution, target action or network."""
    destination = pathlib.Path(destination).absolute()
    require(not destination.exists() and not destination.is_symlink(), 'OUTPUT_ALREADY_EXISTS')
    require(not any(p.is_symlink() for p in destination.parents), 'OUTPUT_SYMLINK_FORBIDDEN')
    repo = validated['repo']
    require(destination != repo and repo not in destination.parents, 'HANDOFF_OUTPUT_MUST_BE_OUTSIDE_SOURCE')
    require(private_public_fingerprint(regular(signing_key)) == validated['releasePin'], 'HANDOFF_SIGNER_PIN_MISMATCH')
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = pathlib.Path(tempfile.mkdtemp(prefix='.darshan-handoff-', dir=destination.parent))
    try:
        for name, path in files(validated['bundle']).items():
            copy_file(path, temporary / 'runtime/bundle' / name)
        require(inventory(temporary / 'runtime/bundle') == validated['bundleFiles'], 'BUNDLE_CHANGED_DURING_ASSEMBLY')
        # Preserve the canonical layout required by existing adapters; no second engine.
        for name in validated['bindings']['runtimeFiles']:
            copy_file(repo / name, temporary / 'runtime' / name)
        copy_file(validated['entrypoint'], temporary / 'deploy.sh')
        copy_file(validated['helper'], temporary / 'Deploy-Player.exe')
        copy_file(validated['helperManifest'], temporary / 'windows/helper-manifest.json')
        copy_file(validated['installer'], temporary / 'windows' / validated['installer'].name)
        for name, path in validated['windowsAssets'].items():
            copy_file(path, temporary / name)
        for name, path in validated['siteInputs'].items():
            copy_file(path, temporary / name)
        for source, name in ((validated['policy'], 'site/policy.json'),
                             (pathlib.Path(str(validated['policy']) + '.sig'), 'site/policy.json.sig'),
                             (validated['descriptor'], 'site/descriptor.json'),
                             (validated['descriptorSignature'], 'site/descriptor.json.sig'),
                             (validated['prerequisites'], 'offline/prerequisites.json'),
                             (validated['receipt'], 'evidence/gates.json'),
                             (pathlib.Path(str(validated['receipt']) + '.sig'), 'evidence/gates.json.sig'),
                             (validated['releaseKey'], 'trust/release-signing.pem'),
                             (validated['gateKey'], 'trust/qualification-public.pem')):
            copy_file(source, temporary / name)
        for relative, source in validated['evidence'].items():
            require(relative not in ('gates.json', 'gates.json.sig'), 'EVIDENCE_RESERVED_PATH')
            copy_file(source, temporary / 'evidence' / relative)
        for item in validated['payloads']:
            require(item['relative'] != 'prerequisites.json', 'OFFLINE_RESERVED_PATH')
            # Preserve signed relative closure paths; reject reserved-name collisions.
            copy_file(item['path'], temporary / 'offline' / safe_relative(item['relative']))
        write_json(temporary / 'IMPLEMENTATION_PROVENANCE.json', validated['bindings'])
        write_json(temporary / 'HANDOFF.json', {
            'schemaVersion': 1, 'contractVersion': 1, 'branch': 'release-01',
            'siteName': validated['config']['siteName'], 'releaseId': validated['config']['releaseId'],
            'scenario': validated['config']['scenario'], 'sourceCommit': validated['config']['sourceCommit'],
            'state': 'ASSEMBLED_REQUIRES_INDEPENDENT_BOOTSTRAP_VERIFICATION',
            'releasePublicKeySha256': validated['releasePin'], 'qualificationPublicKeySha256': validated['gatePin'],
            'bootstrapFiles': {'deploy.sh': digest(temporary / 'deploy.sh'),
                               'Deploy-Player.exe': digest(temporary / 'Deploy-Player.exe')},
            'runtimeBundlePath': 'runtime/bundle',
            'runtimeFiles': {'runtime/' + name: value for name, value in validated['bindings']['runtimeFiles'].items()},
            'runtimeCapabilities': validated['bindings']['runtimeCapabilities'],
            'lifecycleCoverage': validated['bindings']['lifecycleCoverage'],
            'siteInputs': validated['bindings']['siteInputs'],
            'semanticMapping': validated['bindings']['semanticMapping'],
            'artifactMapping': {'canonicalBundle': 'runtime/bundle', 'controller': 'runtime/deployment/main.py',
                                'engine': 'runtime/scripts/single-vm', 'siteDescriptor': 'site/descriptor.json',
                                'windowsDescriptor': 'windows/deployment.json'},
            'runtimeBundleManifestSha256': validated['bindings']['bundleManifestSha256'],
            'requiredGates': list(GATES), 'targetNetworkPolicy': 'deny', 'automaticDowngrade': False,
            'offlinePayloads': [{'target': p['target'], 'requirement': p['requirement'], 'sha256': p['sha256'],
                                 'path': 'offline/' + p['relative']}
                                for p in validated['payloads']],
        })
        copy_file(repo / 'deployment/package/RECOVERY.md', temporary / 'RECOVERY.md')
        (temporary / 'checksums').mkdir(mode=0o700)
        sums = temporary / 'checksums/PACKAGE_SHA256SUMS.txt'
        sums.write_text(''.join(value + '  ' + name + '\n' for name, value in inventory(temporary).items()))
        signature = temporary / 'checksums/PACKAGE_SHA256SUMS.sig'
        run(['openssl', 'dgst', '-sha256', '-sign', signing_key, '-out', signature, sums])
        checksum_manifest(temporary, 'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig',
                          validated['releaseKey'], {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'})
        # This receipt is deliberately OUTSIDE the payload and must be delivered through
        # the already approved independent channel; its contents do not approve themselves.
        bootstrap = {'schemaVersion': 1, 'kind': 'darshan.independent-bootstrap-receipt.v1',
                     'siteName': validated['config']['siteName'], 'releaseId': validated['config']['releaseId'],
                     'packageManifestSha256': digest(sums),
                     'bootstrapFiles': {'deploy.sh': digest(temporary / 'deploy.sh'),
                                        'Deploy-Player.exe': digest(temporary / 'Deploy-Player.exe')},
                     'releasePublicKeySha256': validated['releasePin'],
                     'qualificationPublicKeySha256': validated['gatePin'],
                     'deliveryRequirement': 'Verify via independent approved channel BEFORE executing any delivered byte.'}
        for source, value in validated['copyInputHashes'].items():
            require(digest(regular(source)) == value, 'INPUT_CHANGED_DURING_ASSEMBLY')
        for name in validated['bindings']['implementationFiles']:
            if name in validated['bindings']['runtimeFiles']:
                require(digest(temporary / 'runtime' / name) == validated['bindings']['runtimeFiles'][name], 'COPIED_SOURCE_PROVENANCE_MISMATCH')
            require(digest(repo / name) == validated['bindings']['implementationFiles'][name], 'SOURCE_CHANGED_DURING_ASSEMBLY')
        require(digest(validated['bundle'] / 'SHA256SUMS.txt') == validated['bindings']['bundleManifestSha256'],
                'BUNDLE_CHANGED_DURING_ASSEMBLY')
        publish_noreplace(temporary, destination)
        return {'status': 'ASSEMBLED', 'output': str(destination), 'independentBootstrapReceipt': bootstrap}
    except BaseException:
        shutil.rmtree(temporary)
        raise


def main():
    if len(sys.argv) > 1 and sys.argv[1] in ('candidate-plan', 'candidate-validate', 'candidate-generate'):
        from deployment.package.staging_candidate import main as candidate_main
        return candidate_main(sys.argv[1:])
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('plan', 'validate', 'generate'))
    parser.add_argument('--config', required=True, type=pathlib.Path)
    parser.add_argument('--release-trust-key', required=True, type=pathlib.Path)
    parser.add_argument('--release-trust-sha256', required=True)
    parser.add_argument('--gate-trust-key', required=True, type=pathlib.Path)
    parser.add_argument('--gate-trust-sha256', required=True)
    parser.add_argument('--output', type=pathlib.Path)
    parser.add_argument('--signing-key', type=pathlib.Path)
    args = parser.parse_args()
    try:
        v = validate(args.config, args.release_trust_key, args.release_trust_sha256,
                     args.gate_trust_key, args.gate_trust_sha256)
        if args.command == 'generate':
            require(args.output is not None and args.signing_key is not None, 'OUTPUT_AND_EXTERNAL_SIGNER_REQUIRED')
            result = generate(v, args.output, args.signing_key)
        else:
            result = {'status': 'READY', 'command': args.command, 'siteName': v['config']['siteName'],
                      'releaseId': v['config']['releaseId'], 'requiredGates': list(GATES),
                      'operations': sorted(OPERATIONS), 'targetActions': False, 'downloads': False,
                      'offlinePayloadCount': len(v['payloads'])}
        print(json.dumps(result, indent=2))
        return 0
    except (HandoffError, ClosureError, SemanticError, ContractError, OSError, ValueError, KeyError, TypeError, AttributeError, IndexError, subprocess.SubprocessError, tarfile.TarError) as error:
        # Do not echo private paths, subprocess outputs, argv, source content or credentials.
        reason = str(error) if isinstance(error, (HandoffError, ClosureError, SemanticError, ContractError)) else type(error).__name__
        print(json.dumps({'status': 'BLOCKED', 'command': args.command, 'reason': reason,
                          'handoffWritten': False, 'targetActions': False, 'downloads': False}))
        return 2


if __name__ == '__main__':
    sys.exit(main())

"""Offline R2 successor input construction; never target admission or execution.

Preparation reads only data from the independently pinned historical package.
The normal canonical bundle builder consumes the emitted contract through
BACKEND_SECURITY_PRESERVATION_CONTRACT. Nested assembly then copies the verified
six role archives unchanged. Neither phase builds applications or contacts hosts.
"""
from __future__ import annotations
import argparse
import copy
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from . import handoff as h
from . import staging_candidate as candidate
from deployment.contract.site import canonical_sha256

SITE = 'pxe-drdo-single'
OLD = '2026-12-02-3e8604b-single-vm'
RELEASE = '2026-12-11-f3ceb27-single-vm-replacement'
TRANSACTION = 'replacement-20261211-f3ceb27-r2'
ORIGINAL_MANIFEST = '9900ff1c94b6cb80be6e0bb48fb982e92895cc5cadaa24d087f5f044e0eec8f8'
RELEASE_PIN = '7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c'
COMMIT = re.compile(r'[a-f0-9]{40}')
NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}')
DATABASE = re.compile(r'[a-z_][a-z0-9_]{0,62}')
PREPARATION = 'R2_INPUT_PREPARATION.json'
MODEL_KEYS = frozenset(('schema_version', 'site', 'release', 'address', 'environment', 'source_commit',
    'compiled_source_commit', 'packager_commit', 'host_requirements', 'installation_scope',
    'volume_provisioning_mode', 'from_release', 'old_cms_project', 'volumes', 'players',
    'approved_staging_players', 'planned_fleet_players', 'simultaneous_live_streams',
    'capacity', 'resource_waiver', 'handoff_revision'))


def source_binding(repo):
    repo = Path(repo).absolute()
    commit = h.run(['git', '-C', repo, 'rev-parse', 'HEAD']).decode().strip()
    h.require(COMMIT.fullmatch(commit) and not h.run(['git', '-C', repo, 'status', '--porcelain',
        '--untracked-files=all', '--', 'deployment', 'scripts/bundle', 'scripts/export',
        'scripts/bootstrap', 'scripts/single-vm', 'scripts/site-time']).strip(), 'R2_CLEAN_COMMITTED_SOURCE_REQUIRED')
    return commit, h.implementation_inventory(repo)


def original_inputs(root, key):
    root = Path(root).absolute()
    h.require(h.public_fingerprint(key) == RELEASE_PIN and
        h.public_fingerprint(root / 'trust/release-signing.pem') == RELEASE_PIN,
        'R2_INDEPENDENT_ORIGINAL_SIGNER_REQUIRED')
    h.require(h.digest(h.regular(root / 'checksums/PACKAGE_SHA256SUMS.txt')) == ORIGINAL_MANIFEST,
              'R2_EXACT_9900_ORIGINAL_REQUIRED')
    h.checksum_manifest(root, 'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig', key,
                       {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'})
    model, contract = (h.read_json(root / name) for name in ('SINGLE_VM.json', 'REPLACEMENT.json'))
    h.require(set(model) == MODEL_KEYS and type(model['schema_version']) is int and model['schema_version'] == 1 and
        model['site'] == contract.get('site') == SITE and model['environment'] == contract.get('environment') == 'staging' and
        model['address'] == contract.get('address') == '192.168.128.74' and
        model['release'] == RELEASE and model['from_release'] == contract.get('from_release') == OLD and
        contract.get('transaction_id') == TRANSACTION and contract.get('candidate_model_sha256') == canonical_sha256(model) and
        model['installation_scope'] == 'fresh-replacement' and model['volume_provisioning_mode'] == 'require-existing',
        'R2_ORIGINAL_DATA_SCOPE_CHANGED')
    h.require(model['approved_staging_players'] == 1 and type(model['approved_staging_players']) is int and
        model['players'] == '1' and model['capacity'] == 'NOT RUN' and
        model['simultaneous_live_streams'] == 'NOT RUN' and isinstance(model['resource_waiver'], dict) and
        model['resource_waiver'].get('qualification') == 'NOT RUN', 'R2_EXISTING_ONE_PLAYER_POLICY_REQUIRED')
    h.require(model['volumes'] == contract.get('expected_volumes') and len(model['volumes']) == 6 and
        len(set(model['volumes'])) == 6 and len(contract.get('expected_containers', [])) == 24 and
        isinstance(contract.get('expected_pki_checks'), dict) and len(contract['expected_pki_checks']) == 24 and
        contract.get('expected_ended_media', {}).get('restart_allowed') is False,
        'R2_COMPLETE_ORIGINAL_REFERENCE_SET_REQUIRED')
    auth = contract.get('authorization', {})
    h.require(all(auth.get(name) is True for name in ('application_database_reinitialization',
        'application_media_reset', 'dedicated_valkey_application_cache_reset')) and
        all(auth.get(name) is False for name in ('delete_volume_objects', 'reset_pki_trust_or_windows_profiles',
        'production_activation', 'rotate_authority')), 'R2_ORIGINAL_RESET_PRESERVATION_POLICY_REQUIRED')
    return model, contract


def _temporary(destination):
    destination = Path(destination).absolute()
    h.require(not destination.exists() and not destination.is_symlink() and
              not any(p.is_symlink() for p in destination.parents), 'R2_NEW_OUTPUT_REQUIRED')
    destination.parent.mkdir(parents=True, exist_ok=True)
    return destination, Path(tempfile.mkdtemp(prefix='.r2-inputs-', dir=destination.parent))


def output_disjoint(destination, *sources):
    destination = Path(destination).absolute()
    h.require(all(destination != Path(source).absolute() and
        not destination.is_relative_to(Path(source).absolute()) and
        not Path(source).absolute().is_relative_to(destination) for source in sources),
        'R2_OUTPUT_MUST_NOT_MODIFY_OR_ENCLOSE_INPUTS')


def component_provenance(repo, components, release, assembly_source_commit):
    manifests, files = h.verified_artifacts(repo, components, release,
        {name: assembly_source_commit for name in components})
    provenance = {}
    for name, directory in components.items():
        path = h.regular(directory / 'BUILD_PROVENANCE.json')
        proof = h.read_json(path)
        h.require(proof.get('schema_version') == 1 and proof.get('release') == release and
            proof.get('assembly_source_commit') == assembly_source_commit and
            isinstance(proof.get('compiled_source_commit'), str) and COMMIT.fullmatch(proof['compiled_source_commit']) and
            isinstance(proof.get('component_tree'), str) and COMMIT.fullmatch(proof['component_tree']) and
            files[name].get('BUILD_PROVENANCE.json') == h.digest(path), 'R2_ACTUAL_COMPONENT_BUILD_PROVENANCE_REQUIRED')
        trees = [h.run(['git', '-C', repo, 'rev-parse', commit + ':darshan-' + name]).decode().strip()
                 for commit in (assembly_source_commit, proof['compiled_source_commit'])]
        h.require(trees == [proof['component_tree'], proof['component_tree']],
                  'R2_COMPILED_AND_ASSEMBLY_COMPONENT_TREE_MISMATCH')
        provenance[name] = {key: proof[key] for key in ('compiled_source_commit', 'component_tree', 'assembly_source_commit')}
        provenance[name]['build_provenance_sha256'] = h.digest(path)
        provenance[name]['artifact_manifest_sha256'] = h.digest(directory / 'ARTIFACT_MANIFEST.json')
    return manifests, files, provenance


def database_names(original, retired, failed):
    h.require(all(isinstance(name, str) and DATABASE.fullmatch(name) for name in (retired, failed)) and
        len({retired, failed, original.get('application_database'), original.get('retired_database'),
             original.get('failed_database')}) == 5, 'R2_DISTINCT_NEW_DATABASE_NAMES_REQUIRED')


def original_socket_namespace(root):
    path = Path(root) / 'transfer' / f'{SITE}-{RELEASE}-backend.tgz'
    values = []
    with h.tarfile.open(h.regular(path), 'r:gz') as archive:
        for member in archive:
            if member.name == 'backend/.env.production':
                h.require(member.isfile() and member.size <= 65536, 'R2_ORIGINAL_NAMESPACE_ENVIRONMENT_UNSAFE')
                values.append(candidate.socket_auth_namespace(archive.extractfile(member).read(65537)))
    h.require(len(values) == 1, 'R2_EXACT_ORIGINAL_NAMESPACE_REQUIRED')
    return values[0]


def prepare_models(*, original_root, release_key, release, transaction_id, assembly_source_commit,
                   components, security_bounds, retired_database, failed_database, authorization_ref,
                   preserve_socket_auth_namespace, security_cache_max_keys, destination, repo=h.ROOT):
    """Emit new data inputs. Existing resource/capacity approval is copied exact."""
    repo = Path(repo).absolute()
    controller_commit, implementation = source_binding(repo)
    h.require(isinstance(release, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', release) and
        release not in (OLD, RELEASE) and isinstance(transaction_id, str) and NAME.fullmatch(transaction_id) and
        transaction_id != TRANSACTION and isinstance(assembly_source_commit, str) and COMMIT.fullmatch(assembly_source_commit) and
        isinstance(authorization_ref, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9:._/-]{0,255}', authorization_ref),
        'R2_DISTINCT_RELEASE_TRANSACTION_AND_SOURCE_REQUIRED')
    original_model, original_contract = original_inputs(original_root, release_key)
    h.require(preserve_socket_auth_namespace == original_socket_namespace(original_root) and
        type(security_cache_max_keys) is int and 1 <= security_cache_max_keys <= 2147483647,
        'R2_EXPLICIT_ORIGINAL_SOCKET_AUTH_PRESERVATION_REQUIRED')
    database_names(original_contract, retired_database, failed_database)
    candidate.fields(components, ('server', 'cms', 'media', 'player'))
    components = {name: Path(path).absolute() for name, path in components.items()}
    output_disjoint(destination, original_root, *components.values(), repo / 'deployment', repo / 'scripts')
    manifests, component_files, provenance = component_provenance(repo, components, release, assembly_source_commit)
    candidate.replacement_module(repo, 'security_identity_transfer.py').validate_bounds(security_bounds)
    model = copy.deepcopy(original_model)
    historical = {name: model.pop(name) for name in ('source_commit', 'compiled_source_commit', 'packager_commit', 'handoff_revision')}
    model.update(release=release, source_commit=controller_commit, packager_commit=controller_commit,
        assembly_source_commit=assembly_source_commit, component_provenance=provenance,
        historical_original_provenance=historical)
    contract = copy.deepcopy(original_contract)
    contract.update(transaction_id=transaction_id, candidate_model_sha256=canonical_sha256(model),
        supersedes_transaction_id=TRANSACTION, security_preservation='retain-existing-security-v1',
        security_transfer_bounds=copy.deepcopy(security_bounds), retired_database=retired_database,
        failed_database=failed_database, security_preservation_authorization_ref=authorization_ref,
        preserve_socket_auth_namespace=preserve_socket_auth_namespace, security_cache_max_keys=security_cache_max_keys)
    contract['authorization']['preserve_pairing_security_records'] = True
    raw_contract = (json.dumps(contract, indent=2, sort_keys=True) + '\n').encode()
    marker = candidate.replacement_module(repo, 'render-security-identity-marker.py').render(
        raw_contract, site=SITE, release=release)
    destination, temporary = _temporary(destination)
    try:
        h.write_json(temporary / 'SINGLE_VM.json', model)
        (temporary / 'REPLACEMENT.json').write_bytes(raw_contract)
        (temporary / 'REPLACEMENT.json').chmod(0o600)
        h.write_json(temporary / 'BACKEND_SECURITY_IDENTITY_REQUIRED.json', marker)
        record = {'schema_version': 1, 'kind': 'R2_NEW_RELEASE_INPUT_PREPARATION',
            'status': 'PREPARED_INPUTS_NOT_TARGET_ADMISSION', 'site': SITE, 'environment': 'staging',
            'release': release, 'transaction_id': transaction_id, 'assembly_source_commit': assembly_source_commit,
            'controller_source_commit': controller_commit, 'original_manifest_sha256': ORIGINAL_MANIFEST,
            'original_root': str(Path(original_root).absolute()),
            'implementation_files': implementation, 'component_manifests': manifests,
            'component_files': component_files, 'component_paths': {name: str(path) for name, path in components.items()},
            'prepared_files': h.inventory(temporary), 'target_acceptance': 'NOT RUN',
            'capacity_qualification': 'NOT RUN', 'original_resource_policy_copied_exactly': True,
            'canonical_builder_input': {'BACKEND_SECURITY_PRESERVATION_CONTRACT': str(destination / 'REPLACEMENT.json')}}
        h.write_json(temporary / PREPARATION, record)
        original_inputs(original_root, release_key)
        h.require(source_binding(repo) == (controller_commit, implementation), 'R2_SOURCE_CHANGED_DURING_PREPARATION')
        for name, path in components.items():
            h.require(h.inventory(path) == component_files[name], 'R2_COMPONENT_CHANGED_DURING_PREPARATION')
        h.publish_noreplace(temporary, destination)
        return record
    except BaseException:
        shutil.rmtree(temporary)
        raise


def build_nested(*, prepared_root, bundle_root, site_policy, release_key, signing_key,
                 destination, repo=h.ROOT):
    """Copy and sign one nested packet after the normal canonical bundle exists."""
    repo, prepared, bundle = map(lambda p: Path(p).absolute(), (repo, prepared_root, bundle_root))
    record = h.read_json(prepared / PREPARATION)
    h.require(record.get('kind') == 'R2_NEW_RELEASE_INPUT_PREPARATION' and
        record.get('original_manifest_sha256') == ORIGINAL_MANIFEST and record.get('site') == SITE and
        record.get('environment') == 'staging' and
        source_binding(repo) == (record.get('controller_source_commit'), record.get('implementation_files')),
        'R2_PREPARED_SOURCE_BINDING_REQUIRED')
    h.require(h.inventory(prepared) == {**record['prepared_files'], PREPARATION: h.digest(prepared / PREPARATION)},
              'R2_PREPARED_INPUT_CHANGED')
    for name, pin in record['prepared_files'].items():
        h.require(h.digest(h.regular(prepared / h.safe_relative(name))) == pin, 'R2_PREPARED_INPUT_CHANGED')
    h.require(set(record['prepared_files']) == {'SINGLE_VM.json', 'REPLACEMENT.json', 'BACKEND_SECURITY_IDENTITY_REQUIRED.json'},
              'R2_EXACT_PREPARED_DATA_FILES_REQUIRED')
    original_model, original_contract = original_inputs(record['original_root'], release_key)
    components = {name: Path(path) for name, path in record['component_paths'].items()}
    candidate.fields(components, ('server', 'cms', 'media', 'player'))
    output_disjoint(destination, prepared, bundle, record['original_root'], *components.values(),
                    repo / 'deployment', repo / 'scripts')
    manifests, component_files, provenance = component_provenance(repo, components, record['release'], record['assembly_source_commit'])
    h.require(manifests == record['component_manifests'] and component_files == record['component_files'],
              'R2_PREPARED_COMPONENT_PROVENANCE_CHANGED')
    model, contract = (h.read_json(prepared / name) for name in ('SINGLE_VM.json', 'REPLACEMENT.json'))
    database_names(original_contract, contract.get('retired_database'), contract.get('failed_database'))
    expected_model = copy.deepcopy(original_model)
    historical = {name: expected_model.pop(name) for name in ('source_commit', 'compiled_source_commit', 'packager_commit', 'handoff_revision')}
    expected_model.update(release=record['release'], source_commit=record['controller_source_commit'],
        packager_commit=record['controller_source_commit'], assembly_source_commit=record['assembly_source_commit'],
        component_provenance=provenance, historical_original_provenance=historical)
    expected_contract = copy.deepcopy(original_contract)
    expected_contract.update(transaction_id=record['transaction_id'], candidate_model_sha256=canonical_sha256(expected_model),
        supersedes_transaction_id=TRANSACTION, security_preservation='retain-existing-security-v1',
        security_transfer_bounds=contract.get('security_transfer_bounds'), retired_database=contract.get('retired_database'),
        failed_database=contract.get('failed_database'),
        security_preservation_authorization_ref=contract.get('security_preservation_authorization_ref'),
        preserve_socket_auth_namespace=original_socket_namespace(record['original_root']),
        security_cache_max_keys=contract.get('security_cache_max_keys'))
    expected_contract['authorization']['preserve_pairing_security_records'] = True
    h.require(model == expected_model and contract == expected_contract, 'R2_PREPARED_ORIGINAL_REFERENCES_CHANGED')
    h.require(h.public_fingerprint(release_key) == h.private_public_fingerprint(h.regular(signing_key)) == RELEASE_PIN,
              'R2_NESTED_SIGNER_PIN_REQUIRED')
    configuration = h.verify_bundle(repo, bundle, release_key, SITE, record['release'], record['component_manifests'])
    h.require_supported_recovery_mode(configuration, {'resume', 'recover'}, repo, bundle)
    h.verify_signature(site_policy, Path(str(site_policy) + '.sig'), release_key)
    policy = h.read_json(site_policy)
    h.require(policy.get('siteName') == SITE and policy.get('releaseId') == record['release'], 'R2_SITE_POLICY_CONTEXT_REQUIRED')
    h.sensitive_policy(bundle, policy, 'staging', RELEASE_PIN)
    marker = candidate.replacement_module(repo, 'render-security-identity-marker.py').render(
        (prepared / 'REPLACEMENT.json').read_bytes(), site=SITE, release=record['release'])
    candidate.replacement_module(repo, 'security_identity_transfer.py').validate_bounds(contract.get('security_transfer_bounds'))
    backend = bundle / 'production/backend'
    h.require(contract['preserve_socket_auth_namespace'] == candidate.socket_auth_namespace(
        h.regular(backend / '.env.production').read_bytes()) and type(contract.get('security_cache_max_keys')) is int and
        1 <= contract['security_cache_max_keys'] <= 2147483647, 'R2_NEW_SOCKET_AUTH_NAMESPACE_OR_BOUND_CHANGED')
    h.require(h.regular(backend / 'SECURITY_IDENTITY_REQUIRED.json').read_bytes() ==
              (json.dumps(marker, sort_keys=True, indent=2) + '\n').encode(), 'R2_BUNDLE_SECURITY_CONTRACT_CHANGED')
    for name in ('security_identity_transfer.py', 'security_identity_transfer.sql', 'security-identity-guard.py'):
        h.require(h.digest(h.regular(backend / name)) == h.digest(h.regular(repo / 'scripts/single-vm' / name)),
                  'R2_BUNDLE_SECURITY_SOURCE_CHANGED')
    h.require(h.digest(h.regular(bundle / 'transfer/install-signed-role.sh')) ==
              h.digest(h.regular(repo / 'scripts/bundle/install-signed-role.sh')), 'R2_CANONICAL_INSTALLER_REQUIRED')
    sources = {name: repo / 'scripts/single-vm' / name for name in
               candidate.REPLACEMENT_SOURCES | candidate.REPLACEMENT_OPTIONAL_SOURCES}
    sources.update({'deployment/image_archive.py': repo / 'deployment/image_archive.py',
        'SINGLE_VM.json': prepared / 'SINGLE_VM.json', 'REPLACEMENT.json': prepared / 'REPLACEMENT.json',
        'trust/release-signing.pem': Path(release_key),
        'transfer/install-signed-role.sh': bundle / 'transfer/install-signed-role.sh'})
    for role in candidate.REPLACEMENT_ROLES:
        name = f'{SITE}-{record["release"]}-{role}.tgz'
        path = h.regular(bundle / 'transfer' / name)
        candidate.exact_role_archive(path, role, bundle / 'production' / role)
        sources['transfer/' + name] = path
    # Bind copies to already admitted source/manifest pins, not a late digest of
    # a path that could be transiently replaced between verification and copy.
    bundle_manifest = h.checksum_manifest(bundle, 'SHA256SUMS.txt', 'BUNDLE_MANIFEST.sig', release_key,
                                         {'SHA256SUMS.txt', 'BUNDLE_MANIFEST.sig'})
    pins = {}
    for name, path in sources.items():
        if path.is_relative_to(prepared):
            pins[name] = record['prepared_files'][path.relative_to(prepared).as_posix()]
        elif path.is_relative_to(bundle):
            pins[name] = bundle_manifest[path.relative_to(bundle).as_posix()]
        elif path.is_relative_to(repo) and path.relative_to(repo).as_posix() in record['implementation_files']:
            pins[name] = record['implementation_files'][path.relative_to(repo).as_posix()]
        else:
            pins[name] = h.digest(h.regular(path))
    bundle_files = h.inventory(bundle)
    destination, temporary = _temporary(destination)
    try:
        for name, path in sources.items():
            h.copy_file(path, temporary / name)
            h.require(h.digest(temporary / name) == pins[name], 'R2_COPIED_INPUT_PIN_CHANGED')
        bootstrap = temporary / 'activate-replacement-database.sh'
        bootstrap.write_bytes(candidate.replacement_bootstrap(repo)); bootstrap.chmod(0o750)
        for directory, manifest, signature in ((temporary / 'transfer', 'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig'),
            (temporary, 'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig')):
            path = directory / manifest
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            path.write_text(''.join(pin + '  ' + name + '\n' for name, pin in h.inventory(directory).items()))
            path.chmod(0o600)
            h.run(['openssl', 'dgst', '-sha256', '-sign', signing_key, '-out', directory / signature, path])
            h.checksum_manifest(directory, manifest, signature, release_key, {manifest, signature})
        h.require(h.inventory(bundle) == bundle_files, 'R2_BUNDLE_CHANGED_DURING_ASSEMBLY')
        h.require(source_binding(repo) == (record['controller_source_commit'], record['implementation_files']),
                  'R2_SOURCE_CHANGED_DURING_ASSEMBLY')
        h.require(all(h.digest(path) == pins[name] for name, path in sources.items()), 'R2_INPUT_CHANGED_DURING_ASSEMBLY')
        h.require(h.public_fingerprint(temporary / 'trust/release-signing.pem') == RELEASE_PIN,
                  'R2_COPIED_RELEASE_KEY_CHANGED')
        original_inputs(record['original_root'], release_key)
        h.require(h.inventory(prepared) == {**record['prepared_files'], PREPARATION: h.digest(prepared / PREPARATION)},
                  'R2_PREPARATION_CHANGED_DURING_ASSEMBLY')
        result = {'status': 'SIGNED_NESTED_INPUT_NOT_TARGET_ADMISSION', 'release': record['release'],
            'transaction_id': record['transaction_id'], 'manifest_sha256': h.digest(temporary / 'checksums/PACKAGE_SHA256SUMS.txt'),
            'model_sha256': h.digest(temporary / 'SINGLE_VM.json'), 'contract_sha256': h.digest(temporary / 'REPLACEMENT.json'),
            'target_acceptance': 'NOT RUN', 'original_r2_modified': False}
        h.publish_noreplace(temporary, destination)
        return result
    except BaseException:
        shutil.rmtree(temporary)
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    commands = parser.add_subparsers(dest='command', required=True)
    prepare = commands.add_parser('prepare-models', allow_abbrev=False)
    prepare.add_argument('--config', type=Path, required=True)
    nested = commands.add_parser('build-nested', allow_abbrev=False)
    for name in ('prepared-root', 'bundle-root', 'site-policy', 'signing-key'):
        nested.add_argument('--' + name, type=Path, required=True)
    for command in (prepare, nested):
        command.add_argument('--release-trust-key', type=Path, required=True)
        command.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == 'prepare-models':
            path = h.regular(args.config).absolute()
            config = h.read_json(path)
            candidate.fields(config, ('schemaVersion', 'kind', 'originalRoot', 'release', 'transactionId',
                'assemblySourceCommit', 'components', 'securityTransferBounds', 'retiredDatabase',
                'failedDatabase', 'authorizationRef', 'preserveSocketAuthNamespace', 'securityCacheMaxKeys'))
            h.require(type(config['schemaVersion']) is int and config['schemaVersion'] == 1 and
                config['kind'] == 'darshan.r2-successor-inputs.v1', 'R2_TYPED_LOCAL_INPUT_CONFIG_REQUIRED')
            result = prepare_models(original_root=h.configured_path(path.parent, config['originalRoot']),
                release_key=args.release_trust_key, release=config['release'], transaction_id=config['transactionId'],
                assembly_source_commit=config['assemblySourceCommit'],
                components={name: h.configured_path(path.parent, value) for name, value in config['components'].items()},
                security_bounds=config['securityTransferBounds'], retired_database=config['retiredDatabase'],
                failed_database=config['failedDatabase'], authorization_ref=config['authorizationRef'],
                preserve_socket_auth_namespace=config['preserveSocketAuthNamespace'],
                security_cache_max_keys=config['securityCacheMaxKeys'], destination=args.output)
            result = {key: result[key] for key in ('status', 'release', 'transaction_id', 'target_acceptance', 'capacity_qualification')}
        else:
            result = build_nested(prepared_root=args.prepared_root, bundle_root=args.bundle_root,
                site_policy=args.site_policy, release_key=args.release_trust_key, signing_key=args.signing_key,
                destination=args.output)
        print(json.dumps(result, indent=2))
        return 0
    except (ValueError, OSError, KeyError, TypeError, h.subprocess.SubprocessError, h.tarfile.TarError) as error:
        print(json.dumps({'status': 'BLOCKED', 'reason': str(error) if isinstance(error, ValueError) else type(error).__name__,
                          'target_operations_performed': False, 'published': False}))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())

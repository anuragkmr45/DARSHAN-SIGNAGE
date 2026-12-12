"""Strict delivery contract for a signed, unqualified staging test candidate.

Version 1 supports collection-required scopes only. It cannot grant runtime
authority or stand in for any normal signed operation admission contract.
"""
from copy import deepcopy
import ipaddress
import re
from pathlib import PurePosixPath

from .site import (ACTIONS, IDENTIFIER, RELEASE, SHA256, require,
                   validate_site_descriptor)

KIND = 'darshan.staging-test-candidate.v1'
SUPERSESSION_KIND = 'darshan.staging-test-candidate.v2'
TARGET_REVALIDATION = 'SIGNED_TARGET_REVALIDATION_REQUIRED'
CONTRACT_PATH = 'site/staging-candidate.json'
COLLECTION_REQUIRED = 'REQUIRED_TARGET_COLLECTION'
R2_TRANSACTION = 'replacement-20261211-f3ceb27-r2'
R2_RELEASE = '2026-12-11-f3ceb27-single-vm-replacement'
R2_FROM_RELEASE = '2026-12-02-3e8604b-single-vm'
R2_MANIFEST = '9900ff1c94b6cb80be6e0bb48fb982e92895cc5cadaa24d087f5f044e0eec8f8'
COLLECTION_TOOLS = frozenset(('runtime/scripts/single-vm/inspect-single-vm.py',
                              'Deploy-Player.exe', 'deploy.sh'))


def _fields(value, required, optional=()):
    require(isinstance(value, dict) and set(required) <= set(value) <=
            set(required) | set(optional), 'STAGING_CANDIDATE_FIELDS_INVALID')


def _path(value):
    require(isinstance(value, str) and value and len(value) <= 240 and
            '\\' not in value and ':' not in value and
            all(ord(c) >= 32 and ord(c) != 127 for c in value),
            'STAGING_CANDIDATE_INPUT_PATH_INVALID')
    path = PurePosixPath(value)
    require(not path.is_absolute() and str(path) == value and
            not {'.', '..'} & set(value.split('/')),
            'STAGING_CANDIDATE_INPUT_PATH_INVALID')
    return value


def _name(value):
    return isinstance(value, str) and IDENTIFIER.fullmatch(value) is not None


def _release(value):
    return isinstance(value, str) and RELEASE.fullmatch(value) is not None


def validate_staging_candidate(value, *, descriptor=None):
    """Validate delivery/collection scope without inventing target observations.

    ``target.host`` names the descriptor's Linux host ID. Operation releases are
    independent of the delivery release, notably for the retained historical R2.
    Collection argv is displayed as signed guidance; this module never runs it.
    """
    if isinstance(value, dict) and value.get('kind') == SUPERSESSION_KIND:
        return _validate_supersession_candidate(value, descriptor=descriptor)
    _fields(value, ('schema_version', 'kind', 'site', 'environment',
                    'delivery_release', 'source_commit', 'target',
                    'qualification', 'operation_scopes'), ('input_bindings',))
    require(type(value['schema_version']) is int and value['schema_version'] == 1
            and value['kind'] == KIND, 'STAGING_CANDIDATE_KIND_UNSUPPORTED')
    require(_name(value['site']) and value['environment'] == 'staging' and
            _release(value['delivery_release']) and
            isinstance(value['source_commit'], str) and
            re.fullmatch(r'[a-f0-9]{40}', value['source_commit']) and
            value['qualification'] == 'NOT_QUALIFIED',
            'STAGING_CANDIDATE_IDENTITY_OR_QUALIFICATION_INVALID')
    target = value['target']
    _fields(target, ('host', 'address'))
    require(_name(target['host']) and isinstance(target['address'], str),
            'STAGING_CANDIDATE_TARGET_INVALID')
    try:
        address = ipaddress.ip_address(target['address'])
    except ValueError:
        require(False, 'STAGING_CANDIDATE_TARGET_INVALID')
    require(str(address) == target['address'], 'STAGING_CANDIDATE_TARGET_INVALID')
    if descriptor is not None:
        descriptor = validate_site_descriptor(descriptor)
        require(descriptor['site'] == value['site'] and
                descriptor['environment'] == 'staging' and
                descriptor['release'] == value['delivery_release'] and
                set(descriptor['policy']['allowed_actions']) == {'status', 'verify'},
                'STAGING_CANDIDATE_DESCRIPTOR_MISMATCH')
        linux_hosts = [host for host in descriptor['hosts'] if host['platform'] == 'linux']
        require(len(linux_hosts) == 1 and linux_hosts[0]['id'] == target['host'] and
                linux_hosts[0]['addresses'] == [target['address']],
                'STAGING_CANDIDATE_TARGET_DESCRIPTOR_MISMATCH')
    scopes = value['operation_scopes']
    require(isinstance(scopes, list) and 0 < len(scopes) <= 32,
            'STAGING_CANDIDATE_OPERATION_SCOPES_REQUIRED')
    names, selectors = set(), set()
    for scope in scopes:
        _fields(scope, ('id', 'operation', 'target_release', 'from_release',
                        'transaction_id', 'admission_state', 'required_inputs'))
        require(_name(scope['id']) and scope['id'] not in names and
                isinstance(scope['operation'], str) and
                scope['operation'] in set(ACTIONS) - {'status', 'verify'} and
                _release(scope['target_release']) and
                isinstance(scope['transaction_id'], str) and
                re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}', scope['transaction_id']),
                'STAGING_CANDIDATE_OPERATION_SCOPE_INVALID')
        names.add(scope['id'])
        require(scope['admission_state'] == COLLECTION_REQUIRED,
                'STAGING_READY_SCOPE_UNSUPPORTED')
        previous = scope['from_release']
        require(previous is None if scope['operation'] in ('fresh', 'legacy-cms')
                else _release(previous) and previous != scope['target_release'],
                'STAGING_CANDIDATE_FROM_RELEASE_INVALID')
        selector = (scope['operation'], scope['transaction_id'])
        require(selector not in selectors, 'STAGING_CANDIDATE_DUPLICATE_OPERATION_SCOPE')
        selectors.add(selector)
        inputs = scope['required_inputs']
        require(isinstance(inputs, list) and 0 < len(inputs) <= 32,
                'STAGING_CANDIDATE_REQUIRED_INPUTS_MISSING')
        expected = {'site': value['site'], 'environment': 'staging',
                    'target_host': target['host'], 'target_address': target['address'],
                    'target_release': scope['target_release'], 'from_release': previous,
                    'transaction_id': scope['transaction_id']}
        input_names, original_manifests = set(), set()
        for item in inputs:
            _fields(item, ('id', 'collection_command', 'expected_binding'))
            require(_name(item['id']) and item['id'] not in input_names,
                    'STAGING_CANDIDATE_REQUIRED_INPUT_ID_INVALID')
            input_names.add(item['id'])
            binding = item['expected_binding']
            _fields(binding, expected, ('original_manifest_sha256',))
            require(all(binding[k] == v for k, v in expected.items()),
                    'STAGING_CANDIDATE_REQUIRED_INPUT_BINDING_MISMATCH')
            if 'original_manifest_sha256' in binding:
                require(isinstance(binding['original_manifest_sha256'], str) and
                        SHA256.fullmatch(binding['original_manifest_sha256']),
                        'STAGING_CANDIDATE_ORIGINAL_MANIFEST_INVALID')
                original_manifests.add(binding['original_manifest_sha256'])
            command = item['collection_command']
            require(isinstance(command, list) and 0 < len(command) <= 32 and
                    all(isinstance(arg, str) and 0 < len(arg) <= 2048 and
                        not any(c in arg for c in '\x00\r\n`$;|&<>')
                        for arg in command) and command[0] in COLLECTION_TOOLS,
                    'STAGING_CANDIDATE_COLLECTION_COMMAND_INVALID')
            if command[0] == 'runtime/scripts/single-vm/inspect-single-vm.py':
                require(len(command) == 1, 'STAGING_CANDIDATE_COLLECTION_COMMAND_INVALID')
            elif command[0] == 'Deploy-Player.exe':
                candidate_collection = (len(command) == 4 and
                    command[1:3] == ['--staging-candidate', '--operation'] and
                    command[3] in ('status', 'verify'))
                profile_inspection = (len(command) >= 2 and command[1] == '--inspect-profile' and
                    not any(arg.startswith('--operation') for arg in command[2:]))
                require(candidate_collection or profile_inspection,
                        'STAGING_CANDIDATE_COLLECTION_COMMAND_INVALID')
            else:
                require(len(command) >= 3 and command[1] == '--operation' and
                        command[2] in ('status', 'verify') and
                        not any(arg.startswith('--operation') for arg in command[3:]),
                        'STAGING_CANDIDATE_COLLECTION_COMMAND_INVALID')
        if scope['transaction_id'] == R2_TRANSACTION:
            require(value['site'] == 'pxe-drdo-single' and
                    target['address'] == '192.168.128.74' and
                    scope['operation'] in ('resume', 'recover') and
                    scope['target_release'] == R2_RELEASE and
                    previous == R2_FROM_RELEASE and original_manifests == {R2_MANIFEST},
                    'STAGING_CANDIDATE_EXACT_R2_SCOPE_REQUIRED')
    bindings = value.get('input_bindings', {})
    require(isinstance(bindings, dict) and len(bindings) <= 64,
            'STAGING_CANDIDATE_INPUT_BINDINGS_INVALID')
    paths = set()
    for name, binding in bindings.items():
        require(_name(name), 'STAGING_CANDIDATE_INPUT_BINDING_ID_INVALID')
        _fields(binding, ('path', 'sha256'))
        path = _path(binding['path'])
        require(path.casefold() != CONTRACT_PATH.casefold() and path.casefold() not in paths and
                isinstance(binding['sha256'], str) and SHA256.fullmatch(binding['sha256']),
                'STAGING_CANDIDATE_INPUT_BINDING_INVALID')
        paths.add(path.casefold())
    return deepcopy(value)


def _validate_supersession_candidate(value, *, descriptor=None):
    """Candidate eligibility is not target acceptance or a replacement guard.

    V2 supports only the implemented, explicitly signed R2 new-release bridge.
    All historical/current target proof is re-read under locks by that bridge;
    no READY, qualification receipt or missing-record override exists here.
    """
    _fields(value, ('schema_version', 'kind', 'site', 'environment', 'delivery_release',
                    'source_commit', 'target', 'qualification', 'operation_scopes',
                    'input_bindings', 'runtime_contract'))
    require(type(value['schema_version']) is int and value['schema_version'] == 2 and
            value['site'] == 'pxe-drdo-single' and value['environment'] == 'staging' and
            value['qualification'] == 'NOT_QUALIFIED' and _release(value['delivery_release']) and
            value['delivery_release'] not in (R2_FROM_RELEASE, R2_RELEASE) and
            isinstance(value['source_commit'], str) and re.fullmatch(r'[a-f0-9]{40}', value['source_commit']),
            'STAGING_SUPERSESSION_CANDIDATE_CONTEXT_INVALID')
    target = value['target']
    _fields(target, ('host', 'address'))
    require(_name(target['host']) and target['address'] == '192.168.128.74',
            'STAGING_SUPERSESSION_CANDIDATE_TARGET_INVALID')
    runtime = value['runtime_contract']
    _fields(runtime, ('path', 'sha256'))
    require(runtime['path'] == 'site/r2-supersession.json' and
            isinstance(runtime['sha256'], str) and SHA256.fullmatch(runtime['sha256']),
            'SIGNED_R2_SUPERSESSION_RUNTIME_CONTRACT_REQUIRED')
    bindings = value['input_bindings']
    require(isinstance(bindings, dict) and 0 < len(bindings) <= 64 and
            bindings.get('r2-supersession') == runtime, 'STAGING_SUPERSESSION_INPUT_BINDINGS_REQUIRED')
    paths = set()
    for name, binding in bindings.items():
        require(_name(name), 'STAGING_CANDIDATE_INPUT_BINDING_ID_INVALID')
        _fields(binding, ('path', 'sha256'))
        path = _path(binding['path'])
        require(path.casefold() != CONTRACT_PATH.casefold() and path.casefold() not in paths and
                isinstance(binding['sha256'], str) and SHA256.fullmatch(binding['sha256']),
                'STAGING_CANDIDATE_INPUT_BINDING_INVALID')
        paths.add(path.casefold())
    scopes = value['operation_scopes']
    require(isinstance(scopes, list) and len(scopes) == 2, 'EXACT_R2_SUPERSESSION_SCOPES_REQUIRED')
    operations, transactions, ids = set(), set(), set()
    for scope in scopes:
        _fields(scope, ('id', 'operation', 'target_release', 'from_release', 'transaction_id',
                        'admission_state', 'required_inputs'))
        require(_name(scope['id']) and scope['id'] not in ids and scope['operation'] in ('resume', 'recover') and
                scope['operation'] not in operations and scope['target_release'] == value['delivery_release'] and
                scope['from_release'] == R2_FROM_RELEASE and isinstance(scope['transaction_id'], str) and
                re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}', scope['transaction_id']) and
                scope['transaction_id'] != R2_TRANSACTION and scope['admission_state'] == TARGET_REVALIDATION and
                scope['required_inputs'] == [], 'EXACT_R2_SUPERSESSION_SCOPES_REQUIRED')
        operations.add(scope['operation']); transactions.add(scope['transaction_id']); ids.add(scope['id'])
    require(operations == {'resume', 'recover'} and len(transactions) == 1,
            'EXACT_R2_SUPERSESSION_SCOPES_REQUIRED')
    if descriptor is not None:
        descriptor = validate_site_descriptor(descriptor)
        linux = [h for h in descriptor['hosts'] if h['platform'] == 'linux']
        require(descriptor['site'] == value['site'] and descriptor['environment'] == 'staging' and
                descriptor['release'] == value['delivery_release'] and
                set(descriptor['policy']['allowed_actions']) == {'status', 'verify', 'resume', 'recover'} and
                len(linux) == 1 and linux[0]['id'] == target['host'] and linux[0]['addresses'] == [target['address']],
                'STAGING_SUPERSESSION_DESCRIPTOR_MISMATCH')
    return deepcopy(value)

"""Pure admission/planning for same-site logical application replacement.

No file, network, database or runtime operations. The controller must verify the
candidate/contract signatures and obtain a fresh live inventory before calling.
Saved console observations alone cannot authorize replacement.
"""
import hashlib
import json
import re


ROLES = ('data', 'valkey', 'backend', 'cms', 'media', 'observability')
SERVICES = {
    'data': {'postgres', 'minio', 'backup', 'postgres-exporter', 'metrics-gateway', 'node-exporter'},
    'valkey': {'valkey', 'metrics-gateway', 'node-exporter'},
    'backend': {'api', 'worker', 'metrics-gateway', 'node-exporter'},
    'cms': {'cms', 'metrics-gateway', 'node-exporter', 'nginx-exporter'},
    'media': {'media', 'metrics-gateway', 'node-exporter'},
    'observability': {'prometheus', 'alertmanager', 'grafana', 'node-exporter'},
}


class ReplacementRefused(Exception):
    pass


def require(value, reason):
    if not value:
        raise ReplacementRefused(reason)


def object_value(value, reason):
    require(isinstance(value, dict), reason)
    return value


def sha256_model(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def _mounts(container):
    mounts = container.get('mounts')
    require(isinstance(mounts, list), 'MOUNT_LIST_REQUIRED')
    result = []
    for mount in mounts:
        object_value(mount, 'INVALID_MOUNT')
        require(mount.get('Type') in ('bind', 'volume', 'tmpfs') and
                isinstance(mount.get('Destination'), str) and mount['Destination'].startswith('/') and
                isinstance(mount.get('RW'), bool), 'INVALID_MOUNT_SHAPE')
        if mount['Type'] != 'tmpfs':
            require(isinstance(mount.get('Source'), str) and mount['Source'].startswith('/') and
                    '..' not in mount['Source'].split('/'), 'UNSAFE_MOUNT_SOURCE')
        result.append({key: mount.get(key) for key in ('Type', 'Name', 'Source', 'Destination', 'RW')})
    require(len({mount['Destination'] for mount in result}) == len(result), 'DUPLICATE_MOUNT_DESTINATION')
    return sorted(result, key=lambda mount: mount['Destination'])


def _containers(value, site):
    require(isinstance(value, list) and value, 'CONTAINER_INVENTORY_REQUIRED')
    result = {}
    for container in value:
        object_value(container, 'INVALID_CONTAINER')
        name = container.get('name')
        require(isinstance(name, str), 'CONTAINER_NAME_REQUIRED')
        name = name.lstrip('/')
        matched = None
        for role in ROLES:
            prefix = 'darshan-' + site + '-' + role + '-'
            if name.startswith(prefix):
                suffix = name[len(prefix):]
                match = re.fullmatch(r'(.+)-([1-9][0-9]*)', suffix)
                require(match is not None and match[1] in SERVICES[role], 'UNKNOWN_SITE_SERVICE')
                matched = role
                break
        # Unrelated projects are outside this operation. An unrecognized record
        # must be separately inventoried and pinned by the controller, never
        # silently swept into site retirement through a broad Docker command.
        require(matched is not None, 'UNKNOWN_OR_UNRELATED_PROJECT')
        require(name not in result and isinstance(container.get('image_id'), str) and
                re.fullmatch(r'sha256:[a-f0-9]{64}', container['image_id']), 'DUPLICATE_OR_INVALID_CONTAINER')
        require(container.get('status') in ('running', 'exited', 'created'), 'UNKNOWN_CONTAINER_STATE')
        result[name] = {'image_id': container['image_id'], 'status': container['status'],
                        'exit_code': container.get('exit_code'), 'mounts': _mounts(container), 'role': matched,
                        'id': container.get('id', container.get('container_id'))}
    require(set(item['role'] for item in result.values()) == set(ROLES), 'SIX_ROLE_INVENTORY_REQUIRED')
    return result


def _plan(candidate, contract, inventory, ended_proof, pki_comparison):
    for value in (candidate, contract, inventory, ended_proof, pki_comparison):
        object_value(value, 'OBJECT_MODELS_REQUIRED')
    site = contract.get('site')
    require(isinstance(site, str) and re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', site), 'INVALID_SITE')
    old_release = contract.get('from_release')
    require(isinstance(old_release, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', old_release), 'INVALID_OLD_RELEASE')
    require(contract.get('environment') == candidate.get('environment') == 'staging', 'STAGING_SCOPE_REQUIRED')
    require(candidate.get('installation_scope') == 'fresh-replacement' and
            candidate.get('volume_provisioning_mode') == 'require-existing', 'SIGNED_REPLACEMENT_SCOPE_REQUIRED')
    require(candidate.get('site') == site and candidate.get('from_release') == old_release and
            candidate.get('address') == contract.get('address'), 'SITE_RELEASE_OR_ADDRESS_CHANGED')
    new_release = candidate.get('release')
    require(isinstance(new_release, str) and new_release != old_release and
            re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', new_release), 'DISTINCT_NEW_RELEASE_REQUIRED')
    require(contract.get('candidate_model_sha256') == sha256_model(candidate), 'CANDIDATE_MODEL_BINDING_MISMATCH')
    authorization = object_value(contract.get('authorization'), 'EXPLICIT_REPLACEMENT_APPROVAL_REQUIRED')
    for key in ('application_database_reinitialization', 'application_media_reset', 'dedicated_valkey_application_cache_reset'):
        require(authorization.get(key) is True, 'RESET_SCOPE_NOT_APPROVED')
    for key in ('delete_volume_objects', 'reset_pki_trust_or_windows_profiles', 'production_activation', 'rotate_authority'):
        require(authorization.get(key) is False, 'PRESERVATION_POLICY_REQUIRED')
    model = object_value(inventory.get('installed_model'), 'ACTUAL_INSTALLED_MODEL_REQUIRED')
    require(model.get('site') == site and model.get('release') == old_release and
            inventory.get('release_record') == old_release and model.get('address') == contract.get('address'), 'INSTALLED_RECORDS_DISAGREE')
    volumes = contract.get('expected_volumes')
    require(isinstance(volumes, list) and len(volumes) == 6 and
            all(isinstance(name, str) and name for name in volumes) and len(set(volumes)) == 6,
            'SIX_EXACT_VOLUME_OBJECTS_REQUIRED')
    require(model.get('volumes') == volumes and candidate.get('volumes') == volumes, 'VOLUME_IDENTITY_CHANGE_REFUSED')
    observed = inventory.get('observed_named_volumes')
    require(isinstance(observed, list) and all(isinstance(name, str) for name in observed) and
            len(observed) == 6 and set(observed) == set(volumes), 'ACTUAL_VOLUME_OBJECTS_DISAGREE')
    actual_containers = _containers(inventory.get('containers'), site)
    expected_containers = _containers(contract.get('expected_containers'), site)
    require(actual_containers == expected_containers, 'ACTUAL_CONTAINER_IMAGE_STATE_OR_MOUNT_CHANGED')
    observed_mounts = {mount['Name']: mount['Source'] for item in actual_containers.values()
                       for mount in item['mounts'] if mount['Type'] == 'volume'}
    require(set(observed_mounts) == set(volumes), 'ACTUAL_VOLUME_MOUNTS_DISAGREE')
    expected_sources = contract.get('expected_volume_sources')
    require(isinstance(expected_sources, dict) and set(expected_sources) == set(volumes) and
            observed_mounts == expected_sources, 'VOLUME_MOUNT_SOURCE_MISMATCH')
    ordinary = object_value(inventory.get('ordinary_authority'), 'ORDINARY_AUTHORITY_REQUIRED')
    live = object_value(inventory.get('live_authority'), 'LIVE_AUTHORITY_REQUIRED')
    require(ordinary == contract.get('expected_ordinary_authority') and
            ordinary.get('host_and_retained_record_agree') is True and ordinary.get('deployment_id') == site,
            'ORDINARY_AUTHORITY_CHANGED_OR_UNBOUND')
    require(live == contract.get('expected_live_authority') and
            re.fullmatch(r'[a-f0-9]{64}', str(live.get('sha256', ''))), 'LIVE_AUTHORITY_CHANGED')
    ended = object_value(inventory.get('ended_media'), 'ENDED_MEDIA_IDENTITY_REQUIRED')
    require(ended == contract.get('expected_ended_media') and ended.get('status') == 'exited' and
            ended.get('exit_code') == 137 and ended.get('restart_allowed') is False,
            'ENDED_MEDIA_MUST_REMAIN_RETIRED')
    require(re.fullmatch(r'[a-f0-9]{64}', str(ended.get('container_id', ''))) and
            ended.get('release') == old_release, 'EXACT_ENDED_MEDIA_IDENTITY_REQUIRED')
    media_container = actual_containers.get(f'darshan-{site}-media-media-1')
    require(media_container is not None and media_container['status'] == 'exited' and
            media_container['exit_code'] == 137 and media_container['image_id'] == ended.get('image_id') and
            media_container['id'] in (None, ended['container_id']), 'ENDED_MEDIA_CONTAINER_OBSERVATION_DISAGREES')
    require(ended_proof == contract.get('expected_media_proof') and ended_proof.get('status') == 'PASS' and
            ended_proof.get('managed_instance_id') == ended.get('instance_id') and
            ended_proof.get('authority_epoch') == live.get('epoch_id') and
            ended_proof.get('old_managed_instance_restart_allowed') is False and
            ended_proof.get('accepting_new_runs') is False and ended_proof.get('observed_dead_at') and
            ended_proof.get('pending_runs') == 0 and ended_proof.get('pending_admissions') == 0 and
            re.fullmatch(r'[a-f0-9]{64}', str(ended_proof.get('proof_body_sha256', ''))), 'ENDED_MEDIA_ACK_OR_DATABASE_BARRIER_MISMATCH')
    checks = pki_comparison.get('checks')
    require(pki_comparison.get('all_match') is True and isinstance(checks, list) and len(checks) == 24, 'PKI_COMPARISON_REQUIRED')
    hashes = {}
    for check in checks:
        object_value(check, 'INVALID_PKI_CHECK')
        path = check.get('path')
        require(isinstance(path, str) and path not in hashes and check.get('candidate_exists') is True and
                re.fullmatch(r'[a-f0-9]{64}', str(check.get('target_sha256', ''))) and
                check.get('target_sha256') == check.get('candidate_sha256'), 'PKI_FILE_CHANGED')
        hashes[path] = check['target_sha256']
    require(hashes == contract.get('expected_pki_checks'), 'PKI_CHECK_SET_CHANGED')
    postgres = object_value(inventory.get('postgres'), 'ACTUAL_POSTGRES_DATABASE_REQUIRED')
    require(postgres.get('application_database') == contract.get('application_database') == 'darshan' and
            postgres.get('owner') == contract.get('expected_database_owner') == 'postgres' and
            postgres.get('strict_tls_verified') is True and postgres.get('tls_version') == 'TLSv1.3' and
            str(postgres.get('version', '')).startswith('15.'), 'POSTGRES_DATABASE_OWNER_ENGINE_OR_TLS_MISMATCH')
    index = contract.get('approved_valkey_db_index')
    bound_index = type(index) is int and 0 <= index <= 255
    require(bound_index or (index is None and contract.get('valkey_index_binding') ==
                           'actual_protected_url_at_prepare'), 'EXPLICIT_VALKEY_INDEX_BINDING_REQUIRED')
    pending = []
    if media_container['id'] is None:
        pending.append('FRESH_ENDED_MEDIA_CONTAINER_ID_BINDING_REQUIRED')
    if not (type(postgres.get('application_oid')) is int and postgres['application_oid'] > 0 and
            postgres['application_oid'] == contract.get('expected_application_oid')):
        pending.append('ACTUAL_APPLICATION_DATABASE_OID_REQUIRED')
    if not bound_index or inventory.get('valkey_application_db_index') != index:
        pending.append('ACTUAL_PROTECTED_VALKEY_URL_INDEX_REQUIRED')
    return {'schema_version': 1, 'status': 'PASS',
            'scope': 'PURE_REPLACEMENT_ADMISSION_ONLY', 'activation_allowed': False,
            'site': site, 'from_release': old_release, 'to_release': new_release, 'blockers': [],
            'apply_admission_pending': pending, 'apply_allowed': False,
            'target_resource_qualification': 'NOT RUN',
            'phases': ['VERIFY_SIGNED_CONTRACT_AND_FRESH_TARGET', 'CAPTURE_IDENTITIES_MOUNTS_AND_CREDENTIAL_HASHES',
                       'PERSIST_FENCE_AND_RETIREMENT_JOURNAL', 'VERIFY_ENDED_MEDIA_ACK_AND_NEVER_RESTART_IT',
                       'STOP_EXACT_OLD_APPLICATION_COHORT', 'RENAME_OLD_APPLICATION_DATABASE_AND_CREATE_FRESH',
                       'RESET_ONLY_APPROVED_VALKEY_INDEX', 'INSTALL_AND_MIGRATE_FRESH_DATABASE',
                       'VERIFY_HEALTH_AND_COMMIT_COHERENT_METADATA', 'ACTUAL_WINDOWS_ACCEPTANCE'],
            'reset_plan': {'database': 'logical_db_rename_and_create', 'old_database': 'RETAIN_CLOSED',
                           'media_objects': 'RETAIN', 'new_database_media_records': 'EMPTY',
                           'valkey': 'valkey_single_db_only', 'valkey_db_index': index,
                           'volume_objects': 'PRESERVE_ALL_SIX', 'monitoring_volumes': 'UNTOUCHED',
                           'pki_trust_and_authority': 'PRESERVE', 'windows_profiles_and_caches': 'PRESERVE'},
            'pending_runtime_gates': ['INDEPENDENT_SIGNATURE_VERIFICATION', 'FRESH_LIVE_TARGET_READ',
                                      'DURABLE_RETIREMENT_AND_RECOVERY_JOURNAL', 'ACTUAL_STAGING_ACCEPTANCE'],
            'target_operations_performed': False}


def validate_and_plan(candidate, contract, inventory, ended_proof, pki_comparison):
    try:
        return _plan(candidate, contract, inventory, ended_proof, pki_comparison)
    except ReplacementRefused as refused:
        return {'schema_version': 1, 'status': 'BLOCKED', 'activation_allowed': False,
                'scope': 'PURE_REPLACEMENT_ADMISSION_ONLY', 'blockers': [str(refused)],
                'target_operations_performed': False}

from copy import deepcopy


def descriptor(environment='staging'):
    return {
        'schema_version': 1, 'site': 'test-site', 'environment': environment, 'release': 'release-02',
        'hosts': [{'id': 'vm', 'platform': 'linux', 'addresses': ['192.0.2.10']}],
        'endpoints': {name: 'https://192.0.2.10:' + str(port) for name, port in
                      {'cms': 443, 'api': 8443, 'media': 9443, 'object_store': 9000}.items()},
        'ports': {'cms': 443, 'api': 8443, 'media': 9443, 'object_store': 9000},
        'tls': {'mode': 'verify-full', 'ca_sha256': 'a' * 64, 'minimum_version': 'TLSv1.3', 'server_names': ['192.0.2.10']},
        'compatibility': {'family': 'darshan-v1', 'api_contract': 'api-v1', 'database_schema': {'minimum': 70, 'maximum': 80}},
        'volumes': ['darshan-test-' + name for name in ('postgres', 'minio', 'valkey', 'prometheus', 'alertmanager', 'grafana')],
        'policy': {'allowed_actions': ['fresh', 'update', 'reset', 'legacy-cms', 'resume', 'recover', 'verify', 'status'],
                   'valid_from': '2026-01-01T00:00:00Z', 'valid_until': '2027-01-01T00:00:00Z',
                   'authorization_refs': {action: environment + '/' + action + '-approval' for action in
                                          ('fresh', 'update', 'reset', 'legacy-cms', 'resume', 'recover')},
                   'reset_scope': {'database': 'darshan', 'cache': {'kind': 'database', 'index': 0},
                                   'preserve_volumes': True, 'preserve_authority': True}},
    }


def intent(model, action):
    from deployment.contract.site import canonical_sha256
    result = {'schema_version': 1, 'action': action, **{key: model[key] for key in ('site', 'environment', 'release')}}
    if action not in ('verify', 'status'):
        result['authorization_ref'] = model['policy']['authorization_refs'].get(action)
    if action in ('update', 'reset'):
        result['from_release'] = 'release-01'
    if action not in ('verify','status'):
        result['transaction_id'] = 'tx-original'
    if action == 'reset':
        result['reset_confirmation'] = f"RESET {model['site']} {model['environment']}"
        result['reset_scope_sha256'] = canonical_sha256(model['policy']['reset_scope'])
    return deepcopy(result)

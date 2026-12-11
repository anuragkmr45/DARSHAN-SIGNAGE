"""Pure v1 validation. Desired configuration never selects an operation.

Unknown fields are refused so an old entry point cannot silently discard a new
safety requirement. A locally chosen action is always a separate object.
"""
from copy import deepcopy
import datetime
import hashlib
import ipaddress
import json
import re
from urllib.parse import urlsplit

ACTIONS = ('fresh', 'update', 'reset', 'legacy-cms', 'resume', 'recover', 'verify', 'status')
ENVIRONMENTS = ('qa', 'staging', 'production')
ENDPOINTS = ('cms', 'api', 'media', 'object_store')
SHA256 = re.compile(r'[a-f0-9]{64}')
IDENTIFIER = re.compile(r'[a-z0-9][a-z0-9-]{0,62}')
RELEASE = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}')


class ContractError(ValueError):
    """A stable reason code safe to expose in CLI output."""


def require(condition, reason):
    if not condition:
        raise ContractError(reason)


def _object(value, required, optional=(), reason='INVALID_OBJECT'):
    require(isinstance(value, dict), reason)
    require(set(required) <= set(value), reason + '_FIELDS_REQUIRED')
    require(set(value) <= set(required) | set(optional), reason + '_UNKNOWN_FIELDS')
    return value


def _integer(value, minimum, maximum):
    return type(value) is int and minimum <= value <= maximum


def _name(value):
    if not isinstance(value, str) or len(value) > 253 or value != value.lower():
        return False
    try:
        ipaddress.ip_address(value)
        return True
    except ValueError:
        return bool(re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?', value) and
                    all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label)
                        for label in value.split('.')))


def canonical_sha256(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                    ensure_ascii=True, allow_nan=False).encode()).hexdigest()


def load_json(raw):
    """Parse bounded JSON while refusing duplicate keys and non-finite numbers."""
    require(isinstance(raw, (bytes, str)) and len(raw) <= 1024 * 1024, 'JSON_INPUT_INVALID_OR_TOO_LARGE')
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, 'DUPLICATE_JSON_KEY')
            result[key] = value
        return result
    def constant(_):
        raise ContractError('NONFINITE_JSON_NUMBER')
    try:
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=constant)
    except (ValueError, UnicodeError, RecursionError) as error:
        if isinstance(error, ContractError):
            raise
        raise ContractError('INVALID_JSON') from None


def runtime_environment(environment):
    require(environment in ENVIRONMENTS, 'UNKNOWN_ENVIRONMENT')
    return 'qa' if environment == 'qa' else 'production'


def validate_site_descriptor(model):
    required = ('schema_version', 'site', 'environment', 'release', 'hosts',
                'endpoints', 'tls', 'ports', 'compatibility', 'volumes', 'policy')
    _object(model, required, reason='SITE_DESCRIPTOR')
    require(type(model['schema_version']) is int and model['schema_version'] == 1, 'UNKNOWN_SITE_SCHEMA')
    require(isinstance(model['site'], str) and IDENTIFIER.fullmatch(model['site']), 'INVALID_SITE')
    runtime_environment(model['environment'])
    require(isinstance(model['release'], str) and RELEASE.fullmatch(model['release']), 'INVALID_RELEASE')
    hosts = model['hosts']
    require(isinstance(hosts, list) and hosts, 'HOSTS_REQUIRED')
    identifiers, addresses = set(), set()
    for host in hosts:
        _object(host, ('id', 'platform', 'addresses'), reason='HOST')
        require(isinstance(host['id'], str) and IDENTIFIER.fullmatch(host['id']) and
                host['id'] not in identifiers, 'INVALID_OR_DUPLICATE_HOST')
        require(host['platform'] in ('linux', 'windows'), 'UNKNOWN_HOST_PLATFORM')
        require(isinstance(host['addresses'], list) and host['addresses'] and
                all(_name(address) for address in host['addresses']) and
                len(set(host['addresses'])) == len(host['addresses']), 'INVALID_HOST_ADDRESSES')
        require(not addresses.intersection(host['addresses']), 'AMBIGUOUS_HOST_ADDRESS')
        identifiers.add(host['id'])
        addresses.update(host['addresses'])
    tls = _object(model['tls'], ('mode', 'ca_sha256', 'minimum_version', 'server_names'), reason='TLS')
    require(tls['mode'] == 'verify-full' and tls['minimum_version'] in ('TLSv1.2', 'TLSv1.3'), 'STRICT_TLS_REQUIRED')
    require(isinstance(tls['ca_sha256'], str) and SHA256.fullmatch(tls['ca_sha256']), 'INVALID_TLS_CA_PIN')
    require(isinstance(tls['server_names'], list) and tls['server_names'] and
            all(_name(name) for name in tls['server_names']) and
            len(set(tls['server_names'])) == len(tls['server_names']), 'INVALID_TLS_SERVER_NAMES')
    ports = _object(model['ports'], ENDPOINTS, ('live',), reason='PORTS')
    require(all(_integer(port, 1, 65535) for port in ports.values()), 'INVALID_PORT')
    endpoints = _object(model['endpoints'], ENDPOINTS, ('live',), reason='ENDPOINTS')
    require(set(endpoints) == set(ports), 'ENDPOINT_PORT_SET_MISMATCH')
    for name, value in endpoints.items():
        require(isinstance(value, str) and len(value) <= 2048 and not any(c.isspace() for c in value), 'INVALID_ENDPOINT')
        try:
            parsed = urlsplit(value)
            port = parsed.port or 443
        except ValueError:
            raise ContractError('INVALID_ENDPOINT') from None
        require(parsed.scheme == ('wss' if name == 'live' else 'https') and parsed.hostname and parsed.username is None and
                parsed.password is None and not parsed.query and not parsed.fragment and
                parsed.hostname in addresses and parsed.hostname in tls['server_names'] and
                port == ports[name], 'ENDPOINT_TLS_HOST_OR_PORT_MISMATCH')
    compatibility = _object(model['compatibility'], ('family', 'api_contract', 'database_schema'), reason='COMPATIBILITY')
    require(all(isinstance(compatibility[key], str) and RELEASE.fullmatch(compatibility[key])
                for key in ('family', 'api_contract')), 'INVALID_COMPATIBILITY')
    schema = _object(compatibility['database_schema'], ('minimum', 'maximum'), reason='DATABASE_SCHEMA')
    require(_integer(schema['minimum'], 0, 2147483647) and
            _integer(schema['maximum'], schema['minimum'], 2147483647), 'INVALID_DATABASE_SCHEMA_RANGE')
    volumes = model['volumes']
    require(isinstance(volumes, list) and len(volumes) == 6 and
            all(isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}', name)
                for name in volumes) and len(set(volumes)) == 6, 'SIX_EXACT_DISTINCT_VOLUMES_REQUIRED')
    policy = _object(model['policy'], ('allowed_actions', 'valid_from', 'valid_until', 'authorization_refs'),
                     ('reset_scope',), reason='POLICY')
    allowed = policy['allowed_actions']
    require(isinstance(allowed, list) and allowed and all(isinstance(action, str) and action in ACTIONS
            for action in allowed) and len(set(allowed)) == len(allowed), 'INVALID_ALLOWED_ACTIONS')
    def timestamp(value):
        require(isinstance(value, str), 'TIMEZONE_AWARE_POLICY_VALIDITY_REQUIRED')
        try:
            instant = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
            require(instant.tzinfo is not None, 'TIMEZONE_AWARE_POLICY_VALIDITY_REQUIRED')
            return instant
        except ValueError as error:
            if isinstance(error, ContractError):
                raise
            raise ContractError('TIMEZONE_AWARE_POLICY_VALIDITY_REQUIRED') from None
    require(timestamp(policy['valid_from']) < timestamp(policy['valid_until']), 'INVALID_POLICY_VALIDITY_RANGE')
    references = policy['authorization_refs']
    require(isinstance(references, dict) and set(references) <= set(allowed) and
            all(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9:._/-]{0,255}', value)
                for value in references.values()), 'INVALID_AUTHORIZATION_REFERENCES')
    require(set(allowed) - {'verify', 'status'} <= set(references), 'ACTION_AUTHORIZATION_REFERENCE_REQUIRED')
    if 'reset' in allowed:
        reset = _object(policy.get('reset_scope'), ('database', 'cache', 'preserve_volumes', 'preserve_authority'), reason='RESET_SCOPE')
        require(isinstance(reset['database'], str) and re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_]{0,62}', reset['database']), 'INVALID_RESET_DATABASE')
        cache = _object(reset['cache'], ('kind', 'index'), reason='RESET_CACHE_SCOPE')
        require(cache['kind'] == 'database' and _integer(cache['index'], 0, 255), 'EXACT_RESET_CACHE_DATABASE_REQUIRED')
        require(reset['preserve_volumes'] is True and reset['preserve_authority'] is True, 'RESET_PRESERVATION_REQUIRED')
    else:
        require('reset_scope' not in policy, 'RESET_SCOPE_WITHOUT_ALLOWED_RESET')
    return deepcopy(model)


def validate_operation_intent(intent, descriptor):
    descriptor = validate_site_descriptor(descriptor)
    _object(intent, ('schema_version', 'action', 'site', 'environment', 'release'),
            ('from_release', 'transaction_id', 'reset_confirmation', 'authorization_ref', 'reset_scope_sha256'), reason='OPERATION_INTENT')
    require(type(intent['schema_version']) is int and intent['schema_version'] == 1, 'UNKNOWN_OPERATION_SCHEMA')
    require(intent['action'] in ACTIONS, 'EXPLICIT_SUPPORTED_ACTION_REQUIRED')
    require(all(intent[key] == descriptor[key] for key in ('site', 'environment', 'release')), 'INTENT_SITE_ENVIRONMENT_OR_RELEASE_MISMATCH')
    action = intent['action']
    require(action in descriptor['policy']['allowed_actions'], 'ACTION_NOT_ALLOWED_BY_SITE_POLICY')
    if action not in ('verify', 'status'):
        require(isinstance(intent.get('authorization_ref'), str) and
                intent['authorization_ref'] == descriptor['policy']['authorization_refs'].get(action),
                'SITE_ENVIRONMENT_ACTION_AUTHORIZATION_REQUIRED')
    if 'from_release' in intent:
        require(isinstance(intent['from_release'], str) and RELEASE.fullmatch(intent['from_release']), 'INVALID_FROM_RELEASE')
    if action in ('update', 'reset'):
        require(intent.get('from_release'), 'FROM_RELEASE_REQUIRED')
        if action=='reset':require(intent['from_release'] != intent['release'], 'DISTINCT_FROM_RELEASE_REQUIRED')
    if 'transaction_id' in intent:
        require(isinstance(intent['transaction_id'], str) and RELEASE.fullmatch(intent['transaction_id']), 'INVALID_TRANSACTION_ID')
    if action not in ('verify','status'):
        require(intent.get('transaction_id'), 'EXPLICIT_TRANSACTION_ID_REQUIRED')
    if action == 'reset':
        require(intent.get('reset_confirmation') == f"RESET {intent['site']} {intent['environment']}", 'EXPLICIT_RESET_CONFIRMATION_REQUIRED')
        require(intent.get('reset_scope_sha256') == canonical_sha256(descriptor['policy']['reset_scope']), 'EXPLICIT_RESET_SCOPE_BINDING_REQUIRED')
    else:
        require('reset_confirmation' not in intent and 'reset_scope_sha256' not in intent, 'RESET_CONFIRMATION_WITHOUT_RESET_ACTION')
    return deepcopy(intent)

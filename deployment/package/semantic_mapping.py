"""Read-only descriptor/bundle invariant verification for canonical direct API family."""
from __future__ import annotations
import hashlib
import ipaddress
import json
import os
import pathlib
import re
import subprocess
from urllib.parse import urlsplit


class SemanticError(ValueError):
    pass


def require(value, reason):
    if not value:
        raise SemanticError(reason)


def run(args, cwd=None):
    result = subprocess.run(list(map(str, args)), cwd=cwd, capture_output=True, timeout=30,
                            env={'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
                                 'COMPOSE_DISABLE_ENV_FILE': 'true', 'COMPOSE_INTERACTIVE_NO_CLI': '1'})
    require(result.returncode == 0, 'SEMANTIC_VERIFIER_FAILED:' + pathlib.Path(str(args[0])).name)
    return result.stdout


def read_env(path):
    result = {}
    for line in path.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        require('=' in line, 'MALFORMED_RENDERED_ENV')
        key, value = line.split('=', 1)
        require(re.fullmatch(r'[A-Z][A-Z0-9_]*', key) is not None and key not in result,
                'DUPLICATE_OR_INVALID_RENDERED_ENV_KEY')
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        result[key] = value
    return result


def origin(scheme, host, port):
    require(isinstance(host, str) and bool(host) and str(port).isdigit() and 1 <= int(port) <= 65535,
            'CANONICAL_ENDPOINT_VALUE_REQUIRED')
    host = '[' + host + ']' if ':' in host else host
    return scheme + '://' + host + ('' if int(port) == 443 else ':' + str(port))


def service_origin(scheme, host, port):
    value = origin(scheme, host, port)
    return value + ':443' if int(port) == 443 else value


def normalized_origin(value):
    parsed = urlsplit(value)
    require(parsed.path in ('', '/') and not parsed.query and not parsed.fragment and
            parsed.username is None and parsed.password is None and parsed.hostname is not None,
            'DIRECT_ORIGIN_ENDPOINT_REQUIRED')
    return origin(parsed.scheme, parsed.hostname, parsed.port or 443)


def compose(directory):
    # This command parses supplied role files. It never starts Docker services,
    # contacts a target daemon, builds an image or retrieves an image/package.
    source = (directory / 'docker-compose.yml').read_text()
    require(re.search(r'''(?m)(?:^\s*|[,{]\s*)["']?(?:include|extends)["']?\s*:''', source) is None,
            'COMPOSE_EXTERNAL_REFERENCE_UNSUPPORTED')
    return json.loads(run(['docker', 'compose', '--env-file', '.env.production', '-f',
                           'docker-compose.yml', 'config', '--format', 'json'], cwd=directory))


def port_mapping(service, bind, published, target):
    candidates = [row for row in service.get('ports', []) if int(row['target']) == int(target) and
                  row.get('protocol', 'tcp') == 'tcp']
    require(len(candidates) == 1 and candidates[0].get('host_ip') == bind and
            str(candidates[0].get('published')) == str(published), 'RENDERED_SERVICE_PORT_MISMATCH')


def mount(service, source, target):
    selected = [row for row in service.get('volumes', []) if row.get('target') == target]
    require(len(selected) == 1 and selected[0].get('type') == 'bind' and
            selected[0].get('source') == str(source) and selected[0].get('read_only') is True,
            'RENDERED_TLS_MOUNT_MISMATCH')


def nginx_tree(source):
    """Parse canonical Nginx directive/block structure, never execute Nginx."""
    tokens = re.findall(r'\#[^\n]*|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|[{};]|[^\s{};"\']+', source)
    tokens = [token for token in tokens if not token.startswith('#')]
    index = 0
    def block(nested=False):
        nonlocal index
        result, directive = [], []
        while index < len(tokens):
            token = tokens[index]
            index += 1
            if token == '}':
                require(nested and not directive, 'UNSUPPORTED_NGINX_STRUCTURE')
                return result
            if token == ';':
                require(bool(directive), 'UNSUPPORTED_NGINX_STRUCTURE')
                result.append((tuple(directive), None))
                directive = []
            elif token == '{':
                require(bool(directive), 'UNSUPPORTED_NGINX_STRUCTURE')
                result.append((tuple(directive), block(True)))
                directive = []
            else:
                directive.append(token[1:-1] if token.startswith(('"', "'")) else token)
        require(not nested and not directive, 'UNSUPPORTED_NGINX_STRUCTURE')
        return result
    return block()


def only_directive(tree, key, expected):
    values = [words[1:] for words, child in tree if child is None and words[0] == key]
    require(values == [tuple(expected)], 'RENDERED_TLS_DIRECTIVE_MISMATCH:' + key)


def certificate(cert, key, ca, hostname, expected_fingerprint):
    require(cert.is_file() and key.is_file(), 'CANONICAL_TLS_IDENTITY_REQUIRED')
    san = run(['openssl', 'x509', '-in', cert, '-noout', '-ext', 'subjectAltName'])
    require(b'DNS:' in san or b'IP Address:' in san, 'CERTIFICATE_SAN_REQUIRED')
    try:
        ipaddress.ip_address(hostname)
        name_check = '-verify_ip'
    except ValueError:
        name_check = '-verify_hostname'
    run(['openssl', 'verify', '-purpose', 'sslserver', name_check, hostname,
         '-CAfile', ca, '-untrusted', cert, cert])
    require(b'CA:TRUE' not in run(['openssl', 'x509', '-in', cert, '-noout', '-ext', 'basicConstraints']),
            'SERVICE_CERTIFICATE_MUST_BE_LEAF')
    leaf_public = run(['openssl', 'x509', '-in', cert, '-pubkey', '-noout'])
    key_public = run(['openssl', 'pkey', '-in', key, '-pubout'])
    require(leaf_public == key_public, 'SERVICE_CERTIFICATE_KEY_MISMATCH')
    fingerprint = run(['openssl', 'x509', '-in', cert, '-noout', '-fingerprint', '-sha256']).decode().strip().split('=', 1)[-1]
    require(isinstance(expected_fingerprint, str) and fingerprint.casefold() == expected_fingerprint.casefold(),
            'CONFIGURATION_CERTIFICATE_FINGERPRINT_MISMATCH')


def verify_mapping(bundle, configuration, descriptor, read_json, digest, windows_template=None):
    entries = configuration.get('configuration')
    require(isinstance(entries, list) and bool(entries), 'CANONICAL_CONFIGURATION_ENTRIES_REQUIRED')
    values = {}
    for entry in entries:
        require(isinstance(entry, dict) and isinstance(entry.get('key'), str) and entry['key'] not in values,
                'DUPLICATE_CANONICAL_CONFIGURATION_KEY')
        values[entry['key']] = entry.get('value')
    mappings = {'cms': ('https', 'CMS_PUBLIC_HOST', 'CMS_HTTPS_PORT'),
                'api': ('https', 'BACKEND_PRIVATE_HOST', 'API_HOST_PORT'),
                'media': ('https', 'MEDIA_PRIVATE_HOST', 'MEDIA_CONTROL_PORT'),
                'object_store': ('https', 'DATA_PRIVATE_HOST', 'MINIO_HOST_PORT')}
    if 'live' in descriptor['endpoints']:
        mappings['live'] = ('wss', 'MEDIA_PRIVATE_HOST', 'MEDIA_SIGNAL_PORT')
    required_keys = {key for _, host, port in mappings.values() for key in (host, port)} | {
        'BACKEND_DEVICE_HOST', 'MEDIA_SIGNAL_PORT', 'BACKEND_BIND_ADDRESS', 'CMS_BIND_ADDRESS',
        'MEDIA_BIND_ADDRESS', 'DATA_BIND_ADDRESS'}
    require(all(isinstance(values.get(key), str) and bool(values[key]) for key in required_keys),
            'CANONICAL_ENDPOINT_KEY_MISSING')
    if normalized_origin(descriptor['endpoints']['api']) == origin('https', values['CMS_PUBLIC_HOST'], values['CMS_HTTPS_PORT']) and \
            normalized_origin(descriptor['endpoints']['api']) != origin('https', values['BACKEND_PRIVATE_HOST'], values['API_HOST_PORT']):
        raise SemanticError('API_FAMILY_MAPPING_UNSUPPORTED')
    require(descriptor['tls']['minimum_version'] == 'TLSv1.2', 'CANONICAL_TLS_MINIMUM_UNSUPPORTED')
    for name, (scheme, host_key, port_key) in mappings.items():
        require(host_key in values and port_key in values, 'CANONICAL_ENDPOINT_KEY_MISSING')
        require(normalized_origin(descriptor['endpoints'][name]) == origin(scheme, values[host_key], values[port_key]) and
                descriptor['ports'][name] == int(values[port_key]), 'DESCRIPTOR_CANONICAL_ENDPOINT_MISMATCH:' + name)
    # This canonical Windows adapter compares against the direct Backend endpoint.
    # A different device alias or CMS-proxy API family needs a separately implemented mapping.
    require(values.get('BACKEND_DEVICE_HOST') == values['BACKEND_PRIVATE_HOST'], 'API_FAMILY_MAPPING_UNSUPPORTED')
    ca = bundle / 'production/backend/certs/transport-ca.crt'
    require(ca.is_file() and digest(ca) == descriptor['tls']['ca_sha256'], 'DESCRIPTOR_TRANSPORT_CA_BYTES_MISMATCH')
    for relative in ('production/cms/tls/transport-ca.crt', 'production/data/tls/CAs/transport-ca.crt',
                     'production/electron/transport-ca.crt'):
        require((bundle / relative).is_file() and digest(bundle / relative) == digest(ca), 'ROLE_TRANSPORT_CA_BYTES_MISMATCH')
    fingerprints = configuration.get('certificateFingerprints', {})
    ca_fingerprint = run(['openssl', 'x509', '-in', ca, '-noout', '-fingerprint', '-sha256']).decode().strip().split('=', 1)[-1]
    require(isinstance(fingerprints.get('transportCa'), str) and
            fingerprints['transportCa'].casefold() == ca_fingerprint.casefold(), 'CONFIGURATION_CA_FINGERPRINT_MISMATCH')
    models, environments = {}, {}
    for role in ('backend', 'cms', 'media', 'data'):
        directory = bundle / 'production' / role
        environments[role] = read_env(directory / '.env.production')
        model = compose(directory)
        require(isinstance(model.get('services'), dict), 'RENDERED_COMPOSE_SERVICES_REQUIRED')
        models[role] = model['services']
    bindings = {'backend': ('api', 'BACKEND_BIND_ADDRESS', 'API_HOST_PORT', 3000),
                'cms': ('cms', 'CMS_BIND_ADDRESS', 'CMS_HTTPS_PORT', 443),
                'media': ('media', 'MEDIA_BIND_ADDRESS', 'MEDIA_CONTROL_PORT', int(values['MEDIA_CONTROL_PORT'])),
                'data': ('minio', 'DATA_BIND_ADDRESS', 'MINIO_HOST_PORT', 9000)}
    for role, (service, bind_key, port_key, target) in bindings.items():
        require(bind_key in values and service in models[role], 'CANONICAL_SERVICE_BINDING_REQUIRED')
        require(environments[role].get(bind_key) == values[bind_key] and
                environments[role].get(port_key) == values[port_key], 'MANIFEST_RENDERED_ENV_MISMATCH')
        port_mapping(models[role][service], values[bind_key], values[port_key], target)
    for role, needed in {'cms': ('CMS_PUBLIC_HOST', 'BACKEND_PRIVATE_HOST', 'API_HOST_PORT'),
                         'backend': ('BACKEND_PRIVATE_HOST', 'API_HOST_PORT', 'DATA_PRIVATE_HOST'),
                         'data': ('DATA_PRIVATE_HOST',),
                         'media': ('MEDIA_PRIVATE_HOST', 'MEDIA_CONTROL_PORT', 'MEDIA_SIGNAL_PORT',
                                   'BACKEND_PRIVATE_HOST', 'API_HOST_PORT')}.items():
        require(all(environments[role].get(key) == values.get(key) for key in needed),
                'MANIFEST_RENDERED_ENV_MISMATCH')
    api = models['backend']['api']
    require(all(api.get('environment', {}).get(key) == expected for key, expected in {
        'SERVER_TLS_ENABLED': 'true', 'TLS_CERT_PATH': '/app/certs/server.crt',
        'TLS_KEY_PATH': '/app/certs/server.key', 'NODE_EXTRA_CA_CERTS': '/app/certs/transport-ca.crt', 'PORT': '3000',
        'DATABASE_TLS_ENABLED': 'true', 'DATABASE_CA_CERT_PATH': '/app/certs/transport-ca.crt',
        'MINIO_USE_SSL': 'true', 'MINIO_INTERNAL_URL': service_origin('https', values['DATA_PRIVATE_HOST'], values['MINIO_HOST_PORT'])}.items()),
        'BACKEND_RENDERED_TLS_SETTINGS_MISMATCH')
    mount(api, bundle / 'production/backend/certs', '/run/darshan-input-certs')
    mount(models['cms']['cms'], bundle / 'production/cms/tls', '/etc/nginx/tls')
    minio = models['data']['minio']
    command = minio.get('command', [])
    require(isinstance(command, list) and command[:3] == ['server', '--certs-dir', '/certs'], 'MINIO_RENDERED_TLS_SETTINGS_MISMATCH')
    mount(minio, bundle / 'production/data/tls', '/certs')
    media = models['media']['media']
    media_expected = {'DARSHAN_MEDIA_TLS_CERT_FILE': '/private/media.crt', 'DARSHAN_MEDIA_TLS_KEY_FILE': '/private/media.key',
        'DARSHAN_MEDIA_BACKEND_CA_FILE': '/private/site-ca.crt',
        'DARSHAN_MEDIA_SIGNAL_URL': service_origin('wss', values['MEDIA_PRIVATE_HOST'], values['MEDIA_SIGNAL_PORT']),
        'DARSHAN_MEDIA_CONTROL_PORT': values['MEDIA_CONTROL_PORT'], 'DARSHAN_MEDIA_SIGNAL_PORT': values['MEDIA_SIGNAL_PORT']}
    require(all(media.get('environment', {}).get(key) == expected for key, expected in media_expected.items()),
            'MEDIA_RENDERED_TLS_SETTINGS_MISMATCH')
    mount(media, pathlib.Path('/etc/darshan/sites') / descriptor['site'] / 'live/media', '/private')
    port_mapping(media, values['MEDIA_BIND_ADDRESS'], values['MEDIA_SIGNAL_PORT'], values['MEDIA_SIGNAL_PORT'])
    nginx = nginx_tree((bundle / 'production/cms/nginx/default.conf').read_text())
    servers = [child for words, child in nginx if words == ('server',) and child is not None and
               any(directive[0] == 'listen' and 'ssl' in directive for directive, body in child if body is None)]
    require(len(servers) == 1, 'CANONICAL_CMS_TLS_SERVER_REQUIRED')
    server = servers[0]
    for key, expected in {'listen': ('443', 'ssl'), 'ssl_certificate': ('/etc/nginx/tls/tls.crt',),
                          'ssl_certificate_key': ('/etc/nginx/tls/tls.key',), 'ssl_protocols': ('TLSv1.2', 'TLSv1.3')}.items():
        only_directive(server, key, expected)
    proxy_names = {}
    for role, host_key, override_key, cert_path in (
            ('backend', 'BACKEND_PRIVATE_HOST', 'BACKEND_PROXY_TLS_NAME', 'production/backend/certs/server.crt'),
            ('minio', 'DATA_PRIVATE_HOST', 'DATA_PROXY_TLS_NAME', 'production/data/tls/public.crt')):
        name = values.get(override_key)
        if not name:
            try:
                ipaddress.ip_address(values[host_key])
                name = role + '.' + descriptor['site']
            except ValueError:
                name = values[host_key]
        require(isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]*', name) is not None,
                'CANONICAL_PROXY_TLS_NAME_REQUIRED')
        san = run(['openssl', 'x509', '-in', bundle / cert_path, '-noout', '-ext', 'subjectAltName'])
        require(b'DNS:' in san, 'PROXY_CERTIFICATE_DNS_SAN_REQUIRED')
        run(['openssl', 'verify', '-purpose', 'sslserver', '-verify_hostname', name, '-CAfile', ca,
             '-untrusted', bundle / cert_path, bundle / cert_path])
        proxy_names[role] = name
    for location, destination in (('/api/v1/', service_origin('https', values['BACKEND_PRIVATE_HOST'], values['API_HOST_PORT']) + '/api/v1/'),
                                  ('/socket.io/', service_origin('https', values['BACKEND_PRIVATE_HOST'], values['API_HOST_PORT']) + '/socket.io/')):
        blocks = [child for words, child in server if words == ('location', location)]
        require(len(blocks) == 1, 'CANONICAL_CMS_API_PROXY_REQUIRED')
        only_directive(blocks[0], 'proxy_pass', (destination,))
        only_directive(blocks[0], 'proxy_ssl_server_name', ('on',))
        only_directive(blocks[0], 'proxy_ssl_name', (proxy_names['backend'],))
        only_directive(blocks[0], 'proxy_ssl_verify', ('on',))
        only_directive(blocks[0], 'proxy_ssl_trusted_certificate', ('/etc/nginx/tls/transport-ca.crt',))
    object_blocks = [child for words, child in server if child is not None and
                     any(d == ('proxy_pass', service_origin('https', values['DATA_PRIVATE_HOST'], values['MINIO_HOST_PORT']))
                         for d, nested in child if nested is None)]
    require(len(object_blocks) == 1, 'CANONICAL_CMS_OBJECT_PROXY_REQUIRED')
    only_directive(object_blocks[0], 'proxy_ssl_server_name', ('on',))
    only_directive(object_blocks[0], 'proxy_ssl_name', (proxy_names['minio'],))
    only_directive(object_blocks[0], 'proxy_ssl_verify', ('on',))
    only_directive(object_blocks[0], 'proxy_ssl_trusted_certificate', ('/etc/nginx/tls/transport-ca.crt',))
    identities = {'cms': ('production/cms/tls/tls.crt', 'production/cms/tls/tls.key', 'CMS_PUBLIC_HOST', 'cms'),
                  'api': ('production/backend/certs/server.crt', 'production/backend/certs/server.key', 'BACKEND_PRIVATE_HOST', 'backend'),
                  'media': ('production/media/tls/media.crt', 'production/media/tls/media.key', 'MEDIA_PRIVATE_HOST', 'media'),
                  'object_store': ('production/data/tls/public.crt', 'production/data/tls/private.key', 'DATA_PRIVATE_HOST', 'minio')}
    for _, (cert, key, host, fingerprint) in identities.items():
        certificate(bundle / cert, bundle / key, ca, values[host], fingerprints.get(fingerprint))
    player = read_json(bundle / 'production/electron/config.windows.json')['player']
    expected_api = origin('https', values['BACKEND_PRIVATE_HOST'], values['API_HOST_PORT'])
    expected_ws = origin('wss', values['BACKEND_PRIVATE_HOST'], values['API_HOST_PORT'])
    for config in (player, windows_template['player'] if windows_template else player):
        require(config.get('backend', {}).get('baseUrl', '').rstrip('/') == descriptor['endpoints']['api'].rstrip('/') == expected_api and
                config.get('backend', {}).get('socketIoUrl', '').rstrip('/') == expected_ws and
                config.get('transportTls', {}).get('enabled') is True and
                config.get('transportTls', {}).get('strictCertificateValidation') is True,
                'PLAYER_RENDERED_ENDPOINT_OR_TLS_MISMATCH')
    cms = read_json(bundle / 'production/cms/www/config/app-config.json')['cms']
    expected_cms = origin('https', values['CMS_PUBLIC_HOST'], values['CMS_HTTPS_PORT'])
    require(cms.get('api', {}).get('baseUrl') == expected_cms and
            cms.get('realtime', {}).get('socketBaseUrl') == expected_cms, 'CMS_RENDERED_ENDPOINT_MISMATCH')
    role = read_json(bundle / 'production/media/role.json')
    require(role.get('site') == descriptor['site'] and role.get('release') == descriptor['release'] and
            role.get('control_url') == service_origin('https', values['MEDIA_PRIVATE_HOST'], values['MEDIA_CONTROL_PORT']) and
            role.get('witness_url') == service_origin('https', values['BACKEND_PRIVATE_HOST'], values['API_HOST_PORT']) + '/api/v1/internal/live-media-witness', 'MEDIA_RENDERED_ENDPOINT_MISMATCH')
    return {'schemaVersion': 1, 'family': 'canonical-direct-backend-v1', 'transportCaBytesSha256': digest(ca),
            'proxyTlsNames': proxy_names, 'endpointKeys': {name: {'host': host, 'port': port} for name, (_, host, port) in mappings.items()},
            'endpoints': {name: origin(scheme, values[host], values[port]) for name, (scheme, host, port) in mappings.items()}}

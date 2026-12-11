#!/usr/bin/env python3
"""Validate an exact, target-scoped offline prerequisite closure. Never installs or downloads."""
from __future__ import annotations
import hashlib
import json
import pathlib
import re


class ClosureError(ValueError):
    pass


def digest(path):
    h = hashlib.sha256()
    with pathlib.Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def safe_relative(value):
    if not isinstance(value, str) or not value or '\\' in value or ':' in value or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ClosureError('UNSAFE_RELATIVE_PATH')
    path = pathlib.PurePosixPath(value)
    parts = value.split('/')
    if path.is_absolute() or any(part in ('', '.', '..') or part.rstrip(' .') != part or
            re.search(r'[<>|?*]', part) or re.fullmatch(r'(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?', part)
            for part in parts):
        raise ClosureError('UNSAFE_RELATIVE_PATH')
    return path


def regular(path):
    path = pathlib.Path(path)
    # Reject links in ancestors as well as the final file; Path.resolve alone hides them.
    if any(p.is_symlink() for p in (path, *path.parents)) or not path.is_file():
        raise ClosureError('REGULAR_FILE_REQUIRED')
    return path


def read_object(path):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ClosureError('DUPLICATE_OFFLINE_JSON_KEY')
            result[key] = value
        return result
    def nonfinite(_):
        raise ClosureError('NONFINITE_OFFLINE_JSON_NUMBER')
    path = regular(path)
    if path.stat().st_size > 16 * 1024 * 1024:
        raise ClosureError('OFFLINE_STRUCTURED_INPUT_SIZE_LIMIT')
    value = json.loads(path.read_text(), object_pairs_hook=unique, parse_constant=nonfinite)
    if not isinstance(value, dict):
        raise ClosureError('OFFLINE_JSON_OBJECT_REQUIRED')
    return value


LINUX_CAPABILITIES = {'bash', 'python3', 'openssl', 'coreutils', 'tar', 'jq',
                      'docker-engine', 'docker-compose-plugin', 'iproute2', 'systemd', 'curl',
                      'util-linux', 'libc-runtime', 'sed', 'awk', 'grep', 'findutils', 'gzip'}
WINDOWS_CAPABILITIES = {'dotnet-framework'}


def validate_closure(manifest, base, qualified_targets):
    """Return copied payloads only after full exact version/arch and dependency validation.

    Installed inventory and native package dependency metadata are independently attested
    by the signed offline-closure gate. No package manager or shell is invoked here.
    """
    if not isinstance(manifest, dict) or type(manifest.get('schemaVersion')) is not int or manifest.get('schemaVersion') != 1 or manifest.get('kind') != 'darshan.offline-prerequisites.v1':
        raise ClosureError('OFFLINE_SCHEMA_UNSUPPORTED')
    if manifest.get('networkPolicy') != 'deny' or manifest.get('automaticDowngrade') is not False:
        raise ClosureError('OFFLINE_NETWORK_OR_DOWNGRADE_POLICY')
    targets = manifest.get('targets')
    if not isinstance(targets, list) or not targets:
        raise ClosureError('OFFLINE_TARGETS_REQUIRED')
    seen, payloads, roles = set(), {}, set()
    for target in targets:
        if not isinstance(target, dict):
            raise ClosureError('OFFLINE_TARGET_OBJECT_REQUIRED')
        tid = target.get('id')
        if not isinstance(tid, str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,128}', tid) or tid in seen:
            raise ClosureError('DUPLICATE_OR_INVALID_TARGET')
        seen.add(tid)
        platform = target.get('platform', {})
        if not isinstance(platform, dict) or set(platform) != {'os', 'version', 'architecture'} or not all(isinstance(v, str) and v for v in platform.values()):
            raise ClosureError('EXACT_OS_VERSION_ARCH_REQUIRED')
        if platform['os'] not in ('ubuntu', 'windows') or platform['architecture'] not in ('amd64', 'arm64', 'x64'):
            raise ClosureError('UNSUPPORTED_OFFLINE_PLATFORM')
        if platform['os'] == 'windows' and platform['architecture'] != 'x64':
            raise ClosureError('UNSUPPORTED_WINDOWS_ARCH')
        if platform['os'] == 'ubuntu' and platform['architecture'] not in ('amd64', 'arm64'):
            raise ClosureError('UNSUPPORTED_UBUNTU_ARCH')
        target_roles = target.get('roles')
        if not isinstance(target_roles, list) or not target_roles or not all(isinstance(role, str) for role in target_roles) or len(target_roles) != len(set(target_roles)):
            raise ClosureError('TARGET_ROLES_REQUIRED')
        if not set(target_roles) <= {'data', 'valkey', 'backend', 'cms', 'observability', 'media', 'recovery', 'player'}:
            raise ClosureError('UNKNOWN_TARGET_ROLE')
        if ('player' in target_roles) != (platform['os'] == 'windows'):
            raise ClosureError('TARGET_OS_ROLE_MISMATCH')
        roles.update(target_roles)
        attested = qualified_targets.get(tid)
        if attested != {'platform': platform, 'roles': target_roles,
                        'inventorySha256': target.get('inventorySha256')}:
            raise ClosureError('TARGET_QUALIFICATION_MISMATCH')
        if not re.fullmatch(r'[a-f0-9]{64}', target.get('inventorySha256', '')):
            raise ClosureError('TARGET_INVENTORY_HASH_REQUIRED')
        inventory_path = regular(pathlib.Path(base) / safe_relative(target.get('inventoryPath')))
        if digest(inventory_path) != target['inventorySha256']:
            raise ClosureError('TARGET_INVENTORY_BYTES_MISMATCH')
        installed = read_object(inventory_path)
        if installed.get('platform') != platform or not isinstance(installed.get('packages'), dict):
            raise ClosureError('TARGET_INVENTORY_PLATFORM_MISMATCH')
        payloads[str(inventory_path)] = {'path': inventory_path, 'relative': target['inventoryPath'],
            'sha256': target['inventorySha256'], 'target': tid, 'requirement': 'target-inventory',
            'metadataSha256': target['inventorySha256']}
        requirements = target.get('requirements')
        if not isinstance(requirements, list) or not requirements:
            raise ClosureError('OFFLINE_REQUIREMENTS_REQUIRED')
        by_id = {}
        for req in requirements:
            if not isinstance(req, dict):
                raise ClosureError('OFFLINE_REQUIREMENT_OBJECT_REQUIRED')
            rid = req.get('id')
            if not isinstance(rid, str) or not re.fullmatch(r'[A-Za-z0-9.+_-]{1,128}', rid) or rid in by_id:
                raise ClosureError('DUPLICATE_OR_INVALID_REQUIREMENT')
            if not isinstance(req.get('version'), str) or not req['version'] or any(c in req['version'] for c in '*<>|'):
                raise ClosureError('EXACT_PREREQUISITE_VERSION_REQUIRED')
            if req.get('architecture') not in (platform['architecture'], 'all'):
                raise ClosureError('PREREQUISITE_ARCH_MISMATCH')
            if req.get('platform') != platform:
                raise ClosureError('PREREQUISITE_OS_VERSION_MISMATCH')
            if not isinstance(req.get('dependencies'), list):
                raise ClosureError('EXPLICIT_DEPENDENCY_CLOSURE_REQUIRED')
            provider = req.get('provider', {})
            if not isinstance(provider, dict):
                raise ClosureError('OFFLINE_PROVIDER_OBJECT_REQUIRED')
            installed_entry = installed['packages'].get(rid)
            if rid == 'docker-engine' and installed_entry and installed_entry.get('version') != req['version']:
                raise ClosureError('EXISTING_DOCKER_ENGINE_VERSION_CHANGE_BLOCKED')
            if provider.get('kind') == 'available':
                if installed_entry != {'version': req['version'], 'architecture': req['architecture']}:
                    raise ClosureError('INSTALLED_INVENTORY_REQUIREMENT_MISMATCH')
                if provider.get('inventorySha256') != target['inventorySha256'] or provider.get('installedVersion') != req['version']:
                    raise ClosureError('INSTALLED_VERSION_NOT_EXACT')
                if set(provider) != {'kind', 'inventorySha256', 'installedVersion'}:
                    raise ClosureError('INSTALLED_PROVIDER_UNEXPECTED_FIELD')
            elif provider.get('kind') == 'offline':
                if set(provider) != {'kind', 'path', 'sha256', 'format', 'metadataPath', 'metadataSha256'}:
                    raise ClosureError('OFFLINE_PROVIDER_FIELDS_REQUIRED')
                path = regular(pathlib.Path(base) / safe_relative(provider.get('path')))
                if digest(path) != provider.get('sha256'):
                    raise ClosureError('OFFLINE_PAYLOAD_CHECKSUM_MISMATCH')
                if not re.fullmatch(r'[a-f0-9]{64}', provider.get('metadataSha256', '')):
                    raise ClosureError('NATIVE_PACKAGE_METADATA_PROOF_REQUIRED')
                metadata = regular(pathlib.Path(base) / safe_relative(provider.get('metadataPath')))
                if digest(metadata) != provider['metadataSha256']:
                    raise ClosureError('NATIVE_PACKAGE_METADATA_CHECKSUM_MISMATCH')
                expected_metadata = {key: req[key] for key in ('id', 'version', 'architecture', 'platform', 'dependencies')}
                if read_object(metadata) != expected_metadata:
                    raise ClosureError('NATIVE_PACKAGE_METADATA_MISMATCH')
                payloads[str(metadata)] = {'path': metadata, 'relative': provider['metadataPath'],
                    'sha256': provider['metadataSha256'], 'target': tid,
                    'requirement': rid + '-metadata', 'metadataSha256': provider['metadataSha256']}
                formats = {'ubuntu': ('deb',), 'windows': ('msi', 'exe')}
                if provider.get('format') not in formats[platform['os']] or path.suffix.lower() != '.' + provider['format']:
                    raise ClosureError('OFFLINE_PACKAGE_FORMAT_MISMATCH')
                payloads[str(path)] = {'path': path, 'relative': provider['path'], 'sha256': provider['sha256'], 'target': tid,
                                       'requirement': rid, 'metadataSha256': provider['metadataSha256']}
            else:
                raise ClosureError('EXACT_AVAILABLE_OR_OFFLINE_PROVIDER_REQUIRED')
            by_id[rid] = req
        required = LINUX_CAPABILITIES if platform['os'] == 'ubuntu' else WINDOWS_CAPABILITIES
        if not required <= set(by_id):
            raise ClosureError('MISSING_REQUIRED_PLATFORM_CAPABILITY')
        for req in requirements:
            deps = req['dependencies']
            if not all(isinstance(dep, dict) and isinstance(dep.get('id'), str) for dep in deps):
                raise ClosureError('OFFLINE_DEPENDENCY_OBJECT_REQUIRED')
            if len({dep.get('id') for dep in deps}) != len(deps):
                raise ClosureError('DUPLICATE_DEPENDENCY')
            for dep in deps:
                other = by_id.get(dep.get('id'))
                if not other or set(dep) != {'id', 'version'} or other['version'] != dep['version']:
                    raise ClosureError('OFFLINE_DEPENDENCY_CLOSURE_INCOMPLETE')
    if seen != set(qualified_targets):
        raise ClosureError('OFFLINE_TARGET_SET_MISMATCH')
    if roles != {'data', 'valkey', 'backend', 'cms', 'observability', 'media', 'recovery', 'player'}:
        raise ClosureError('ALL_SIX_ROLES_RECOVERY_AND_WINDOWS_REQUIRED')
    return list(payloads.values())

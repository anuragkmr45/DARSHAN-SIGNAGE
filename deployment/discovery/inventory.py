"""Adapt the existing single-VM collector and corroborate its blind spots.

Directory/marker absence alone never proves an empty host. In particular all
named volumes, including unmounted ones, and all users of target volumes count.
No environment values, credentials, SQL, or runtime mutations are performed.
"""
import contextlib
import datetime
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess

from deployment.contract.site import ContractError, SHA256, canonical_sha256, load_json, validate_site_descriptor

ROLES = ('data', 'valkey', 'backend', 'cms', 'media', 'observability')
COVERAGE = ('collector', 'volumes', 'volume_users', 'units', 'paths', 'journals', 'host', 'trust')
TERMINAL_REPLACEMENT_PHASES = ('COMMITTED', 'ORIGINAL_RESTORED', 'EXECUTION_COMPLETE', 'EXECUTION_RECOVERED')


def _protected(record):
    try:
        return (not record.get('linked') and not record.get('error') and record['uid'] == 0 and
                not int(record['mode'], 8) & 0o022 and record.get('nlink', 1) == 1)
    except (KeyError, TypeError, ValueError):
        return False


def normalize_inventory(raw, supplemental, descriptor):
    """Pure classification of observations; malformed/incomplete data fails closed.

    A future qualified read-only database/legacy adapter can supply independently
    observed database and remote-Backend facts. The generic collector explicitly
    leaves these unverified rather than inventing schema or ownership evidence.
    """
    descriptor = validate_site_descriptor(descriptor)
    errors = []
    raw = raw if isinstance(raw, dict) else {}
    supplemental = supplemental if isinstance(supplemental, dict) else {}
    coverage = supplemental.get('coverage', {})
    complete = isinstance(coverage, dict) and all(coverage.get(key) is True for key in COVERAGE)
    if not complete:
        errors.append('INCOMPLETE_DISCOVERY_COVERAGE')
    errors.extend(supplemental.get('errors', []) if isinstance(supplemental.get('errors', []), list) else ['INVALID_DISCOVERY_ERRORS'])
    if raw.get('inspection_errors'):
        errors.append('COLLECTOR_INSPECTION_ERRORS')
    collections = {}
    for name in ('installed_sites', 'containers', 'release_directories'):
        values = raw.get(name)
        if not isinstance(values, list) or not all(isinstance(item, dict) for item in values):
            errors.append('INVALID_' + name.upper())
            values = []
        collections[name] = values
    volumes = supplemental.get('volumes', [])
    journals = supplemental.get('journals', [])
    if not isinstance(volumes, list) or not all(isinstance(v, dict) and isinstance(v.get('name'), str) for v in volumes):
        errors.append('INVALID_VOLUME_INVENTORY')
        volumes = []
    if len({v['name'] for v in volumes}) != len(volumes):
        errors.append('DUPLICATE_VOLUME_IDENTITY')
    if not isinstance(journals, list) or not all(isinstance(j, dict) for j in journals):
        errors.append('INVALID_JOURNAL_INVENTORY')
        journals = []
    site = descriptor['site']
    projects = {f'darshan-{site}-{role}' for role in ROLES}
    containers = collections['containers']
    if any(not isinstance(c.get('project'), str) for c in containers):
        errors.append('INVALID_CONTAINER_OWNERSHIP')
        containers = [c for c in containers if isinstance(c.get('project'), str)]
    owned = [c for c in containers if c.get('project') in projects]
    unrelated = [c for c in containers if c.get('project') not in projects]
    expected_volumes = set(descriptor['volumes'])
    present = sorted(v['name'] for v in volumes if v['name'] in expected_volumes)
    suspicious_volumes = [v['name'] for v in volumes if 'darshan' in v['name'].lower() and v['name'] not in expected_volumes]
    volume_users = supplemental.get('volume_users', [])
    if not isinstance(volume_users, list) or not all(isinstance(user, dict) for user in volume_users):
        errors.append('INVALID_VOLUME_USERS')
        volume_users = []
    if any(not isinstance(user.get('volume'), str) or
           (user.get('project') is not None and not isinstance(user.get('project'), str)) for user in volume_users):
        errors.append('INVALID_VOLUME_USER_OWNERSHIP')
        volume_users = [user for user in volume_users if isinstance(user.get('volume'), str) and
                        (user.get('project') is None or isinstance(user.get('project'), str))]
    if any(user.get('volume') in expected_volumes and user.get('project') not in projects for user in volume_users):
        errors.append('TARGET_VOLUME_USED_BY_UNOWNED_CONTAINER')
    mounted = sorted({user.get('volume') for user in volume_users if user.get('volume') in expected_volumes})
    markers, models, installed_files = [], [], []
    for record in collections['installed_sites']:
        files = record.get('files')
        if not isinstance(files, list) or not all(isinstance(f, dict) for f in files):
            errors.append('INVALID_INSTALLED_FILES')
            continue
        installed_files.extend(files)
        for file in files:
            if file.get('parse_error') or file.get('error') or file.get('linked'):
                errors.append('UNSAFE_INSTALLED_FILE')
            if file.get('path') == f'/var/lib/darshan/single-vm/{site}/release':
                markers.append(file.get('release'))
            if file.get('path') == f'/opt/darshan/single-vm/{site}/SINGLE_VM.json':
                models.append(file.get('model'))
    coherent = (len(markers) == len(models) == 1 and isinstance(models[0], dict) and
                isinstance(markers[0], str) and models[0].get('site') == site and
                models[0].get('release') == markers[0] and models[0].get('volumes') == descriptor['volumes'])
    model = models[0] if coherent else None
    database = supplemental.get('database', {})
    authority = supplemental.get('authority', {})
    units = supplemental.get('units', {})
    paths = supplemental.get('paths', [])
    for name, value in (('database', database), ('authority', authority), ('units', units)):
        if not isinstance(value, dict):
            errors.append('INVALID_' + name.upper() + '_OBSERVATION')
    database = database if isinstance(database, dict) else {}
    authority = authority if isinstance(authority, dict) else {}
    units = units if isinstance(units, dict) else {}
    if not isinstance(paths, list):
        errors.append('INVALID_PATH_OBSERVATION')
        paths = ['invalid']
    host_matches = supplemental.get('host_matches') is True
    if not host_matches:
        errors.append('LOCAL_HOST_NOT_BOUND_TO_SITE')
    installed_trust = supplemental.get('installed_trust')
    if not isinstance(installed_trust, dict) or installed_trust.get('state') not in ('absent', 'present'):
        errors.append('INSTALLED_TRUST_OBSERVATION_REQUIRED')
        installed_trust = {'state': 'unverified'}
    elif installed_trust['state'] == 'present':
        pin = installed_trust.get('fingerprint_sha256')
        if (installed_trust.get('protected') is not True or not isinstance(pin, str) or not SHA256.fullmatch(pin)):
            errors.append('PROTECTED_INSTALLED_TRUST_FINGERPRINT_REQUIRED')
    elif installed_trust.get('fingerprint_sha256') is not None:
        errors.append('INCONSISTENT_INSTALLED_TRUST_OBSERVATION')
    interrupted = [j for j in journals if j.get('phase') not in TERMINAL_REPLACEMENT_PHASES]
    if any(j.get('checksum_verified') is not True or j.get('ownership_verified') is not True or
           j.get('site') != site for j in journals):
        errors.append('UNVERIFIED_OR_FOREIGN_JOURNAL')
    if any(not isinstance(j.get('transaction_id'), str) for j in journals):
        errors.append('INVALID_TRANSACTION_IDENTITY')
    elif len({j.get('transaction_id') for j in journals}) != len(journals):
        errors.append('DUPLICATE_TRANSACTION_IDENTITY')
    managed = (coherent and len(owned) > 0 and not unrelated and
               {c.get('project') for c in owned} == projects and
               all(c.get('working_dir') == f"/opt/darshan/{markers[0]}/{c['project'].removeprefix('darshan-' + site + '-')}"
                   and isinstance(c.get('config_files'), str) and c['config_files'].startswith(c['working_dir'] + '/') for c in owned) and
               set(present) == expected_volumes and set(mounted) == expected_volumes and
               all(_protected(f) for f in installed_files) and
               supplemental.get('ownership_verified') is True and
               database.get('state') == 'present' and database.get('storage_ownership_verified') is True and
               authority.get('state') == 'present' and authority.get('binding_verified') is True and
               units.get('binding_verified') is True)
    legacy = supplemental.get('legacy_cms', {})
    legacy = legacy if isinstance(legacy, dict) else {}
    legacy_matches = (not owned and not collections['installed_sites'] and not present and
                      bool(unrelated) and {c.get('project') for c in unrelated} == {'darshan-pxe-drdo-cms'} and
                      all(c.get('service') in ('cms', 'node-exporter', 'nginx-exporter', 'metrics-gateway') and
                          isinstance(c.get('mounts'), list) and c.get('working_dir') and c.get('config_files') and
                          re.fullmatch(r'sha256:[a-f0-9]{64}', str(c.get('image_id', ''))) for c in unrelated) and
                      legacy.get('cohort_verified') is True and legacy.get('remote_backend_verified') is True)
    empty = (not collections['installed_sites'] and not containers and not collections['release_directories'] and
             not present and not suspicious_volumes and not paths and not journals and
             database.get('state') == 'absent' and authority.get('state') == 'absent' and
             units.get('state') == 'absent')
    if interrupted:
        classification = 'INTERRUPTED'
    elif not errors and empty:
        classification = 'EMPTY'
    elif not errors and managed:
        classification = 'MANAGED'
    elif not errors and legacy_matches:
        classification = 'LEGACY_CMS'
    else:
        classification = 'UNMANAGED_INCONSISTENT'
        if not errors:
            errors.append('PRIOR_STATE_REQUIRES_CORROBORATION')
    return {
        'schema_version': 1, 'scope': 'READ_ONLY_DISCOVERY', 'site': site,
        'environment': descriptor['environment'], 'descriptor_sha256': canonical_sha256(descriptor),
        'observed_utc': raw.get('utc'), 'classification': classification,
        'coverage_complete': complete, 'host_matches': host_matches,
        'blockers': list(dict.fromkeys(str(error) for error in errors)),
        'installed_release': markers[0] if coherent else None,
        'installed_model': model, 'database': database, 'authority': authority,
        'installed_trust': {key: installed_trust[key] for key in
                            ('state', 'fingerprint_sha256', 'protected', 'source') if key in installed_trust},
        'volumes_present': present, 'volumes_mounted': mounted,
        'volumes_unmounted': sorted(set(present) - set(mounted)),
        'suspicious_volumes': sorted(suspicious_volumes), 'journals': journals,
        'legacy_cms': legacy, 'runtime_environment': 'qa' if descriptor['environment'] == 'qa' else 'production',
        'copied_directories_are_installation_proof': False,
        'target_operations_performed': False,
    }


def collect_inventory(descriptor, *, trust_anchor_path=None, trust_anchor_sha256=None):
    """Run the existing collector plus bounded read-only corroboration probes."""
    descriptor = validate_site_descriptor(descriptor)
    source = Path(__file__).resolve().parents[2] / 'scripts/single-vm/inspect-single-vm.py'
    spec = importlib.util.spec_from_file_location('darshan_existing_inspector', source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    capture = io.StringIO()
    try:
        with contextlib.redirect_stdout(capture):
            module.main()
        raw = load_json(capture.getvalue())
        if not isinstance(raw, dict):
            raise ContractError('INVALID_EXISTING_COLLECTOR_OUTPUT')
    except (OSError, ContractError, ValueError, TypeError):
        # An unreadable installation root is evidence of an incomplete read,
        # never evidence that no installation/data/authority exists there.
        raw = {'schema_version': 1, 'utc': None, 'installed_sites': [], 'containers': [],
               'release_directories': [], 'inspection_errors': [{'reason': 'EXISTING_COLLECTOR_UNREADABLE_OR_INVALID'}]}
    extra = {'coverage': {key: False for key in COVERAGE}, 'errors': [], 'volumes': [],
             'volume_users': [], 'journals': [], 'paths': [], 'ownership_verified': False,
             'database': {'state': 'unknown'}, 'authority': {'state': 'unknown'},
             'units': {'state': 'unknown'}, 'host_matches': False, 'installed_trust': {'state': 'unverified'}}
    extra['coverage']['collector'] = not bool(raw.get('inspection_errors'))
    def command(args):
        value = module.command(args)
        if value.get('exit') != 0 or value.get('truncated'):
            raise ContractError('CORROBORATION_COMMAND_FAILED')
        return value.get('stdout', '')
    def probe(name, callback):
        try:
            callback()
            extra['coverage'][name] = True
        except (ContractError, ValueError, OSError, TypeError, KeyError):
            extra['errors'].append('CORROBORATION_FAILED_' + name.upper())
    def volumes():
        for name in command(['docker', 'volume', 'ls', '-q']).splitlines():
            if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,255}', name):
                raise ContractError('INVALID_VOLUME_NAME')
            record = load_json(command(['docker', 'volume', 'inspect', name]))
            if not isinstance(record, list) or len(record) != 1:
                raise ContractError('INVALID_VOLUME_INSPECTION')
            value = record[0]
            extra['volumes'].append({'name': value['Name'], 'driver': value.get('Driver'),
                'mountpoint': value.get('Mountpoint'), 'options_sha256': canonical_sha256(value.get('Options'))})
    probe('volumes', volumes)
    def users():
        for cid in command(['docker', 'ps', '-aq']).splitlines():
            if not re.fullmatch(r'[a-f0-9]{12,64}', cid):
                raise ContractError('INVALID_CONTAINER_ID')
            fmt = '{"project":{{json (index .Config.Labels "com.docker.compose.project")}},"mounts":{{json .Mounts}}}'
            value = load_json(command(['docker', 'inspect', '--format', fmt, cid]))
            for mount in value['mounts']:
                if mount.get('Type') == 'volume':
                    extra['volume_users'].append({'volume': mount.get('Name'), 'container_id': cid, 'project': value['project']})
    probe('volume_users', users)
    def units():
        output = command(['systemctl', 'list-unit-files', '--no-legend', '--no-pager', 'darshan*', 'postgres*'])
        extra['units'] = {'state': 'present' if output.strip() else 'absent', 'binding_verified': False,
                          'names': [line.split()[0] for line in output.splitlines() if line.split()]}
    probe('units', units)
    def paths():
        for root in ('/var/lib/darshan/single-vm', '/opt/darshan', '/opt/darshan/single-vm', '/etc/darshan/sites', '/var/lib/postgresql'):
            path = Path(root)
            if path.is_symlink() or (path.exists() and (not path.is_dir() or any(path.iterdir()))):
                extra['paths'].append(root)
        site_authority = Path('/etc/darshan/sites') / descriptor['site']
        extra['authority'] = {'state': 'present' if site_authority.exists() or site_authority.is_symlink() else 'absent', 'binding_verified': False}
    probe('paths', paths)
    def journals():
        base=Path('/var/lib/darshan/single-vm')/descriptor['site']
        roots=[base/'replacement-transactions',base/'lifecycle-transactions']
        for root in roots:
            if any(path.is_symlink() for path in (root,*root.parents)):raise ContractError('LINKED_JOURNAL_ROOT')
        for path in sorted(p for root in roots if root.exists() for p in root.glob('*/journal.json')):
            info = path.lstat()
            protected = (stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o077 and
                         info.st_nlink == 1 and not any(p.is_symlink() for p in (path, *path.parents)))
            if not protected or info.st_size > 1024 * 1024:
                raise ContractError('UNPROTECTED_EXISTING_JOURNAL')
            journal_bytes = path.read_bytes()
            record = load_json(journal_bytes)
            checksum = record.pop('sha256', None)
            identity = record.get('identity', {})
            package_verified=False
            if record.get('schema_version')==2 and canonical_sha256(record)==checksum:
                try:
                    from deployment.contract.trust import verify_inputs
                    anchor='/etc/darshan/trust/release-signing.pem'
                    if not Path(anchor).exists():
                        if record['original_key_sha256']!=trust_anchor_sha256:raise ContractError('ORIGINAL_INITIAL_TRUST_NOT_APPROVED')
                        anchor=trust_anchor_path
                    old_descriptor,_=verify_inputs(record['original_package'],'site/descriptor.json',record['original_manifest_sha256'],
                        anchor,record['original_key_sha256'])
                    package_verified=all(old_descriptor.get(k)==descriptor[k] for k in ('site','environment','release'))
                except (ContractError,KeyError,OSError,TypeError):pass
            extra['journals'].append({'transaction_id': identity.get('transaction_id'), 'site': identity.get('site'),
                'phase': record.get('phase'), 'identity': identity, 'ownership_verified': protected,
                'checksum_verified': canonical_sha256(record) == checksum,
                'journal_sha256': hashlib.sha256(journal_bytes).hexdigest(),
                'environment':record.get('environment'),'operation':record.get('operation'),
                'original_package_verified':package_verified,'original_manifest_sha256':record.get('original_manifest_sha256')})
    probe('journals', journals)
    def host():
        values = load_json(command(['ip', '-j', 'address']))
        observed = {item.get('local') for interface in values for item in interface.get('addr_info', [])}
        hostname = raw.get('hostname', {})
        if isinstance(hostname, dict) and hostname.get('exit') == 0 and isinstance(hostname.get('stdout'), str):
            observed.add(hostname['stdout'].strip().lower())
        expected = {address for item in descriptor['hosts'] if item['platform'] == 'linux' for address in item['addresses']}
        extra['host_matches'] = bool(observed.intersection(expected))
    probe('host', host)
    def public_file(path):
        if any(parent.is_symlink() for parent in (path, *path.parents)):
            raise ContractError('LINKED_INSTALLED_INPUT')
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            if not (stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022 and
                    info.st_nlink == 1 and info.st_size <= 1024 * 1024):
                raise ContractError('UNPROTECTED_INSTALLED_INPUT')
            with os.fdopen(os.dup(fd), 'rb') as stream:
                value = stream.read(1024 * 1024 + 1)
            if len(value) > 1024 * 1024:
                raise ContractError('INSTALLED_INPUT_TOO_LARGE')
            return value
        finally:
            os.close(fd)
    def installed_trust():
        path = Path('/etc/darshan/trust/release-signing.pem')
        try:
            path.lstat()
        except FileNotFoundError:
            extra['installed_trust'] = {'state': 'absent', 'source': 'INSTALLED_RELEASE_TRUST_PATH'}
            return
        # Hash the DER public key from a protected byte snapshot. PEM encoding
        # differences are immaterial; a concurrent path replacement cannot make
        # the verifier inspect bytes other than the snapshot already checked.
        public = public_file(path)
        try:
            verified = subprocess.run(['openssl', 'pkey', '-pubin', '-outform', 'DER'],
                input=public, capture_output=True, timeout=30)
        except (OSError, subprocess.TimeoutExpired):
            raise ContractError('INSTALLED_TRUST_VERIFIER_UNAVAILABLE') from None
        if verified.returncode != 0 or not verified.stdout:
            raise ContractError('INSTALLED_RELEASE_TRUST_INVALID')
        extra['installed_trust'] = {'state': 'present', 'protected': True,
            'fingerprint_sha256': hashlib.sha256(verified.stdout).hexdigest(),
            'source': 'PROTECTED_INSTALLED_RELEASE_KEY'}
    probe('trust', installed_trust)
    # Corroborate installation ownership without querying credentials or claiming
    # the actual SQL catalog/schema/ledger has passed a qualified DB check.
    site = descriptor['site']
    installed_model = Path('/opt/darshan/single-vm') / site / 'SINGLE_VM.json'
    if any(f.get('path') == str(installed_model) for record in raw.get('installed_sites', []) for f in record.get('files', [])):
        try:
            actual_model = load_json(public_file(installed_model))
            keys = ('schema_version', 'site', 'environment', 'release', 'source_commit', 'packager_commit',
                    'address', 'volumes', 'installation_scope', 'compatibility')
            for record in raw['installed_sites']:
                for file in record['files']:
                    if file.get('path') == str(installed_model):
                        file['model'] = {key: actual_model.get(key) for key in keys}
            marker = Path('/var/lib/darshan/single-vm') / site / 'release'
            marker_value = public_file(marker).decode('utf-8').strip()
            files = [f for record in raw['installed_sites'] for f in record.get('files', [])]
            extra['ownership_verified'] = (actual_model.get('site') == site and actual_model.get('release') == marker_value and
                                           all(_protected(file) for file in files))
            ordinary_record = load_json(public_file(Path('/var/lib/darshan/single-vm') / site / 'ordinary-authority.json'))
            ordinary_host = load_json(public_file(Path('/etc/darshan/sites') / site / 'ordinary-authority/ordinary-witness.json'))
            extra['authority'] = {'state': 'present', 'binding_verified': ordinary_record == ordinary_host and
                isinstance(ordinary_host, dict) and ordinary_host.get('deployment_id') == site,
                'scope': 'ORDINARY_AUTHORITY_ONLY; LIVE_AUTHORITY_ACCEPTANCE_PENDING'}
            unit = Path('/etc/systemd/system') / ('darshan-single-vm-' + site + '.service')
            unit_text = public_file(unit).decode('utf-8')
            directives = [line.strip() for line in unit_text.splitlines() if line.strip().startswith(('ExecStart=', 'ExecStop='))]
            expected = [f'ExecStart=/opt/darshan/single-vm/{site}/manage-single-vm.sh start',
                        f'ExecStop=/opt/darshan/single-vm/{site}/manage-single-vm.sh stop']
            effective = command(['systemctl', 'show', unit.name, '-p', 'FragmentPath', '-p', 'DropInPaths'])
            properties = dict(line.split('=', 1) for line in effective.splitlines() if '=' in line)
            extra['units']['binding_verified'] = (sorted(directives) == sorted(expected) and
                properties.get('FragmentPath') == str(unit) and properties.get('DropInPaths') == '')
            storage = [c for c in raw['containers'] if c.get('project') == f'darshan-{site}-data' and c.get('service') == 'postgres']
            storage_bound = len(storage) == 1 and any(m.get('Type') == 'volume' and m.get('Name') in descriptor['volumes']
                for m in storage[0].get('mounts', [])) and extra['ownership_verified']
            if storage_bound:
                extra['database'] = {'state': 'present', 'storage_ownership_verified': True,
                    'ownership_verified': False, 'catalog_verified': False,
                    'source': 'OWNED_POSTGRES_STORAGE; SQL_IDENTITY_SCHEMA_AND_LEDGER_NOT_QUERIED'}
        except (ContractError, ValueError, OSError, TypeError, KeyError):
            extra['errors'].append('INSTALLED_STATE_CORROBORATION_INCOMPLETE')
    # Absence is corroborated by the complete volume/container/unit/path scans.
    # Existing storage needs a qualified DB adapter; container existence cannot
    # claim its database identity, schema, ledger, or ownership was verified.
    if all(extra['coverage'].values()) and not raw.get('containers') and not raw.get('installed_sites') and not extra['paths'] and not extra['units'].get('names') and not any(v['name'] in descriptor['volumes'] or 'darshan' in v['name'].lower() for v in extra['volumes']):
        extra['database'] = {'state': 'absent', 'source': 'CORROBORATED_LOCAL_STORAGE_ABSENCE'}
    return normalize_inventory(raw, extra, descriptor)

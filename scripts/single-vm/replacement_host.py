#!/usr/bin/env python3
"""Fixed staging host admission for signed same-site replacement packages.

There is deliberately no public apply command here. The transaction controller
owns lifecycle admission. Unsupported or missing proof is a refusal, never PASS.
"""
from contextlib import contextmanager
import fcntl
import datetime
import hashlib
import ipaddress
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import uuid
from urllib.parse import urlsplit, urlunsplit
sys.path.insert(0, str(Path(__file__).resolve().parent))
from preservation import VERSION as PRESERVATION_VERSION, canonical_preservation, require_same, PreservationRefused, volume_identity
from database_fingerprint import SQL as DATABASE_FINGERPRINT_SQL, validate_and_fingerprint

SITE = 'pxe-drdo-single'
R2_TRANSACTION = 'replacement-20261211-f3ceb27-r2'
R2_STATE = Path('/var/lib/darshan/single-vm') / SITE / 'replacement-transactions' / R2_TRANSACTION
ADDRESS = '192.168.128.74'
HOSTNAME = 'darshan-cms'
OLD_RELEASE = '2026-12-02-3e8604b-single-vm'
UNIT = 'darshan-single-vm-' + SITE + '.service'
MANAGER = '/opt/darshan/single-vm/' + SITE + '/manage-single-vm.sh'
FENCE = '/var/lib/darshan/single-vm/' + SITE + '/update-maintenance.json'
UNIT_FILE = Path('/etc/systemd/system') / UNIT
ROLES = ('data', 'valkey', 'backend', 'cms', 'media', 'observability')


class HostRefused(Exception):
    pass


def require(value, reason):
    if not value:
        raise HostRefused(reason)


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(file))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def read(path, *, private=False, owner=0, maximum=4 * 1024 * 1024):
    path = Path(path).absolute()
    for parent in (path, *path.parents):
        require(not parent.is_symlink(), 'LINKED_HOST_INPUT')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == owner and info.st_nlink == 1 and
                not info.st_mode & (0o077 if private else 0o022) and info.st_size <= maximum,
                'UNSAFE_HOST_INPUT:path=' + str(path) + ':uid=' + str(info.st_uid) +
                ':mode=' + format(stat.S_IMODE(info.st_mode), '04o') + ':links=' + str(info.st_nlink) +
                ':required=' + ('owner-only-no-group-or-other-access' if private else 'owner-bound-no-group-or-other-write'))
        with os.fdopen(os.dup(fd), 'rb') as stream:
            value = stream.read(maximum + 1)
        require(len(value) <= maximum, 'HOST_INPUT_TOO_LARGE')
        return value
    finally:
        os.close(fd)


def read_runtime_secret(path):
    """Canonical root:docker 0640 input; captured transaction state stays 0600."""
    import grp
    path = Path(path)
    info = path.stat(follow_symlinks=False)
    require(stat.S_IMODE(info.st_mode) in (0o600, 0o640) and
            (stat.S_IMODE(info.st_mode) == 0o600 or info.st_gid == grp.getgrnam('docker').gr_gid),
            'UNSAFE_RUNTIME_SECRET:path=' + str(path))
    return read(path)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def write(path, value, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    for directory in (path.parent, *path.parent.parents):
        require(not directory.is_symlink(), 'LINKED_STATE_DIRECTORY')
        info = directory.stat()
        require(info.st_uid == 0 and not info.st_mode & 0o022, 'UNSAFE_STATE_DIRECTORY')
    if path.exists() or path.is_symlink():
        read(path)
    temporary = path.with_name('.replacement-' + uuid.uuid4().hex)
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    try:
        view = memoryview(value)
        while view:
            count = os.write(fd, view); require(count > 0, 'STATE_SHORT_WRITE'); view = view[count:]
        os.fchmod(fd, mode); os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(temporary, path)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try: os.fsync(fd)
    finally: os.close(fd)


def json_file(path, **kwargs):
    value = json.loads(read(path, **kwargs))
    require(isinstance(value, dict), 'OBJECT_RECORD_REQUIRED')
    return value


def staging_identity():
    require(os.geteuid() == 0 and socket.gethostname() == HOSTNAME, 'FIXED_STAGING_ROOT_HOST_REQUIRED')
    observed = subprocess.run(['ip', '-j', '-4', 'address'], capture_output=True, text=True, check=True)
    values = json.loads(observed.stdout)
    require(any(item.get('local') == ADDRESS for interface in values for item in interface.get('addr_info', [])),
            'FIXED_STAGING_ADDRESS_REQUIRED')


from replacement_actuation import ReplacementActuation


class LinuxReplacementHost(ReplacementActuation):
    """Real host primitives, with explicit unsupported boundaries below.

    Preparing input material is useful independently of runtime retirement.
    No method silently promotes a fresh-only candidate into a replacement.
    """
    def __init__(self, package, expected_manifest_sha256):
        self.input_package = Path(package).absolute()
        self.expected_manifest_sha256 = expected_manifest_sha256
        self.package = None; self.contract = None; self.model = None
        self.old = Path('/opt/darshan') / OLD_RELEASE
        self.held = False

    def command(self, args, *, stdin=None, env=None):
        environment = dict(os.environ if env is None else env)
        for name in ('DARSHAN_SECURITY_GUARD_LOCK_FD', 'DARSHAN_SECURITY_GUARD_LOCK_OWNER_PID'):
            environment.pop(name, None)
        lock_fd = getattr(self, '_global_lock_fd', None)
        inherited = ()
        if self.held and lock_fd is not None:
            environment['DARSHAN_SECURITY_GUARD_LOCK_FD'] = str(lock_fd)
            environment['DARSHAN_SECURITY_GUARD_LOCK_OWNER_PID'] = str(os.getpid())
            inherited = (lock_fd,)
        result = subprocess.run([str(arg) for arg in args], input=stdin, capture_output=True,
                                env=environment, pass_fds=inherited, timeout=600)
        if hasattr(self,'state') and not getattr(self,'read_only_admission',False):
            record={'utc':datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    'argv':[str(x) for x in args], 'exit_code':result.returncode,
                    'stdout_bytes':len(result.stdout),'stdout_sha256':digest(result.stdout),
                    'stderr_bytes':len(result.stderr),'stderr_sha256':digest(result.stderr)}
            path=self.state/'commands.jsonl'
            fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_APPEND|os.O_NOFOLLOW,0o600)
            try:
                info=os.fstat(fd)
                require(info.st_uid==0 and stat.S_ISREG(info.st_mode) and info.st_nlink==1 and not info.st_mode&0o077,'UNSAFE_COMMAND_LOG')
                raw=(json.dumps(record,sort_keys=True)+'\n').encode()
                require(os.write(fd,raw)==len(raw),'COMMAND_LOG_SHORT_WRITE');os.fsync(fd)
            finally:os.close(fd)
        require(result.returncode == 0, 'HOST_COMMAND_FAILED:' + str(args[0]))
        return result.stdout.decode('utf-8')

    def verify_inputs(self):
        staging_identity()
        verifier = load('replacement_signature_verifier', 'single_vm_update.py')
        verifier.verify_package(self.input_package, self.expected_manifest_sha256)
        names = {line.split('  ', 1)[1] for line in
                 (self.input_package / 'checksums/PACKAGE_SHA256SUMS.txt').read_text().splitlines()}
        needed = {'SINGLE_VM.json', 'REPLACEMENT.json', 'activate-replacement-database.sh',
                  'replacement_host.py', 'check-preserved-live-inputs.py',
                  'replacement_admission.py', 'replacement_actuation.py', 'replacement_control.py', 'render-rollback-entry.py', 'preservation.py', 'database_fingerprint.py',
                  'replacement_transaction.py', 'update_metadata.py', 'single_vm_update.py',
                  'prepare-admin-input.sh', 'validate-admin-input.py',
                  'reinitialize-application-database.sql', 'restore-retired-application-database.sql',
                  'reset-application-valkey.py', 'manage-single-vm.sh', 'check-host.sh', 'transfer/install-signed-role.sh'}
        require(needed.issubset(names), 'SIGNED_REPLACEMENT_COMPONENTS_REQUIRED')
        model = json.loads((self.input_package / 'SINGLE_VM.json').read_bytes())
        contract = json.loads((self.input_package / 'REPLACEMENT.json').read_bytes())
        require(isinstance(model, dict) and isinstance(contract, dict), 'REPLACEMENT_MODELS_REQUIRED')
        if contract.get('security_preservation') is not None:
            require({'security_identity_transfer.py', 'security_identity_transfer.sql',
                     'security-identity-guard.py', 'deployment/image_archive.py'}.issubset(names),
                    'SIGNED_SECURITY_PRESERVATION_CLOSURE_REQUIRED')
        require(model.get('installation_scope') == 'fresh-replacement' and model.get('volume_provisioning_mode') == 'require-existing'
                and model.get('site') == SITE and model.get('address') == ADDRESS and model.get('environment') == 'staging'
                and model.get('from_release') == OLD_RELEASE, 'SIGNED_STAGING_REPLACEMENT_REQUIRED')
        release = model.get('release'); tx = contract.get('transaction_id')
        require(isinstance(release, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', release)
                and release != OLD_RELEASE and isinstance(tx, str)
                and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}', tx), 'NEW_RELEASE_TRANSACTION_REQUIRED')
        self.state = Path('/var/lib/darshan/single-vm') / SITE / 'replacement-transactions' / tx
        self.state.mkdir(parents=True, mode=0o700, exist_ok=True)
        info = self.state.stat(); require(info.st_uid == 0 and not info.st_mode & 0o077 and not self.state.is_symlink(), 'PROTECTED_TRANSACTION_STATE_REQUIRED')
        self.package = self.state / ('package-' + self.expected_manifest_sha256)
        if self.package.exists():
            require(self.package.stat().st_uid == 0 and not self.package.is_symlink(), 'SEALED_PACKAGE_OWNER_REQUIRED')
        else:
            temporary = self.state / ('package-' + self.expected_manifest_sha256 + '.partial')
            require(not temporary.exists(), 'PARTIAL_SEAL_REQUIRES_REVIEW')
            shutil.copytree(self.input_package, temporary, symlinks=True)
            for path in temporary.rglob('*'):
                require(not path.is_symlink(), 'LINKED_PACKAGE_REFUSED')
                path.chmod(0o700 if path.is_dir() else (0o750 if path.suffix == '.sh' else 0o600))
            temporary.chmod(0o700); os.rename(temporary, self.package)
        verifier.verify_package(self.package, self.expected_manifest_sha256)
        require(json_file(self.package / 'SINGLE_VM.json') == model and
                json_file(self.package / 'REPLACEMENT.json') == contract, 'PACKAGE_CHANGED_DURING_SEAL')
        self.signed_names = names
        self.model, self.contract = model, contract
        self.new = Path('/opt/darshan') / release
        self.command(['bash', self.package/'check-host.sh'])
        self._verify_unit()
        # Actual runtime and authority admission cannot be inferred from the
        # signed saved console record. Obtain it through the controller's
        # canonical collector and typed DB/witness admission before staging.
        self._actual_admission()
        self._stage()
        return {'status': 'PASS', 'contract_sha256': digest(read(self.package / 'REPLACEMENT.json')),
                'model': read(self.package / 'SINGLE_VM.json'), 'manager': read(self.package / 'manage-single-vm.sh'),
                'release': (release + '\n').encode()}

    def _verify_unit(self):
        unit = read(UNIT_FILE)
        required = ('Type=oneshot', 'RemainAfterExit=yes', 'ExecStart=' + MANAGER + ' start',
                    'ExecStop=' + MANAGER + ' stop')
        lines = set(unit.decode().splitlines())
        require(all(line in lines for line in required), 'FIXED_CANONICAL_UNIT_REQUIRED')
        props = self.command(['systemctl', 'show', UNIT, '-p', 'FragmentPath', '-p', 'Type', '-p', 'RemainAfterExit',
                              '-p', 'ExecStart', '-p', 'ExecStop', '-p', 'DropInPaths']).strip()
        properties = dict(line.split('=', 1) for line in props.splitlines() if '=' in line)
        require('FragmentPath=' + str(UNIT_FILE) in props and 'Type=oneshot' in props and
                'RemainAfterExit=yes' in props and MANAGER in props, 'ACTUAL_UNIT_IDENTITY_REQUIRED')
        for field, action in (('ExecStart', 'start'), ('ExecStop', 'stop')):
            value = properties.get(field, '')
            require(value.count('path=') == 1 and 'path=' + MANAGER + ' ' in value and
                    'argv[]=' + MANAGER + ' ' + action + ' ' in value, 'EFFECTIVE_MANAGER_COMMAND_CHANGED')
        self.unit_dropins = {}
        for filename in shlex.split(properties.get('DropInPaths', '')):
            path = Path(filename)
            require(path.is_absolute(), 'UNSAFE_UNIT_DROPIN_PATH')
            self.unit_dropins[str(path)] = digest(read(path))
        if self.contract.get('unit_fragment_sha256'):
            require(digest(unit) == self.contract['unit_fragment_sha256'], 'UNIT_FRAGMENT_CHANGED')
        else:
            require(self.contract.get('unit_fragment_binding') == 'actual_protected_unit_at_prepare', 'UNIT_BINDING_REQUIRED')
        backup = self.state / 'unit-before.service'
        if backup.exists(): require(read(backup) == unit, 'UNIT_CHANGED_SINCE_PREPARE')
        else:
            require(not getattr(self,'read_only_admission',False), 'ORIGINAL_UNIT_BACKUP_MISSING')
            write(backup, unit)

    def _actual_admission(self):
        require(isinstance(self.contract, dict) and self.contract.get('site') == SITE and
                self.contract.get('from_release') == OLD_RELEASE, 'FIXED_REPLACEMENT_CONTRACT_REQUIRED')
        self.containers = self._docker_snapshot()
        expected = self.contract.get('expected_containers')
        require(isinstance(expected, list) and len(expected) == 24 and len(self.containers) == 24,
                'EXACT_24_CONTAINER_COHORT_REQUIRED')
        expected_by_name = {item['name']: item for item in expected}
        require(len(expected_by_name) == 24 and {item['name'] for item in self.containers} == set(expected_by_name),
                'ACTUAL_SITE_CONTAINER_SET_CHANGED')
        for item in self.containers:
            observed = expected_by_name[item['name']]
            require(item['image_id'] == observed.get('image_id') and item['status'] == observed.get('status') and
                    item['exit_code'] == observed.get('exit_code') and self._mount_identity(item['mounts']) ==
                    self._mount_identity(observed.get('mounts')), 'ACTUAL_CONTAINER_IMAGE_STATE_OR_MOUNT_CHANGED')
            role = item['role']
            require(item['working_dir'] == str(self.old / role) and
                    item['project'] == f'darshan-{SITE}-{role}', 'ACTUAL_COMPOSE_OWNERSHIP_CHANGED')
        self.postgres_container_id = self._storage('data', 'postgres')['id']
        model = json_file(Path('/opt/darshan/single-vm') / SITE / 'SINGLE_VM.json')
        marker = read(Path('/var/lib/darshan/single-vm') / SITE / 'release').decode().strip()
        self.installed_model_sha256 = digest(read(Path('/opt/darshan/single-vm') / SITE / 'SINGLE_VM.json'))
        require(model.get('site') == SITE and model.get('release') == marker == OLD_RELEASE and
                model.get('address') == ADDRESS, 'ACTUAL_INSTALLED_MODEL_AND_MARKER_REQUIRED')
        self.volumes = model.get('volumes')
        require(isinstance(self.volumes, list) and len(self.volumes) == 6 and len(set(self.volumes)) == 6,
                'SIX_EXISTING_VOLUME_NAMES_REQUIRED')
        self._observe_volumes()
        self.ordinary_authority = self._ordinary_authority()
        self.live_authority = self.contract.get('expected_live_authority')
        require(isinstance(self.live_authority, dict), 'PINNED_LIVE_AUTHORITY_REQUIRED')
        live_checker = self._sealed_module('replacement_live_checker', 'check-preserved-live-inputs.py')
        live_checker.validate(SITE, self.live_authority['epoch_id'], self.live_authority['sha256'])
        self.ended_proof = self._ended_barrier()
        pg = self._pg_readonly('''SELECT json_build_object(
          'application_oid',d.oid::bigint,'owner',pg_get_userbyid(d.datdba),
          'application_database',d.datname,'version',current_setting('server_version'),
          'encoding',pg_encoding_to_char(d.encoding),'collation',d.datcollate,'ctype',d.datctype,
          'locale_provider',d.datlocprovider,'allow_connections',d.datallowconn,
          'strict_tls_verified',s.ssl,'tls_version',s.version,
          'other_databases',(SELECT json_agg(json_build_object('name',datname,'oid',oid::bigint) ORDER BY datname)
                             FROM pg_database WHERE datname<>'darshan'))
          FROM pg_database d JOIN pg_stat_ssl s ON s.pid=pg_backend_pid() WHERE d.datname='darshan';''', database='postgres')
        require(type(pg.get('application_oid')) is int and pg['application_oid'] > 0 and
                pg.get('allow_connections') is True and pg.get('locale_provider') == 'c',
                'ACTUAL_ORIGINAL_DATABASE_OID_AND_LIBC_REQUIRED')
        self.old_database_oid = pg['application_oid']
        self.postgres_before = pg
        self.database_fingerprint = validate_and_fingerprint(
            self._pg_readonly(DATABASE_FINGERPRINT_SQL, database='darshan'),
            expected_database='darshan', expected_owner=self.contract['expected_database_owner'], expected_oid=self.old_database_oid)
        require(self.database_fingerprint['status'] == 'PASS',
                'DATABASE_SCHEMA_LEDGER_UNVERIFIED:' + self.database_fingerprint.get('reason', 'UNKNOWN'))
        self._bind_valkey_url()
        expected_pki = self.contract.get('expected_pki_checks')
        require(isinstance(expected_pki, dict) and len(expected_pki) == 24, 'EXACT_24_PKI_FILES_REQUIRED')
        candidate_hashes = self._archive_hashes(expected_pki)
        pki = {'all_match': True, 'checks': []}
        for relative, expected_hash in expected_pki.items():
            require(isinstance(relative, str) and not Path(relative).is_absolute() and '..' not in Path(relative).parts,
                    'UNSAFE_PKI_PATH')
            actual = digest(read(self.old / relative))
            require(actual == expected_hash == candidate_hashes.get(relative), 'ACTUAL_OR_CANDIDATE_PKI_CHANGED')
            pki['checks'].append({'path': relative, 'target_sha256': actual,
                                 'candidate_sha256': candidate_hashes[relative], 'candidate_exists': True})
        contract = dict(self.contract)
        # The approved console snapshot pins names/images/mounts; where it did
        # not expose full Docker IDs, bind those IDs from the just-validated
        # actual cohort for this protected preparation record. A supplied ID
        # remains immutable and is checked by the pure admission model.
        actual_ids = {item['name']: item['id'] for item in self.containers}
        contract['expected_containers'] = []
        for item in self.contract['expected_containers']:
            bound = dict(item)
            if bound.get('id', bound.get('container_id')) is None:
                bound['id'] = actual_ids[bound['name']]
            contract['expected_containers'].append(bound)
        if contract.get('expected_application_oid') is not None:
            require(contract['expected_application_oid'] == self.old_database_oid, 'PINNED_DATABASE_OID_CHANGED')
        contract['expected_application_oid'] = self.old_database_oid
        if contract.get('approved_valkey_db_index') is not None:
            require(contract['approved_valkey_db_index'] == self.valkey_db_index, 'PINNED_VALKEY_INDEX_CHANGED')
        contract['approved_valkey_db_index'] = self.valkey_db_index
        inventory = {'installed_model': model, 'release_record': marker, 'containers': self.containers,
            'observed_named_volumes': self.volumes, 'ordinary_authority': self.ordinary_authority,
            'live_authority': self.live_authority, 'ended_media': self.contract['expected_ended_media'],
            'postgres': pg, 'valkey_application_db_index': self.valkey_db_index}
        result = self._sealed_module('replacement_pure_admission', 'replacement_admission.py').validate_and_plan(
            self.model, contract, inventory, self.ended_proof, pki)
        require(result.get('status') == 'PASS' and not result.get('apply_admission_pending'),
                'ACTUAL_REPLACEMENT_ADMISSION_REFUSED:' + ','.join(result.get('blockers', []) + result.get('apply_admission_pending', [])))
        self.admission = result
        if not getattr(self,'read_only_admission',False):
            write(self.state / 'actual-admission.json', (json.dumps(result, sort_keys=True, indent=2) + '\n').encode())

    def _sealed_module(self, name, filename):
        require(filename in self.signed_names, 'UNSIGNED_REPLACEMENT_MODULE')
        path = self.package / filename
        read(path)
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        bytecode_before=sys.dont_write_bytecode
        sys.dont_write_bytecode=True
        try:spec.loader.exec_module(module)
        finally:sys.dont_write_bytecode=bytecode_before
        return module

    @staticmethod
    def _mount_identity(mounts):
        require(isinstance(mounts, list) and all(isinstance(item, dict) for item in mounts), 'ACTUAL_MOUNTS_REQUIRED')
        return canonical_preservation({'mounts': mounts})['mounts']


    def _docker_snapshot(self):
        ids = self.command(['docker', 'ps', '-aq', '--filter', 'label=com.docker.compose.project']).splitlines()
        require(ids and all(re.fullmatch(r'[a-f0-9]{12,64}', item) for item in ids), 'DOCKER_CONTAINER_IDS_REQUIRED')
        rows = json.loads(self.command(['docker', 'inspect', *ids]))
        result, unrelated = [], []
        for row in rows:
            labels = row.get('Config', {}).get('Labels', {}) or {}
            project = labels.get('com.docker.compose.project', '')
            name = row.get('Name', '').lstrip('/')
            if not project.startswith('darshan-' + SITE + '-'):
                unrelated.append({'id': row['Id'], 'name': name, 'project': project, 'image_id': row['Image']})
                continue
            role = project[len('darshan-' + SITE + '-'):]
            require(role in ROLES and row['Id'] and re.fullmatch(r'[a-f0-9]{64}', row['Id']), 'UNKNOWN_SITE_PROJECT')
            service = labels.get('com.docker.compose.service')
            require(name == f'darshan-{SITE}-{role}-{service}-1', 'UNEXPECTED_SITE_CONTAINER_NAME')
            result.append({'id': row['Id'], 'name': name, 'role': role, 'service': service,
                'image_id': row['Image'], 'image_ref': row.get('Config', {}).get('Image'),
                'status': row['State']['Status'], 'exit_code': row['State']['ExitCode'],
                'mounts': row.get('Mounts', []), 'project': project,
                'working_dir': labels.get('com.docker.compose.project.working_dir'),
                'config_files': labels.get('com.docker.compose.project.config_files'),
                'restart_policy': row['HostConfig']['RestartPolicy']})
        self.unrelated_containers = unrelated
        return sorted(result, key=lambda item: item['name'])

    def _observe_volumes(self, baseline=None):
        rows = json.loads(self.command(['docker', 'volume', 'inspect', *self.volumes]))
        require(len(rows) == 6 and {row.get('Name') for row in rows} == set(self.volumes),
                'SIX_EXISTING_VOLUME_OBJECTS_REQUIRED')
        observed = volume_identity(rows)
        require({row['Name']: row['Mountpoint'] for row in observed} == self.contract.get('expected_volume_sources'),
                'ACTUAL_VOLUME_OBJECT_SOURCES_CHANGED')
        if baseline is not None: require_same({'volume_objects': baseline}, {'volume_objects': observed})
        self.volume_objects = observed
        return observed

    def _storage(self, role, service):
        selected = [item for item in self.containers if item['role'] == role and item['service'] == service]
        require(len(selected) == 1 and selected[0]['status'] == 'running', 'EXACT_RUNNING_STORAGE_REQUIRED')
        return selected[0]

    def _pg_readonly(self, sql, database='darshan'):
        require(database in ('postgres', 'darshan'), 'READONLY_DATABASE_SCOPE_REFUSED')
        # No credential is passed in arguments or returned. The existing
        # configured password file and strict TLS connection are used in situ.
        script = ('set -eu; test -n "${POSTGRES_PASSWORD_FILE:-}"; '
            'test -f "$POSTGRES_PASSWORD_FILE"; export PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")"; '
            'export PGHOST=localhost PGHOSTADDR=127.0.0.1 PGUSER=postgres PGSSLMODE=verify-full '
            'PGSSLROOTCERT=/run/darshan-tls/postgres-ca.crt; '
            'exec psql -X -qAt -v ON_ERROR_STOP=1 --dbname "$1"')
        response = self.command(['docker', 'exec', '-i', '--user', '0:0', self.postgres_container_id,
                                 'sh', '-ec', script, 'readonly-replacement-probe', database],
                                stdin=("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET LOCAL search_path=pg_catalog;\nSET LOCAL TIME ZONE 'UTC';\nSET LOCAL statement_timeout='5s';\nSET LOCAL lock_timeout='1s';\n" + sql + '\nCOMMIT;\n').encode()).strip()
        value = json.loads(response)
        require(isinstance(value, dict), 'READONLY_DATABASE_JSON_REQUIRED')
        return value

    def _ordinary_authority(self):
        actual_path = Path('/etc/darshan/sites') / SITE / 'ordinary-authority/ordinary-witness.json'
        actual = json_file(actual_path)
        retained = json_file(Path('/var/lib/darshan/single-vm') / SITE / 'ordinary-authority.json', private=True)
        require(actual == retained, 'ORDINARY_AUTHORITY_HOST_AND_RECORD_DIFFER')
        expected = self.contract.get('expected_ordinary_authority')
        require(isinstance(expected, dict) and all(actual.get(key) == expected.get(key)
                for key in ('version', 'deployment_id', 'generation', 'epoch')) and
                digest(read(actual_path)) == expected.get('witness_sha256'), 'PINNED_ORDINARY_AUTHORITY_CHANGED')
        return {**actual, 'host_and_retained_record_agree': True, 'witness_sha256': digest(read(actual_path))}

    def _ended_barrier(self):
        expected = self.contract.get('expected_media_proof')
        ended = self.contract.get('expected_ended_media')
        require(isinstance(expected, dict) and isinstance(ended, dict), 'PINNED_ENDED_MEDIA_PROOF_REQUIRED')
        for key in ('managed_instance_id', 'node_instance_id', 'authority_epoch', 'witness_id'):
            uuid.UUID(expected[key])
        selected = [item for item in self.containers if item['id'] == ended.get('container_id')]
        require(len(selected) == 1 and selected[0]['role'] == 'media' and selected[0]['service'] == 'media'
                and selected[0]['status'] == 'exited' and selected[0]['exit_code'] == 137
                and selected[0]['image_id'] == ended.get('image_id'), 'EXACT_ENDED_MEDIA_CONTAINER_CHANGED')
        outbox = Path('/etc/darshan/sites') / SITE / 'live/host/witness-outbox'
        path = outbox / (expected['managed_instance_id'] + '.json')
        raw = read(path, private=True, maximum=65536)
        proof = json.loads(raw); ack = json_file(path.with_suffix('.ack'), private=True)
        require(isinstance(proof, dict) and digest(raw) == expected.get('proof_body_sha256') and
                ack == {'witness_id': expected['witness_id'], 'body_sha256': digest(raw)} and
                all(proof.get(key) == expected[key] for key in
                    ('managed_instance_id', 'node_instance_id', 'authority_epoch', 'witness_id')),
                'RAW_MEDIA_PROOF_ACK_BINDING_FAILED')
        node = expected['node_instance_id']; witness = expected['witness_id']
        observed = self._pg_readonly(f'''SELECT json_build_object(
          'node_instance_id',n.id::text,'managed_instance_id',n.managed_instance_id::text,
          'authority_epoch',n.authority_epoch::text,'witness_id',w.id::text,
          'proof_body_sha256',w.body_sha256,'observed_dead_at',n.observed_dead_at,
          'accepting_new_runs',n.accepting_new_runs,
          'pending_runs',(SELECT count(*) FROM public.live_runs r WHERE r.node_instance_id=n.id AND r.teardown_confirmed_at IS NULL),
          'pending_admissions',(SELECT count(*) FROM public.live_admissions a JOIN public.live_runs r ON a.run_id=r.id
                                WHERE r.node_instance_id=n.id AND a.teardown_confirmed_at IS NULL))
          FROM public.live_media_nodes n JOIN public.live_media_death_witnesses w ON w.id=n.death_witness_id
          WHERE n.id='{node}'::uuid AND w.id='{witness}'::uuid;''')
        require(all(observed.get(key) == expected[key] for key in
                ('node_instance_id', 'managed_instance_id', 'authority_epoch', 'witness_id', 'proof_body_sha256'))
                and observed.get('observed_dead_at') and observed.get('accepting_new_runs') is False
                and observed.get('pending_runs') == 0 and observed.get('pending_admissions') == 0,
                'ACTUAL_DATABASE_MEDIA_DEATH_OR_PENDING_TEARDOWN_FAILED')
        return dict(expected)

    def _environment(self, role, root=None):
        values = {}
        for line in read((self.old if root is None else root) / role / '.env.production').decode().splitlines():
            line = line.strip()
            if not line or line.startswith('#'): continue
            key, separator, raw = line.partition('=')
            require(separator and re.fullmatch(r'[A-Z][A-Z0-9_]*', key), 'INVALID_ROLE_ENVIRONMENT')
            parsed = shlex.split(raw, comments=True)
            require(len(parsed) <= 1, 'UNSUPPORTED_ROLE_ENVIRONMENT_VALUE')
            values[key] = parsed[0] if parsed else ''
        return values

    def _bind_valkey_url(self):
        environment = self._environment('backend')
        path = environment.get('VALKEY_URL_FILE', '')
        require(path.startswith('/run/secrets/') and re.fullmatch(r'[a-z0-9_.-]+', Path(path).name), 'EXISTING_VALKEY_SECRET_SELECTOR_REQUIRED')
        source = self.old / 'backend/secrets' / Path(path).name
        raw = read_runtime_secret(source).decode().strip()
        parsed = urlsplit(raw)
        require(parsed.scheme == 'rediss' and parsed.hostname and parsed.password and not parsed.query and not parsed.fragment,
                'STRICT_EXISTING_VALKEY_URL_REQUIRED')
        require(parsed.hostname in (ADDRESS, 'valkey.' + SITE), 'ACTUAL_VALKEY_HOST_OUTSIDE_SITE')
        # Canonical valkey-resp-client.ts leaves SELECT unset for an empty path;
        # the authenticated server's initial index is 0. Preserve explicit paths.
        require(parsed.path in ('', '/') or re.fullmatch(r'/(0|[1-9][0-9]{0,2})', parsed.path), 'EXPLICIT_VALKEY_INDEX_INVALID')
        self.valkey_db_index = 0 if parsed.path in ('', '/') else int(parsed.path[1:])
        require(0 <= self.valkey_db_index <= 255 and parsed.port is not None, 'VALKEY_PORT_OR_INDEX_REQUIRED')
        normalized = urlunsplit((parsed.scheme, parsed.netloc, '/' + str(self.valkey_db_index), '', ''))
        parent_tx = self.contract.get('supersedes_transaction_id')
        if parent_tx is not None:
            require(parent_tx == R2_TRANSACTION and
                    self.contract.get('security_preservation') == 'retain-existing-security-v1',
                    'SIGNED_ORIGINAL_R2_BINDING_REQUIRED')
            # Deterministic signed origin survives a process crash/reopen. The
            # outer controller/engine separately require its exact active parent
            # authority before every effect; a secret path is never authority.
            self.valkey_url_file = R2_STATE / 'valkey-url'
            require(getattr(self, '_supersession_valkey_url', self.valkey_url_file) == self.valkey_url_file,
                    'SUPERSESSION_VALKEY_ORIGIN_CHANGED')
        else:
            self.valkey_url_file = getattr(self, '_supersession_valkey_url', self.state / 'valkey-url')
        if self.valkey_url_file.exists(): require(read(self.valkey_url_file, private=True).decode() == normalized, 'CAPTURED_VALKEY_URL_CHANGED')
        else:
            require(parent_tx is None and not hasattr(self, '_supersession_valkey_url'),
                    'ORIGINAL_SUPERSESSION_VALKEY_BINDING_MISSING')
            require(not getattr(self,'read_only_admission',False), 'ORIGINAL_VALKEY_BINDING_MISSING')
            write(self.valkey_url_file, normalized.encode())
        self.valkey_ca_file = self.old / 'valkey/tls/ca.crt'
        self.valkey_ca_sha256 = digest(read(self.valkey_ca_file))
        require(self.valkey_ca_sha256 == 'abb9f0fbc7e36277939e0218294a3bd99fd744fb807192f69261e95025470a27', 'SITE_VALKEY_CA_CHANGED')
        self.valkey_host, self.valkey_port, self.valkey_ip = parsed.hostname, parsed.port, ADDRESS

    def _archive_hashes(self, paths):
        hashes = {}
        for role in ROLES:
            wanted = {path for path in paths if path.startswith(role + '/')}
            if not wanted: continue
            archive_path = self.package / 'transfer' / f'{SITE}-{self.model["release"]}-{role}.tgz'
            with tarfile.open(archive_path, 'r:gz') as archive:
                for member in archive:
                    if member.name not in wanted: continue
                    require(member.isfile() and 0 < member.size <= 65536 and member.name not in hashes, 'UNSAFE_CANDIDATE_PKI_MEMBER')
                    stream = archive.extractfile(member)
                    require(stream is not None, 'CANDIDATE_PKI_MEMBER_UNREADABLE')
                    hashes[member.name] = digest(stream.read(65537))
        require(set(hashes) == set(paths), 'CANDIDATE_PKI_FILE_MISSING')
        return hashes

    def _stage(self):
        require(getattr(self, 'admission', {}).get('status') == 'PASS', 'STAGING_REQUIRES_LIVE_REPLACEMENT_ADMISSION')
        environment = dict(os.environ, DARSHAN_UPDATE_RESTART_POLICY='no')
        for role in ROLES:
            archive = self.package / 'transfer' / f'{SITE}-{self.model["release"]}-{role}.tgz'
            directory = self.new / role
            if not directory.exists():
                self.command(['bash', self.package / 'transfer/install-signed-role.sh', '--archive', archive,
                              '--role', role, '--release-root', self.new], env=environment)
            require(directory.is_dir() and not directory.is_symlink(), 'STAGED_ROLE_REQUIRED')
            expected = self.command(['tar', '-xOzf', archive, '--occurrence=1', role + '/ROLE_MANIFEST.sha256']).encode()
            require(digest(expected) == digest(read(directory / 'ROLE_MANIFEST.sha256')), 'EXISTING_STAGE_DIFFERS')
            # Authenticate existing staged scripts before invoking verification.
            self.command(['openssl', 'dgst', '-sha256', '-verify', '/etc/darshan/trust/release-signing.pem',
                '-signature', directory / 'ROLE_MANIFEST.sig', directory / 'ROLE_MANIFEST.sha256'])
            self.command(['bash', '-ec', 'cd "$1"; sha256sum -c ROLE_MANIFEST.sha256; ./verify-role.sh',
                          'signed-role-stage', directory], env=environment)
        for relative, expected in self.contract['expected_pki_checks'].items():
            require(digest(read(self.old / relative)) == digest(read(self.new / relative)) == expected,
                    'STAGED_PKI_DIFFERS_FROM_PRESERVED_SITE')
        # Credentials must match the actual old files; no templates or guessed
        # credentials are substituted into a signed replacement.
        for role in ROLES:
            for folder in ('secrets', 'worker-secrets'):
                old_root, new_root = self.old / role / folder, self.new / role / folder
                if not old_root.exists() and not new_root.exists(): continue
                old_files = {file.relative_to(old_root).as_posix(): digest(read(file))
                             for file in old_root.rglob('*') if file.is_file()}
                new_files = {file.relative_to(new_root).as_posix(): digest(read(file))
                             for file in new_root.rglob('*') if file.is_file()}
                require(old_files == new_files, 'STAGED_CREDENTIAL_FILES_CHANGED')
            old_environment = self._environment(role)
            new_environment = self._environment(role, self.new)
            protected_suffixes = ('_VOLUME_NAME', '_PRIVATE_HOST', '_BIND_ADDRESS', '_HOST_PORT',
                                  '_TLS_PORT', '_FILE', '_CA_CERT_PATH')
            protected_names = {'SITE_NAME', 'COMPOSE_PROJECT_NAME', 'POSTGRES_USER', 'POSTGRES_DB',
                               'MINIO_REGION', 'PRIVATE_ROOT', 'BACKEND_PRIVATE_ROOT',
                               'SIGNHEX_DEPLOYMENT_ID', 'SIGNHEX_ENVIRONMENT_NAME', 'SIGNHEX_SERVER_ID', 'NODE_ENV', 'VALKEY_NAMESPACE'}
            if role == 'backend':
                selectors = {'SIGNHEX_DEPLOYMENT_ID', 'SIGNHEX_ENVIRONMENT_NAME', 'SIGNHEX_SERVER_ID', 'NODE_ENV', 'VALKEY_NAMESPACE'}
                selectors.update(key for key in set(old_environment) | set(new_environment)
                                 if key.startswith(('DEVICE_AUTH_', 'DEVICE_SOCKET_')))
                require({k: old_environment[k] for k in selectors if k in old_environment} ==
                        {k: new_environment[k] for k in selectors if k in new_environment},
                        'STAGED_BACKEND_IDENTITY_SELECTOR_CHANGED')
            for key, value in old_environment.items():
                if key in protected_names or key.endswith(protected_suffixes):
                    require(new_environment.get(key) == value, 'STAGED_EXISTING_ROLE_SELECTOR_CHANGED:' + key)
        if self.security_identity_required():
            self._verify_security_bootstrap_identity()
            expected_marker = {'schema_version': 1, 'kind': 'DARSHAN_SECURITY_PRESERVATION_REQUIRED',
                'site': SITE, 'environment': 'staging', 'release': self.model['release'],
                'from_release': OLD_RELEASE, 'transaction_id': self.contract['transaction_id'],
                'parent_transaction_id': R2_TRANSACTION,
                'contract_sha256': digest(read(self.package / 'REPLACEMENT.json'))}
            require(json_file(self.new / 'backend/SECURITY_IDENTITY_REQUIRED.json') == expected_marker,
                    'SIGNED_BACKEND_SECURITY_PRESERVATION_MARKER_REQUIRED')
            for filename in ('security_identity_transfer.py', 'security_identity_transfer.sql', 'security-identity-guard.py'):
                require(digest(read(self.new / 'backend' / filename)) == digest(read(self.package / filename)),
                        'BACKEND_SECURITY_PRESERVATION_RUNTIME_MISMATCH:' + filename)
            installer = read(self.new / 'backend/install.sh').decode()
            require(all(anchor in installer for anchor in ('--prepare-security-import',
                    'SECURITY_IDENTITY_REQUIRED.json', 'python3 ./security-identity-guard.py', 'MIGRATIONS_APPLIED')),
                    'CANONICAL_PRE_BOOTSTRAP_SECURITY_IMPORT_REQUIRED')
        incoming = self._preflight_image_references()
        for role, services in (('data', ('postgres', 'minio')), ('valkey', ('valkey',))):
            expanded = json.loads(self.command(['docker', 'compose', '--env-file', self.new / role / '.env.production',
                '-f', self.new / role / 'docker-compose.yml', 'config', '--format', 'json'], env=environment))
            for service in services:
                selected = self._storage(role, service)
                require(incoming.get(expanded['services'][service]['image']) == selected['image_id'],
                        'PERSISTENT_STORAGE_ENGINE_IMAGE_CHANGED_BEFORE_LOAD')
        for role in ROLES:
            self.command(['bash', '-ec', 'cd "$1"; exec ./load-images.sh',
                          'signed-role-load', self.new / role], env=environment)
        for role, services in (('data', ('postgres', 'minio')), ('valkey', ('valkey',))):
            expanded = json.loads(self.command(['docker', 'compose', '--env-file', self.new / role / '.env.production',
                '-f', self.new / role / 'docker-compose.yml', 'config', '--format', 'json'], env=environment))
            for service in services:
                selected = self._storage(role, service)
                actual_id = self.command(['docker', 'image', 'inspect', expanded['services'][service]['image'], '--format', '{{.Id}}']).strip()
                require(actual_id == selected['image_id'], 'PERSISTENT_STORAGE_ENGINE_IMAGE_CHANGED')

    def _preflight_image_references(self):
        # The canonical archive inspector is included unchanged in the signed
        # replacement closure. Verify every archive's *entire* tag closure before
        # loading any role, including secondary tags not named by Compose.
        inspector = self._sealed_module('replacement_image_archive', 'deployment/image_archive.py')
        incoming = {}
        for role in ROLES:
            rows = read(self.new / role / 'images/IMAGE_MANIFEST.tsv').decode().splitlines()
            require(bool(rows), 'SIGNED_ROLE_IMAGE_MANIFEST_REQUIRED')
            for row in rows:
                fields = row.split('\t')
                require(len(fields) == 6 and Path(fields[0]).name == fields[0] and fields[0].endswith('.tar') and
                        re.fullmatch(r'sha256:[a-f0-9]{64}', fields[2]) and fields[3:5] == ['amd64', 'linux'] and
                        re.fullmatch(r'sha256:[a-f0-9]{64}', fields[5]), 'EXACT_SIGNED_IMAGE_METADATA_REQUIRED')
                reference, image = fields[1:3]
                require(reference and not any(c.isspace() for c in reference), 'EXACT_SIGNED_IMAGE_REFERENCE_REQUIRED')
                closure = inspector.inspect_image_archive(self.new / role / 'images' / fields[0], reference,
                                                           fields[5], expected_native_id=image)
                require(isinstance(closure, dict) and closure.get(reference) == image,
                        'SIGNED_IMAGE_REFERENCE_CLOSURE_REQUIRED')
                for tag, image_id in closure.items():
                    require(incoming.get(tag, image_id) == image_id, 'CONFLICTING_ARCHIVE_IMAGE_REFERENCE')
                    incoming[tag] = image_id
        ids = self.command(['docker', 'image', 'ls', '-aq', '--no-trunc']).split()
        require(all(re.fullmatch(r'sha256:[a-f0-9]{64}', image) for image in ids), 'EXACT_EXISTING_IMAGE_ID_REQUIRED')
        rows = json.loads(self.command(['docker', 'image', 'inspect', *sorted(set(ids))])) if ids else []
        existing = {}
        for row in rows:
            require(re.fullmatch(r'sha256:[a-f0-9]{64}', row.get('Id', '')), 'EXACT_EXISTING_IMAGE_ID_REQUIRED')
            for reference in (row.get('RepoTags') or []) + (row.get('RepoDigests') or []):
                require(existing.get(reference, row['Id']) == row['Id'], 'AMBIGUOUS_EXISTING_IMAGE_REFERENCE')
                existing[reference] = row['Id']
        for reference, image in incoming.items():
            require(existing.get(reference, image) == image, 'EXISTING_IMAGE_REFERENCE_COLLISION_BEFORE_LOAD')
        return incoming

    def _verify_security_bootstrap_identity(self):
        """Preserve the actual paired Backend identity and existing admin login."""
        old = self._environment('backend')
        new = self._environment('backend', self.new)
        names = ('SIGNHEX_DEPLOYMENT_ID', 'SIGNHEX_ENVIRONMENT_NAME', 'SIGNHEX_SERVER_ID', 'NODE_ENV', 'VALKEY_NAMESPACE')
        require(all(isinstance(old.get(k), str) and old[k] and new.get(k) == old[k] for k in names),
                'COMPLETE_EXISTING_BACKEND_IDENTITY_SELECTORS_REQUIRED')
        apis = [row for row in self.containers if row['role'] == 'backend' and row['service'] == 'api']
        require(len(apis) == 1, 'EXACT_EXISTING_BACKEND_IDENTITY_REQUIRED')
        actual = self._check_old_container(apis[0])
        selected = {}
        for entry in actual.get('Config', {}).get('Env', []):
            key, separator, value = entry.partition('=')
            if key in names:
                require(separator and key not in selected, 'AMBIGUOUS_EXISTING_BACKEND_IDENTITY')
                selected[key] = value
        require(selected == {key: old[key] for key in names}, 'EXISTING_BACKEND_RUNTIME_CONFIG_IDENTITY_DRIFT')
        admin = self._pg_readonly("""SELECT json_build_object('email',u.email,'active',u.is_active,
            'deleted',u.deleted_at IS NOT NULL,'role',r.name)
            FROM public.production_bootstrap_states b JOIN public.users u ON u.id=b.admin_user_id
            JOIN public.roles r ON r.id=u.role_id WHERE b.id='production';""", database='darshan')
        require(admin.get('active') is True and admin.get('deleted') is False and
                admin.get('role') == 'SUPER_ADMIN' and isinstance(admin.get('email'), str) and
                new.get('INITIAL_ADMIN_EMAIL', '').strip().lower() == admin['email'].strip().lower(),
                'EXISTING_BOOTSTRAP_ADMIN_ACCEPTANCE_IDENTITY_MISMATCH')

    def prepare_admin_input(self):
        require(self.package is not None and self.new is not None, 'VERIFIED_PACKAGE_REQUIRED')
        bootstrap = self.new / 'backend/bootstrap-secrets'
        require(not bootstrap.is_symlink(), 'LINKED_BOOTSTRAP_DIRECTORY')
        self.command(['install', '-d', '-m', '0770', '-o', 'root', '-g', 'docker', bootstrap])
        script = ('set -euo pipefail; package_root=$1; release_root=$2; state=$3; credential_mode=$4; password_file=""; '
                  'source "$package_root/prepare-admin-input.sh"')
        # Keep this terminal attached: all password entry remains local/hidden.
        mode = 'existing' if self.security_identity_required() else 'fresh'
        result = subprocess.run(['bash', '-c', script, 'replacement-admin', str(self.package), str(self.new), str(self.state), mode])
        require(result.returncode == 0, 'LOCAL_ADMIN_INPUT_REJECTED')
        return True

    def security_identity_required(self):
        mode = self.contract.get('security_preservation')
        if mode is None:
            return False
        require(mode == 'retain-existing-security-v1' and
                self.contract.get('supersedes_transaction_id') == R2_TRANSACTION and
                self.contract.get('authorization', {}).get('preserve_pairing_security_records') is True,
                'EXPLICIT_PAIRING_SECURITY_PRESERVATION_CONTRACT_REQUIRED')
        return True

    def _security_inputs(self):
        require(self.security_identity_required(), 'SECURITY_PRESERVATION_NOT_ADMITTED')
        b = self._locked_effect()
        self._preserved()
        witness_path = Path('/etc/darshan/sites') / SITE / 'ordinary-authority/ordinary-witness.json'
        witness = json_file(witness_path)
        require(witness == {key: b['ordinary_authority'][key] for key in
                            ('version', 'deployment_id', 'generation', 'epoch')},
                'SECURITY_EXTERNAL_ORDINARY_WITNESS_CHANGED')
        context = {'site': SITE, 'environment': 'staging', 'parent_transaction_id': R2_TRANSACTION,
            'transaction_id': self.contract['transaction_id'], 'from_release': OLD_RELEASE,
            'to_release': self.model['release'], 'old_database_oid': b['old_database_oid'],
            'source_schema_sha256': b['database_fingerprint']['schema_sha256'],
            'new_role_manifest_sha256': digest(read(self.new / 'backend/ROLE_MANIFEST.sha256')),
            'ordinary_witness': {key: witness[key] for key in ('deployment_id', 'generation', 'epoch')}}
        module = self._sealed_module('replacement_security_identity', 'security_identity_transfer.py')
        module.validate_context(context)
        bounds = self.contract.get('security_transfer_bounds')
        module.validate_bounds(bounds)
        return module, context, bounds

    def capture_pairing_security(self):
        """Read-only security export after quiescence, before original DB rename."""
        from legacy_import import immutable_record
        module, context, bounds = self._security_inputs()
        b = self._bound()
        fingerprint = validate_and_fingerprint(self._pg_readonly(DATABASE_FINGERPRINT_SQL, database='darshan'),
            expected_database='darshan', expected_owner=self.contract['expected_database_owner'],
            expected_oid=b['old_database_oid'])
        require_same(b['database_fingerprint'], fingerprint)
        packet = self.state / 'security-identity.packet.json'
        receipt_path = self.state / 'security-export-receipt.json'
        if receipt_path.exists() or receipt_path.is_symlink():
            receipt = json_file(receipt_path, private=True)
            module.recheck_source_security(self._psql, database=self.contract['application_database'],
                context=context, bounds=bounds, packet_path=packet, packet_sha256=receipt['packet_sha256'])
        else:
            require(not packet.exists() and not packet.is_symlink(), 'ORPHAN_SECURITY_EXPORT_REQUIRES_REVIEW')
            result = module.export_security_identity(self._psql, database=self.contract['application_database'],
                context=context, bounds=bounds, output_path=packet)
            receipt = {'schema_version': 1, 'kind': 'SECURITY_EXPORT_BOUND_TO_REPLACEMENT',
                'identity': {'transaction_id': self.contract['transaction_id'], 'site': SITE,
                    'from_release': OLD_RELEASE, 'to_release': self.model['release'],
                    'contract_sha256': digest(read(self.package / 'REPLACEMENT.json'))},
                'context_sha256': module.digest(context), 'packet_sha256': result['packet_sha256'],
                'rows_sha256': result['rows_sha256'], 'row_counts': result['row_counts']}
        self._validate_security_export(module, context, bounds, receipt)
        immutable_record(self.state / 'security-context.json', context)
        immutable_record(receipt_path, receipt)
        return receipt

    def _validate_security_export(self, module, context, bounds, receipt):
        identity = {'transaction_id': self.contract['transaction_id'], 'site': SITE,
            'from_release': OLD_RELEASE, 'to_release': self.model['release'],
            'contract_sha256': digest(read(self.package / 'REPLACEMENT.json'))}
        require(isinstance(receipt, dict) and set(receipt) == {'schema_version', 'kind', 'identity',
            'context_sha256', 'packet_sha256', 'rows_sha256', 'row_counts'} and
            type(receipt.get('schema_version')) is int and receipt['schema_version'] == 1 and
            receipt.get('kind') == 'SECURITY_EXPORT_BOUND_TO_REPLACEMENT' and receipt.get('identity') == identity and
            receipt.get('context_sha256') == module.digest(context), 'SECURITY_EXPORT_CONTEXT_CHANGED')
        packet = module.read_packet(self.state / 'security-identity.packet.json', receipt['packet_sha256'], context, bounds)
        require(receipt.get('rows_sha256') == packet['projected_rows_sha256'] and
                isinstance(receipt.get('row_counts'), dict) and
                set(receipt['row_counts']) == set(module.TABLE_COLUMNS) and
                all(type(n) is int and n >= 0 for n in receipt['row_counts'].values()) and
                receipt['row_counts'] == {name: len(rows) for name, rows in packet['rows'].items()},
                'SECURITY_EXPORT_NATIVE_PACKET_RECEIPT_CHANGED')
        return True

    def recheck_pairing_security_before_retirement(self):
        from legacy_import import immutable_record
        module, context, bounds = self._security_inputs()
        receipt = json_file(self.state / 'security-export-receipt.json', private=True)
        self._validate_security_export(module, context, bounds, receipt)
        result = module.recheck_source_security(self._psql, database=self.contract['application_database'],
            context=context, bounds=bounds, packet_path=self.state / 'security-identity.packet.json',
            packet_sha256=receipt['packet_sha256'])
        immutable_record(self.state / 'security-source-recheck.json', result)
        return True

    def capture_preservation(self, *, observe_only=False):
        require(getattr(self, 'admission', {}).get('status') == 'PASS', 'LIVE_PRESERVATION_ADMISSION_REQUIRED')
        hashes = {}
        for relative in self.contract['expected_pki_checks']:
            path = self.old / relative; hashes[str(path)] = digest(read(path))
        private_root = Path('/etc/darshan/sites') / SITE / 'live'
        files = {'backend': ('authority.json', 'control-secret', 'witness-secret', 'site-ca.crt'),
            'media': ('authority.json', 'control-secret', 'media.key', 'media.crt', 'site-ca.crt', 'signing.env', 'livekit.yaml'),
            'host': ('witness-secret', 'site-ca.crt')}
        for role, names in files.items():
            for name in names:
                path = private_root / role / name
                hashes[str(path)] = digest(read(path, private=True, owner=0 if role == 'host' else 1000))
        for path in (Path('/etc/darshan/sites') / SITE / 'ordinary-authority/ordinary-witness.json',
                     Path('/var/lib/darshan/single-vm') / SITE / 'ordinary-authority.json',
                     Path('/etc/darshan/trust/release-signing.pem'), UNIT_FILE):
            hashes[str(path)] = digest(read(path))
        for filename, expected in self.unit_dropins.items():
            require(digest(read(filename)) == expected, 'EXISTING_UNIT_DROPIN_CHANGED')
            hashes[filename] = expected
        for role in ROLES:
            path = self.old / role / '.env.production'
            hashes[str(path)] = digest(read(path))
            for folder in ('secrets', 'worker-secrets'):
                for path in (self.old / role / folder).rglob('*'):
                    if path.is_file(): hashes[str(path)] = digest(read(path))
        fingerprint = digest(json.dumps(hashes, sort_keys=True, separators=(',', ':')).encode())
        self.bindings = {'status': 'PASS', 'preservation_schema_version': PRESERVATION_VERSION, 'site': SITE, 'release': self.model['release'],
            'from_release': OLD_RELEASE, 'transaction_id': self.contract['transaction_id'],
            'old_release_root': str(self.old), 'new_release_root': str(self.new),
            'containers': self.containers,
            'old_database_oid': self.old_database_oid, 'valkey_db_index': self.valkey_db_index,
            'old_media_instance': self.contract['expected_ended_media']['instance_id'],
            'preservation_sha256': fingerprint, 'preservation_file_hashes': hashes,
            'valkey_url_file': str(self.valkey_url_file), 'valkey_ca_file': str(self.valkey_ca_file),
            'valkey_ca_sha256': self.valkey_ca_sha256, 'valkey_host': self.valkey_host,
            'valkey_port': self.valkey_port, 'valkey_ip': self.valkey_ip,
            'postgres_container_id': self.postgres_container_id,
            'ordinary_authority': self.ordinary_authority, 'live_authority': self.live_authority,
            'installed_model_sha256': self.installed_model_sha256,
            'postgres_before': self.postgres_before, 'unrelated_containers': self.unrelated_containers,
            'volume_objects': self.volume_objects, 'database_fingerprint': self.database_fingerprint}
        # Hash-bound metadata records detect ownership/mode changes as well as
        # byte changes when admission is repeated immediately before effects.
        file_metadata = {}
        for filename in hashes:
            info = os.stat(filename, follow_symlinks=False)
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'PRESERVED_FILE_METADATA_UNSAFE')
            file_metadata[filename] = {'uid': info.st_uid, 'gid': info.st_gid,
                                       'mode': stat.S_IMODE(info.st_mode), 'links': info.st_nlink}
        self.bindings['preservation_file_metadata'] = file_metadata
        self.bindings['preservation_sha256'] = digest(json.dumps({'hashes': hashes, 'metadata': file_metadata},
            sort_keys=True, separators=(',', ':')).encode())
        if observe_only:
            require(self.held and getattr(self,'read_only_admission',False), 'LOCKED_READONLY_OBSERVATION_REQUIRED')
            return canonical_preservation(self.bindings)
        path = self.state / 'preservation.json'
        if path.exists():
            baseline = self._bound()
            require('volume_objects' in baseline and baseline.get('preservation_schema_version') == PRESERVATION_VERSION and 'database_fingerprint' in baseline, 'LEGACY_COMPLETE_BASELINE_REQUIRES_APPROVED_IMPORT')
            try: require_same(baseline, self.bindings)
            except PreservationRefused as error:
                raise HostRefused(str(error)) from None
            # Preserve both the exact original bytes and its recorded identity.
            # A normalized view is comparison-only, never a rebaseline.
            self.bindings = baseline
        else:
            self.bindings = canonical_preservation(self.bindings)
            write(path, (json.dumps(self.bindings, sort_keys=True, indent=2) + '\n').encode())
        return self.bindings

    def _bound(self):
        binding=getattr(self,'legacy_import_binding',None)
        if binding is None:
            return super()._bound()
        from legacy_import import load_extension
        identity={'transaction_id':self.contract['transaction_id'],'site':SITE,
            'from_release':self.model['from_release'],'to_release':self.model['release'],
            'contract_sha256':digest(read(self.package/'REPLACEMENT.json'))}
        value=load_extension(binding,state=self.state,identity=identity,package=self.package)
        self.bindings=value['complete_snapshot']
        return self.bindings

    def verify_pre_fence_no_effects(self):
        if not getattr(self,'legacy_import_binding',None):
            return super().verify_pre_fence_no_effects()
        require(not getattr(self,'read_only_admission',False),'READONLY_IMPORT_ALREADY_ACTIVE')
        self.read_only_admission=True
        try:return super().verify_pre_fence_no_effects()
        finally:self.read_only_admission=False

    def revalidate_prepared(self):
        if getattr(self,'legacy_import_binding',None):
            import base64
            from legacy_import import load_extension
            from update_metadata import StatePublisher
            b=self._bound()
            identity={'transaction_id':self.contract['transaction_id'],'site':SITE,
                'from_release':self.model['from_release'],'to_release':self.model['release'],
                'contract_sha256':digest(read(self.package/'REPLACEMENT.json'))}
            extension=load_extension(self.legacy_import_binding,state=self.state,identity=identity,package=self.package)
            original=json.loads(base64.b64decode(extension['original_metadata_base64'],validate=True))
            publisher=StatePublisher(Path('/'),self.contract['transaction_id'])
            current=publisher.status(SITE)
            require(current['phase']=='PREPARED' and not current['fenced'] and current['files']==original['files'] and
                all(current['actual_sha256'][key]==item['old_sha256'] and publisher._read(publisher.targets[key])[1]==item['old_mode']
                    for key,item in original['files'].items()),'IMPORTED_METADATA_COHORT_OR_MODE_CHANGED')
        return super().revalidate_prepared()

    def observe_legacy_import(self):
        """Collect new observations without staging, loading images or rewriting state."""
        require(self.held, 'GLOBAL_IMPORT_LOCK_REQUIRED')
        require(not getattr(self,'read_only_admission',False), 'READONLY_IMPORT_ALREADY_ACTIVE')
        fence=Path(FENCE)
        guard=UNIT_FILE.parent/(UNIT+'.d')/'50-darshan-update-fence.conf'
        require(all(not p.exists() and not p.is_symlink() for p in (fence,guard)),
                'PRE_FENCE_GUARD_OR_MAINTENANCE_ALREADY_EXISTS')
        require(all(not (self.state/name).exists() and not (self.state/name).is_symlink()
                    for name in ('database-split.json','valkey-reset-url','valkey-reset-contract.json',
                                 'bootstrap-admission.json','ordinary-authority.json','rollback-entry')),
                'PRE_FENCE_EFFECT_SIDECAR_PRESENT')
        self.read_only_admission=True
        try:
            self._verify_unit()
            self._actual_admission()
            others=self.postgres_before.get('other_databases')
            require(isinstance(others,list) and all(isinstance(item,dict) for item in others),
                    'COMPLETE_DATABASE_OBJECT_OBSERVATION_REQUIRED')
            require(all(self.contract[name] not in {item.get('name') for item in others}
                        for name in ('retired_database','failed_database')),
                    'PRE_FENCE_RETIRED_OR_FAILED_DATABASE_PRESENT')
            return self.capture_preservation(observe_only=True)
        finally:
            self.read_only_admission=False

    def _active_bootstrap_entry(self):
        """Keep original signed bootstrap bytes, route guards to current source."""
        require(self.held and getattr(self,'legacy_import_binding',None), 'ACTIVE_IMPORTED_CHILD_REQUIRED')
        self._bound()  # Includes the immutable current-source provenance binding.
        original=read(self.package/'activate-replacement-database.sh')
        source=original.decode()
        call='python3 ./replacement_host.py check-bootstrap-admission --state "$state" --package "$package_root"'
        directory='cd "$(dirname "$0")"'
        require(source.count(call)==2 and source.count(directory)==1,
                'ORIGINAL_BOOTSTRAP_ADMISSION_ANCHORS_CHANGED')
        controller=Path(__file__).resolve()
        replacement='python3 -I '+shlex.quote(str(controller))+' check-bootstrap-admission --state "$state" --package "$package_root"'
        rendered=source.replace(call,replacement).replace(directory,'cd '+shlex.quote(str(self.package))).encode()
        target=self.state/'bootstrap-entry.v1.sh'
        if target.exists() or target.is_symlink():
            require(read(target,private=True)==rendered and not target.stat().st_mode&0o222,
                    'EXISTING_ACTIVE_BOOTSTRAP_DIFFERS')
        else:
            fd=os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o500)
            try:
                view=memoryview(rendered)
                while view:
                    count=os.write(fd,view);require(count>0,'BOOTSTRAP_ENTRY_SHORT_WRITE');view=view[count:]
                os.fchmod(fd,0o500);os.fsync(fd)
            finally:os.close(fd)
            fd=os.open(target.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fsync(fd)
            finally:os.close(fd)
        from legacy_import import immutable_record
        provenance={'schema_version':1,'kind':'ACTIVE_CHILD_BOOTSTRAP_ADMISSION_ROUTING',
            'transaction_id':self.contract['transaction_id'],'journal':str(self.active_journal_path),
            'legacy_import':dict(self.legacy_import_binding),'original_sha256':digest(original),
            'rendered_sha256':digest(rendered),'current_controller_sha256':digest(read(controller)),
            'admission_invocations':2,'original_signed_package_modified':False}
        receipt=immutable_record(self.state/'bootstrap-entry.v1.provenance.json',provenance)
        return target,receipt

    def bootstrap_fresh_roles(self):
        if not getattr(self,'legacy_import_binding',None):
            return super().bootstrap_fresh_roles()
        # Identical engine-owned effect sequence; only the two admission calls
        # need current child-aware code instead of historical parent-only code.
        b=self._locked_effect()
        split=json.loads(read(self.state/'database-split.json',private=True))
        require(self.verify_database_split(split),'FRESH_EMPTY_DATABASE_REQUIRED_BEFORE_FIRST_BOOTSTRAP')
        ordinary={key:b['ordinary_authority'][key] for key in ('version','deployment_id','generation','epoch')}
        write(self.state/'ordinary-authority.json',json.dumps(ordinary).encode())
        admission={'transaction_id':self.contract['transaction_id'],'site':SITE,'release':self.model['release'],
            'old_oid':split['old_oid'],'new_oid':split['new_oid'],'live_authority':b['live_authority'],
            'manifest_sha256':self.expected_manifest_sha256}
        write(self.state/'bootstrap-admission.json',json.dumps(admission).encode())
        entry,receipt=self._active_bootstrap_entry()
        for role in ROLES:self._role(self.new,role,'./prepare-host.sh')
        self.command(['bash',entry,str(self.state)],env=dict(os.environ,DARSHAN_UPDATE_RESTART_POLICY='no'))
        return {'active_child_bootstrap_provenance':receipt,'original_signed_package_modified':False}

    @contextmanager
    def borrow_global_lock(self, owner):
        """New-release preparation shares the exact fixed-site lock already held.

        No second flock or unlocked flag override is exposed to a CLI. Both
        adapters are trusted fixed-site instances constructed by the controller;
        borrowing never releases the owner's lock or grants effects by itself.
        """
        require(isinstance(owner, LinuxReplacementHost) and owner is not self and
                owner.held is True and self.held is False and
                type(getattr(owner, '_global_lock_fd', None)) is int and
                owner.model.get('site') == self.model.get('site') == SITE and
                owner.model.get('from_release') == self.model.get('from_release') == OLD_RELEASE,
                'EXACT_HELD_SITE_LOCK_REQUIRED')
        self.held = True
        self._global_lock_fd = owner._global_lock_fd
        try:
            yield
        finally:
            del self._global_lock_fd
            self.held = False

    def reuse_supersession_bindings(self, owner, baseline):
        """Reuse the original exact protected URL, not a relocated secret copy."""
        require(self.held and owner.held and isinstance(owner, LinuxReplacementHost) and
                self.state != owner.state and self.contract.get('security_preservation') == 'retain-existing-security-v1',
                'LOCKED_SECURITY_PRESERVING_SUPERSESSION_REQUIRED')
        path = owner.state / 'valkey-url'
        if self.contract.get('supersedes_transaction_id') is not None:
            require(self.contract['supersedes_transaction_id'] == R2_TRANSACTION and owner.state == R2_STATE,
                    'CANONICAL_ORIGINAL_R2_STATE_REQUIRED')
        require(baseline.get('valkey_url_file') == str(path) and owner.valkey_url_file == path,
                'CANONICAL_ORIGINAL_VALKEY_BINDING_REQUIRED')
        # read(private=True) validates ownership, links and mode. _bind_valkey_url
        # then compares these exact bytes to the normalized existing role secret.
        read(path, private=True)
        self._supersession_valkey_url = path
        return True

    @contextmanager
    def global_lock(self):
        require(not self.held, 'GLOBAL_LOCK_ALREADY_HELD')
        fd = os.open('/var/lock/darshan-single-vm-' + SITE + '.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and
                    not info.st_mode & 0o077, 'UNSAFE_GLOBAL_LOCK')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB); self.held = True
            self._global_lock_fd = fd
            yield
        finally:
            if getattr(self, '_global_lock_fd', None) == fd:
                del self._global_lock_fd
            self.held = False; os.close(fd)

    def install_persistent_unit_guard(self):
        require(self.held, 'GLOBAL_LOCK_REQUIRED')
        guard = ('[Service]\nExecStartPre=/usr/bin/test ! -e ' + FENCE +
                 '\nExecStartPre=/usr/bin/test ! -L ' + FENCE + '\n').encode()
        path = Path('/etc/systemd/system') / (UNIT + '.d') / '50-darshan-update-fence.conf'
        if path.exists() or path.is_symlink(): require(read(path) == guard, 'EXISTING_UNIT_GUARD_DIFFERS')
        else: write(path, guard, 0o644)
        self.command(['systemctl', 'daemon-reload'])
        properties = self.command(['systemctl', 'show', UNIT, '-p', 'DropInPaths', '-p', 'ExecStartPre'])
        require(str(path) in properties and FENCE in properties and '! -e' in properties and '! -L' in properties,
                'PERSISTENT_UNIT_GUARD_NOT_VERIFIED')
        return {'verified': True, 'receipt_sha256': digest(guard)}

    def guarded_manager_bytes(self): return read(self.package / 'manage-single-vm.sh')

    _required = staticmethod(require)
    _read_protected = staticmethod(read)
    _save_protected = staticmethod(write)
    def _load_module(self, name, filename):
        return self._sealed_module(name, filename)


def check_bootstrap_admission(state, package):
    from replacement_control import validate_bootstrap_admission
    return validate_bootstrap_admission(state, package)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['check-bootstrap-admission'])
    parser.add_argument('--state', required=True); parser.add_argument('--package', required=True)
    args = parser.parse_args()
    try:
        check_bootstrap_admission(Path(args.state), Path(args.package))
    except Exception as error:
        print(json.dumps({'status': 'BLOCKED', 'reason': str(error) if isinstance(error, HostRefused) else type(error).__name__,
                          'target_activation_performed': False}))
        raise SystemExit(2)

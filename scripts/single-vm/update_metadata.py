"""Durable metadata publication for the guarded single-VM updater.

Internal API only: the orchestrator owns signed inputs, real health admission,
its global lifecycle lock and migration classification. This module never
starts services, changes release directories or restores a database. ``root``
is a filesystem anchor; owned temporary anchors exercise identical file/fsync
operations in tests. Production orchestration must run as root.
"""
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid


class MetadataRefused(Exception):
    pass


def require(value, message):
    if not value:
        raise MetadataRefused(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


class StatePublisher:
    def prepare_creation(self, site, new_model, new_manager, new_release):
        """Prepare absent metadata only; never adopt or erase an installed site."""
        state=self.root/'var/lib/darshan/single-vm'/site
        installed=self.root/'opt/darshan/single-vm'/site
        self._mkdir(state);self._mkdir(installed);self._select(site)
        with self._locked():
            self._own_fence(required=False)
            proposed={'model':new_model,'manager':new_manager,'release':new_release}
            model=json.loads(new_model)
            require(model.get('site')==site and model.get('release')==new_release.decode().strip(),
                    'CREATION_MODEL_BINDING_MISMATCH')
            if self.record.exists():
                record=self._load()
                require(record.get('creation') is True and all(digest(proposed[k])==v['new_sha256'] for k,v in record['files'].items()),
                        'CREATION_INTENT_CHANGED')
                return record
            require(all(not p.exists() and not p.is_symlink() for p in self.targets.values()),'FRESH_METADATA_MUST_BE_ABSENT')
            record={'schema_version':1,'site':site,'transaction_id':self.transaction_id,'creation':True,
                    'phase':'PREPARED','from_release':'EMPTY','to_release':model['release'],'files':{}}
            for key,data in proposed.items():
                record['files'][key]={'old_sha256':digest(b''),'new_sha256':digest(data),'old_mode':0o600,
                                      'new_mode':0o750 if key=='manager' else 0o640}
            intent=self.updates/(self.transaction_id+'.creation.json')
            if intent.exists():require(self._json(intent)==record,'CREATION_INTENT_CHANGED')
            else:
                require(not self.tx.exists(),'INCOMPLETE_CREATION_REQUIRES_REVIEW')
                self._replace(intent,(json.dumps(record,sort_keys=True)+'\n').encode(),0o600)
            self._mkdir(self.tx)
            for key,data in proposed.items():
                for version,value in (('old',b''),('new',data)):
                    path=self.tx/(key+'.'+version)
                    if path.exists() or path.is_symlink():require(self._read(path)==(value,0o600),'CREATION_SNAPSHOT_CHANGED')
                    else:self._replace(path,value,0o600)
            self._save(record)
            return record

    def publish_creation(self, site, acceptance):
        self._select(site)
        with self._locked():
            record=self._load()
            require(record.get('creation') is True and record['phase'] in ('PREPARED','PUBLISHING','COMMITTED'),
                    'CREATION_PUBLICATION_STATE_REQUIRED')
            require(acceptance.get('status')=='PASS' and acceptance.get('transaction_id')==self.transaction_id and
                    acceptance.get('to_release')==record['to_release'],'CREATION_COHORT_ACCEPTANCE_REQUIRED')
            for key,path in self.targets.items():
                if path.exists() or path.is_symlink():
                    value,mode=self._read(path)
                    require(digest(value)==record['files'][key]['new_sha256'] and mode==record['files'][key]['new_mode'],'FOREIGN_CREATION_METADATA')
            record['phase']='PUBLISHING';self._save(record)
            for key,path in self.targets.items():
                self._replace(path,self._read(self.tx/(key+'.new'))[0],record['files'][key]['new_mode'])
            record['phase']='COMMITTED';self._save(record)
            return {'status':'PASS','to_release':record['to_release']}

    def restore_creation(self, site):
        self._select(site)
        with self._locked():
            record=self._load();require(record.get('creation') is True,'CREATION_RECOVERY_ONLY')
            for key,path in self.targets.items():
                if path.exists() or path.is_symlink():
                    value,mode=self._read(path)
                    require(digest(value)==record['files'][key]['new_sha256'] and mode==record['files'][key]['new_mode'],'FOREIGN_CREATION_METADATA')
            record['phase']='RESTORING';self._save(record)
            for key,path in self.targets.items():
                if path.exists():
                    path.unlink();self._sync_dir(path.parent)
            record['phase']='RESTORED';self._save(record)
            return {'status':'PASS','scope':'OWNED_CREATION_METADATA_ONLY','retained_data':True}
    def __init__(self, root: Path, transactionId: str):
        require(isinstance(transactionId, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}', transactionId), 'INVALID_TRANSACTION_ID')
        self.root = Path(root).absolute()
        self.transaction_id = transactionId
        self._directory(self.root)
        if self.root == Path('/'):
            require(os.geteuid() == 0, 'PRODUCTION_REQUIRES_ROOT')
        self.site = None

    def _directory(self, path):
        # Reject linked ancestors as well as the final directory. Mapped trees
        # belong to the caller and cannot be written by another UID/group.
        for ancestor in (path, *path.parents):
            require(not ancestor.is_symlink(), 'LINKED_DIRECTORY')
            if ancestor == self.root or self.root in ancestor.parents:
                info = ancestor.stat()
                require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
                        and not info.st_mode & 0o022, 'UNSAFE_DIRECTORY_ANCESTOR')
        info = path.stat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o022, 'UNSAFE_DIRECTORY')

    def _mkdir(self, path):
        if path == self.root:
            self._directory(path)
            return
        require(path.is_relative_to(self.root), 'PATH_ESCAPES_ROOT')
        if not path.exists():
            self._mkdir(path.parent)
            path.mkdir(mode=0o700)
            self._sync_dir(path.parent)
        self._directory(path)

    def _sync_dir(self, path):
        self._directory(path)
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def _read(self, path):
        self._directory(path.parent)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and not info.st_mode & 0o022, 'UNSAFE_FILE')
            require(info.st_size <= 4 * 1024 * 1024, 'METADATA_TOO_LARGE')
            with os.fdopen(os.dup(fd), 'rb') as stream:
                data = stream.read(4 * 1024 * 1024 + 1)
            require(len(data) <= 4 * 1024 * 1024, 'METADATA_TOO_LARGE')
            return data, stat.S_IMODE(info.st_mode)
        finally:
            os.close(fd)

    def _replace(self, path, data, mode):
        self._directory(path.parent)
        # An existing unsafe file must be preserved for investigation.
        if path.exists() or path.is_symlink():
            self._read(path)
        temporary = path.parent / ('.metadata-' + uuid.uuid4().hex)
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            view = memoryview(data)
            while view:
                written = os.write(fd, view)
                require(written > 0, 'SHORT_WRITE')
                view = view[written:]
            os.fchmod(fd, mode)
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(temporary, path)
        self._sync_dir(path.parent)

    def _json(self, path):
        try:
            value = json.loads(self._read(path)[0])
        except (ValueError, TypeError):
            raise MetadataRefused('INVALID_METADATA_RECORD')
        require(isinstance(value, dict), 'INVALID_METADATA_RECORD')
        return value

    def _save(self, record):
        self._replace(self.record, (json.dumps(record, sort_keys=True, indent=2) + '\n').encode(), 0o600)

    def _select(self, site):
        require(isinstance(site, str) and re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', site), 'INVALID_SITE')
        require(self.site in (None, site), 'SITE_CHANGED')
        self.site = site
        state = self.root / 'var/lib/darshan/single-vm' / site
        installed = self.root / 'opt/darshan/single-vm' / site
        self._directory(state)
        self._directory(installed)
        self.fence = state / 'update-maintenance.json'
        self.updates = state / 'metadata-transactions'
        self.tx = self.updates / self.transaction_id
        self.record = self.tx / 'record.json'
        self.targets = {'model': installed / 'SINGLE_VM.json', 'manager': installed / 'manage-single-vm.sh', 'release': state / 'release'}

    @contextmanager
    def _locked(self):
        self._mkdir(self.updates)
        path = self.updates / 'publisher.lock'
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and not info.st_mode & 0o077, 'UNSAFE_LOCK')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield
        finally:
            os.close(fd)

    def _own_fence(self, required=True):
        if self.fence.exists() or self.fence.is_symlink():
            value = self._json(self.fence)
            require(value.get('transaction_id') == self.transaction_id and value.get('site') == self.site, 'OTHER_MAINTENANCE_FENCE')
            return True
        require(not required, 'MAINTENANCE_FENCE_REQUIRED')
        return False

    def _load(self):
        record = self._json(self.record)
        require(record.get('transaction_id') == self.transaction_id and record.get('site') == self.site, 'TRANSACTION_BINDING_CHANGED')
        for key in self.targets:
            for version in ('old', 'new'):
                data, _mode = self._read(self.tx / (key + '.' + version))
                require(_mode==0o600 and digest(data) == record['files'][key][version + '_sha256'], 'BACKUP_OR_NEW_BYTES_CHANGED')
        return record

    def _cohort(self, record, allowed, allow_guarded_manager=False):
        for key, target in self.targets.items():
            actual, _mode = self._read(target)
            identities = {(record['files'][key][version + '_sha256'],
                           record['files'][key][version + '_mode']) for version in allowed}
            if key == 'manager' and allow_guarded_manager and record.get('guarded_manager_bootstrap'):
                identities.add((record['files']['manager']['new_sha256'],
                                record['files']['manager']['new_mode']))
            require((digest(actual), _mode) in identities, 'INSTALLED_METADATA_CHANGED')

    def prepare(self, site, new_model: bytes, new_manager: bytes, new_release: bytes):
        self._select(site)
        require(all(isinstance(data, bytes) and 0 < len(data) <= 4 * 1024 * 1024 for data in (new_model, new_manager, new_release)), 'INVALID_NEW_BYTES')
        try:
            model = json.loads(new_model)
            release = new_release.decode().strip()
        except (ValueError, UnicodeError):
            raise MetadataRefused('INVALID_NEW_MODEL')
        require(isinstance(model, dict) and model.get('site') == site and model.get('release') == release and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', release), 'NEW_MODEL_RELEASE_MISMATCH')
        with self._locked():
            self._own_fence(required=False)
            proposed = {'model': new_model, 'manager': new_manager, 'release': new_release}
            if self.record.exists():
                record = self._load()
                require(all(digest(proposed[key]) == record['files'][key]['new_sha256'] for key in proposed), 'NEW_BYTES_CHANGED')
                return record
            # Intent lives outside the snapshot directory and is durable before
            # that directory exists. A hard kill can therefore resume preparation
            # without replacing any original snapshot bytes.
            intent_path = self.updates / (self.transaction_id + '.preparation.json')
            if intent_path.exists():
                intent = self._json(intent_path)
                require(intent.get('site') == site and intent.get('transaction_id') == self.transaction_id and
                        intent.get('to_release') == release and set(intent.get('files', {})) == set(self.targets),
                        'PREPARATION_INTENT_BINDING_CHANGED')
                require(all(digest(proposed[key]) == intent['files'][key]['new_sha256'] for key in proposed),
                        'NEW_BYTES_CHANGED')
            else:
                # Legacy partial snapshots without prior intent cannot prove what
                # was originally captured. Retain them for explicit recovery.
                require(not self.tx.exists(), 'INCOMPLETE_PREPARATION_REQUIRES_REVIEW')
                old_model = self._json(self.targets['model'])
                old_release = self._read(self.targets['release'])[0].decode().strip()
                require(old_model.get('site') == site and old_model.get('release') == old_release and old_release != release, 'OLD_MODEL_RELEASE_MISMATCH')
                intent = {'schema_version': 1, 'site': site, 'transaction_id': self.transaction_id,
                          'phase': 'PREPARED', 'from_release': old_release, 'to_release': release, 'files': {}}
                for key, target in self.targets.items():
                    old, old_mode = self._read(target)
                    intent['files'][key] = {'old_sha256': digest(old), 'new_sha256': digest(proposed[key]),
                        'old_mode': old_mode, 'new_mode': 0o750 if key == 'manager' else 0o640}
                self._replace(intent_path, (json.dumps(intent, sort_keys=True, indent=2) + '\n').encode(), 0o600)
            originals = {}
            for key, target in self.targets.items():
                originals[key], mode = self._read(target)
                require(digest(originals[key]) == intent['files'][key]['old_sha256'] and
                        mode == intent['files'][key]['old_mode'], 'ORIGINAL_METADATA_CHANGED_DURING_PREPARATION')
            self._mkdir(self.tx)
            for key in self.targets:
                for version, data in (('old', originals[key]), ('new', proposed[key])):
                    path = self.tx / (key + '.' + version)
                    if path.exists() or path.is_symlink():
                        captured, mode = self._read(path)
                        require(digest(captured) == intent['files'][key][version + '_sha256'] and mode == 0o600,
                                'PARTIAL_SNAPSHOT_CHANGED')
                    else:
                        self._replace(path, data, 0o600)
            self._save(intent)
            return intent

    def arm_fence(self, site, guarded_manager=None, *, bootstrap_guard_verified=False,
                  bootstrap_guard_receipt_sha256=None):
        """Caller holds the global manager lock and owns bootstrap admission.

        A supplied guarded manager must be the exact prepared new manager. The
        fence becomes durable first; model/release stay old until publication.
        An older manager that ignores fences needs separate systemd bootstrap
        protection from the orchestrator, including crash recovery.
        """
        require(bootstrap_guard_verified is True and isinstance(bootstrap_guard_receipt_sha256, str)
                and re.fullmatch(r'[a-f0-9]{64}', bootstrap_guard_receipt_sha256), 'VERIFIED_BOOTSTRAP_GUARD_REQUIRED')
        self._select(site)
        with self._locked():
            record = self._load()
            require(record['phase'] == 'PREPARED', 'INVALID_FENCE_PHASE')
            require(record.get('bootstrap_guard_receipt_sha256', bootstrap_guard_receipt_sha256)
                    == bootstrap_guard_receipt_sha256, 'BOOTSTRAP_GUARD_RECEIPT_CHANGED')
            if guarded_manager is not None:
                require(isinstance(guarded_manager, bytes) and digest(guarded_manager) == record['files']['manager']['new_sha256'], 'GUARDED_MANAGER_BYTES_CHANGED')
            self._cohort(record, ('old',), allow_guarded_manager=True)
            self._own_fence(required=False)
            record['bootstrap_guard_receipt_sha256'] = bootstrap_guard_receipt_sha256
            if guarded_manager is not None:
                record['guarded_manager_bootstrap'] = True
            self._save(record)
            self._replace(self.fence, (json.dumps({'site': site, 'transaction_id': self.transaction_id}) + '\n').encode(), 0o600)
            if guarded_manager is not None:
                self._replace(self.targets['manager'], guarded_manager, record['files']['manager']['new_mode'])
            return {'status': 'FENCED', 'transaction_id': self.transaction_id}

    def _clear_fence(self):
        if self._own_fence(required=False):
            self.fence.unlink()
            self._sync_dir(self.fence.parent)

    def publish_after_health(self, site, health_receipt: dict):
        self._select(site)
        with self._locked():
            record = self._load()
            require(record['phase'] in ('PREPARED', 'PUBLISHING', 'COMMITTED'), 'PUBLICATION_PHASE_REFUSED')
            require(isinstance(health_receipt, dict) and health_receipt.get('status') == 'PASS' and health_receipt.get('transaction_id') == self.transaction_id and health_receipt.get('to_release') == record['to_release'] and health_receipt.get('model_sha256') == record['files']['model']['new_sha256'], 'HEALTH_RECEIPT_BINDING_REQUIRED')
            if record['phase'] == 'COMMITTED':
                self._cohort(record, ('new',))
                self._clear_fence()
                return record
            self._own_fence()
            self._cohort(record, ('old', 'new'))
            record['phase'] = 'PUBLISHING'
            record['health_receipt'] = health_receipt
            self._save(record)
            for key, target in self.targets.items():
                self._replace(target, self._read(self.tx / (key + '.new'))[0], record['files'][key]['new_mode'])
            self._cohort(record, ('new',))
            record['phase'] = 'COMMITTED'
            self._save(record)
            self._clear_fence()
            return record

    def restore_before_migration(self, site, migration_started: bool):
        """Restore metadata only, never DB state; caller must classify uncertainty."""
        require(migration_started is False, 'POST_MIGRATION_METADATA_ROLLBACK_REFUSED')
        self._select(site)
        with self._locked():
            record = self._load()
            require(record['phase'] in ('PREPARED', 'PUBLISHING', 'RESTORING', 'RESTORED'), 'RESTORE_PHASE_REFUSED')
            if record['phase'] == 'RESTORED':
                self._cohort(record, ('old',))
                self._clear_fence()
                return record
            self._own_fence()
            self._cohort(record, ('old', 'new'))
            record['phase'] = 'RESTORING'
            self._save(record)
            for key, target in self.targets.items():
                self._replace(target, self._read(self.tx / (key + '.old'))[0], record['files'][key]['old_mode'])
            self._cohort(record, ('old',))
            record['phase'] = 'RESTORED'
            self._save(record)
            self._clear_fence()
            return record

    def bind_replacement_databases(self, site, receipt):
        """Bind separately verified OIDs; this does not verify or change a DB."""
        self._select(site)
        require(isinstance(receipt, dict) and receipt.get('status') == 'PASS' and
                type(receipt.get('old_oid')) is int and receipt['old_oid'] > 0 and
                type(receipt.get('new_oid')) is int and receipt['new_oid'] > 0 and
                receipt['old_oid'] != receipt['new_oid'], 'DISTINCT_VERIFIED_REPLACEMENT_OIDS_REQUIRED')
        names = [receipt.get('retired_database'), receipt.get('new_database')]
        require(all(isinstance(name, str) and re.fullmatch(r'[a-z][a-z0-9_]{0,62}', name)
                    and name not in ('postgres', 'template0', 'template1') for name in names)
                and names[0] != names[1], 'REPLACEMENT_DATABASE_NAMES_REQUIRED')
        binding = {key: receipt[key] for key in ('old_oid', 'new_oid', 'retired_database', 'new_database')}
        with self._locked():
            record = self._load()
            require(record['phase'] in ('PREPARED', 'PUBLISHING', 'COMMITTED'), 'DATABASE_BINDING_PHASE_REFUSED')
            require(record.get('replacement_databases', binding) == binding, 'REPLACEMENT_DATABASE_BINDING_CHANGED')
            record['replacement_databases'] = binding
            self._save(record)
            return binding

    def arm_replacement_recovery(self, site, *, bootstrap_guard_verified=False, receipt_sha256=None):
        """Fence a committed replacement before any new-site recovery effects."""
        require(bootstrap_guard_verified is True and isinstance(receipt_sha256, str)
                and re.fullmatch(r'[a-f0-9]{64}', receipt_sha256), 'VERIFIED_BOOTSTRAP_GUARD_REQUIRED')
        self._select(site)
        with self._locked():
            record = self._load()
            require(record['phase'] in ('COMMITTED', 'REPLACEMENT_RECOVERY_ARMED'), 'RECOVERY_ARM_PHASE_REFUSED')
            require(isinstance(record.get('replacement_databases'), dict), 'REPLACEMENT_DATABASE_BINDING_REQUIRED')
            require(record.get('bootstrap_guard_receipt_sha256') == receipt_sha256, 'BOOTSTRAP_GUARD_RECEIPT_CHANGED')
            self._cohort(record, ('new',))
            self._own_fence(required=False)
            self._replace(self.fence, (json.dumps({'site': site, 'transaction_id': self.transaction_id}) + '\n').encode(), 0o600)
            record['phase'] = 'REPLACEMENT_RECOVERY_ARMED'
            self._save(record)
            return record

    def restore_after_replacement_recovery(self, site, receipt):
        """Restore metadata for the untouched original OID, never downgrade schema.

        The trusted orchestrator must verify the inverse SQL, original schema,
        fresh old-cohort Media instance and health before submitting this receipt.
        """
        self._select(site)
        with self._locked():
            record = self._load()
            binding = record.get('replacement_databases')
            require(isinstance(binding, dict), 'REPLACEMENT_DATABASE_BINDING_REQUIRED')
            require(isinstance(receipt, dict) and receipt.get('kind') == 'FRESH_REPLACEMENT_RECOVERY' and
                    receipt.get('transaction_id') == self.transaction_id and receipt.get('site') == site and
                    receipt.get('restored_release') == record['from_release'] and
                    receipt.get('old_database_was_migrated') is False and receipt.get('old_cohort_health') == 'PASS' and
                    receipt.get('original_database_oid') == binding['old_oid'] and
                    receipt.get('retained_failed_database_oid') == binding['new_oid'] and
                    isinstance(receipt.get('restoration_proof_sha256'), str) and
                    re.fullmatch(r'[a-f0-9]{64}', receipt['restoration_proof_sha256']),
                    'TYPED_FRESH_REPLACEMENT_RECOVERY_RECEIPT_REQUIRED')
            require(record['phase'] in ('PREPARED', 'PUBLISHING', 'REPLACEMENT_RECOVERY_ARMED',
                                       'REPLACEMENT_RESTORING', 'REPLACEMENT_RESTORED'), 'REPLACEMENT_RECOVERY_PHASE_REFUSED')
            require(record.get('replacement_recovery_receipt', receipt) == receipt, 'RECOVERY_RECEIPT_CHANGED')
            if record['phase'] == 'REPLACEMENT_RESTORED':
                self._cohort(record, ('old',))
                self._clear_fence()
                return record
            self._own_fence()
            self._cohort(record, ('old', 'new'))
            record['replacement_recovery_receipt'] = dict(receipt)
            record['phase'] = 'REPLACEMENT_RESTORING'
            self._save(record)
            for key, target in self.targets.items():
                self._replace(target, self._read(self.tx / (key + '.old'))[0], record['files'][key]['old_mode'])
            self._cohort(record, ('old',))
            record['phase'] = 'REPLACEMENT_RESTORED'
            self._save(record)
            self._clear_fence()
            return record

    def finalize_restoration(self, site):
        """Finish already committed restoration, including an interrupted unlink.

        This never repeats inverse SQL or republishes bytes. The caller must
        re-prove original cohort/data health before allowing service finalization.
        """
        self._select(site)
        with self._locked():
            record = self._load()
            require(record['phase'] in ('RESTORED', 'REPLACEMENT_RESTORED'), 'RESTORATION_NOT_COMMITTED')
            self._cohort(record, ('old',))
            for key, target in self.targets.items():
                _data, mode = self._read(target)
                require(mode == record['files'][key]['old_mode'], 'RESTORED_METADATA_MODE_CHANGED')
            self._clear_fence()
            return {'phase': record['phase'], 'fence_cleared': True}

    def status(self, site):
        self._select(site)
        with self._locked():
            record = self._load()
            actual = {key: (None if record.get('creation') and not target.exists() and not target.is_symlink()
                            else digest(self._read(target)[0])) for key, target in self.targets.items()}
            return {'transaction_id': self.transaction_id, 'phase': record['phase'], 'actual_sha256': actual, 'files': record['files'], 'fenced': self._own_fence(required=False), 'database_rollback_performed': False}

"""Journalled same-site lifecycle with typed, separately admitted host adapters.

Only a trusted controller may construct this engine. Host methods implement
canonical guards and typed logical database operations; they are not shell
strings. Canonical replacement and descriptor-driven Linux hosts share this
engine. No CLI/test-mode flags, target discovery or implicit downgrade exists.
"""
from contextlib import contextmanager
import fcntl
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid


class ReplacementTransactionRefused(Exception):
    pass


def require(value, reason):
    if not value:
        raise ReplacementTransactionRefused(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


class ReplacementTransaction:
    EXECUTION_STEPS = {
        'fresh': ('STAGE_ROLES','CLAIM_VOLUMES','START_STORAGE','ORDINARY_AUTHORITY','INSTALL_BACKEND',
                  'START_CMS','ACCEPT_BACKEND','PROVISION_LIVE','START_MEDIA','START_OBSERVABILITY',
                  'VERIFY_COHORT','PUBLISH_METADATA','RESTORE_POLICIES'),
        'legacy-cms': ('STAGE_ROLES','CLAIM_VOLUMES','RETIRE_LEGACY','START_STORAGE','ORDINARY_AUTHORITY',
                       'INSTALL_BACKEND','START_CMS','ACCEPT_BACKEND','PROVISION_LIVE','START_MEDIA',
                       'START_OBSERVABILITY','VERIFY_COHORT','PUBLISH_METADATA','RESTORE_POLICIES'),
        'update': ('STAGE_ROLES','VERIFY_RECOVERY','ARM_GUARDS','QUIESCE_COHORT','VERIFY_FINAL_RECOVERY',
                   'START_STORAGE','OBSERVE_OBJECTS','UPGRADE_BACKEND','START_CMS','ACCEPT_BACKEND','PROVISION_LIVE','START_MEDIA',
                   'START_OBSERVABILITY','VERIFY_COHORT','PUBLISH_METADATA','RESTORE_POLICIES'),
        'reset': ('STAGE_ROLES','VERIFY_RECOVERY','ARM_GUARDS','QUIESCE_COHORT','VERIFY_FINAL_RECOVERY',
                  'START_STORAGE','BACKUP_CACHE','RESET_DATABASE','RESET_CACHE','ORDINARY_AUTHORITY','INSTALL_BACKEND','START_CMS',
                  'ACCEPT_BACKEND','PROVISION_LIVE','START_MEDIA','START_OBSERVABILITY',
                  'VERIFY_COHORT','PUBLISH_METADATA','RESTORE_POLICIES'),
    }
    def __init__(self, journal_path, identity, host, publisher):
        require(isinstance(identity, dict) and set(identity) == {
            'transaction_id', 'site', 'from_release', 'to_release', 'contract_sha256'}, 'IDENTITY_REQUIRED')
        require(all(isinstance(value, str) and value for value in identity.values()) and
                re.fullmatch(r'[a-f0-9]{64}', identity['contract_sha256']) and
                identity['from_release'] != identity['to_release'], 'INVALID_IDENTITY')
        self.path = Path(journal_path).absolute()
        self.identity, self.host, self.publisher = dict(identity), host, publisher
        self.site = identity['site']

    def _protected_parent(self):
        for path in (self.path.parent, *self.path.parent.parents):
            require(not path.is_symlink(), 'LINKED_JOURNAL_PARENT')
        info = self.path.parent.stat()
        require(info.st_uid == os.geteuid() and stat.S_ISDIR(info.st_mode) and
                not info.st_mode & 0o077, 'PROTECTED_JOURNAL_DIRECTORY_REQUIRED')

    @contextmanager
    def _locked(self):
        self._protected_parent()
        fd = os.open(self.path.with_suffix(self.path.suffix + '.lock'),
                     os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
                    info.st_nlink == 1 and not info.st_mode & 0o077, 'UNSAFE_JOURNAL_LOCK')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield
        finally:
            os.close(fd)

    def _load(self):
        fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
                    info.st_nlink == 1 and not info.st_mode & 0o077 and info.st_size <= 1048576,
                    'UNSAFE_JOURNAL')
            with os.fdopen(os.dup(fd), 'rb') as stream:
                raw = stream.read(1048577)
        finally:
            os.close(fd)
        try:
            record = json.loads(raw)
        except (ValueError, UnicodeError):
            raise ReplacementTransactionRefused('CORRUPT_JOURNAL')
        require(isinstance(record, dict) and record.get('identity') == self.identity, 'JOURNAL_IDENTITY_CHANGED')
        checksum = record.pop('sha256', None)
        require(sha(json.dumps(record, sort_keys=True, separators=(',', ':')).encode()) == checksum,
                'CORRUPT_JOURNAL')
        return record

    def _save(self, record, phase):
        require(not self.path.is_symlink(), 'LINKED_JOURNAL_REFUSED')
        record['phase'] = phase
        record['updated_utc'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        record['sequence'] = record.get('sequence', -1) + 1
        value = dict(record)
        value['sha256'] = sha(json.dumps(record, sort_keys=True, separators=(',', ':')).encode())
        raw = (json.dumps(value, sort_keys=True, indent=2) + '\n').encode()
        require(len(raw) <= 1048576, 'JOURNAL_TOO_LARGE')
        temporary = self.path.parent / ('.replacement-' + uuid.uuid4().hex)
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            view = memoryview(raw)
            while view:
                count = os.write(fd, view)
                require(count > 0, 'JOURNAL_SHORT_WRITE')
                view = view[count:]
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(temporary, self.path)
        directory = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)

    def _continuation_file(self):
        return self.path.with_name(self.path.name + '.continuation.json')

    def _read_continuation(self, path, *, expected_identity=None):
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and
                    not info.st_mode & 0o077 and info.st_size <= 65536, 'UNSAFE_CONTINUATION_AUTHORITY')
            with os.fdopen(os.dup(fd), 'rb') as f: value = json.loads(f.read(65537))
        finally: os.close(fd)
        require(value.get('identity') == (self.identity if expected_identity is None else expected_identity),
                'CONTINUATION_AUTHORITY_IDENTITY_CHANGED')
        return value

    def _require_effect_authority(self, record):
        # A retained parent journal is evidence only after a continuation exists.
        marker = self._continuation_file()
        require(not marker.exists() and not marker.is_symlink(), 'TRANSACTION_SUPERSEDED_BY_CONTINUATION')
        parent = record.get('continuation_parent')
        if parent:
            original_path = Path(parent['path'])
            authority = self._read_continuation(original_path.with_name(original_path.name + '.continuation.json'))
            require(authority.get('child_path') == str(self.path) and authority.get('parent_sha256') == parent['sha256'],
                    'CHILD_CONTINUATION_NOT_ACTIVE')
            require(sha(original_path.read_bytes()) == parent['sha256'], 'CONTINUATION_PARENT_CHANGED')
        supersession = record.get('supersession_parent')
        require(not getattr(self.host, 'contract', {}).get('supersedes_transaction_id') or supersession is not None,
                'SIGNED_SUPERSESSION_PARENT_AUTHORITY_REQUIRED')
        if supersession is not None:
            self._require_supersession_authority(supersession)
        for extension in (record.get('legacy_import'), record.get('supersession_readmission')):
          if extension is not None:
            require(isinstance(extension, dict) and set(extension) == {'path', 'sha256'} and
                    isinstance(extension['path'], str) and Path(extension['path']).is_absolute() and
                    re.fullmatch(r'[a-f0-9]{64}', str(extension['sha256'])), 'LEGACY_IMPORT_BINDING_REQUIRED')
            path = Path(extension['path'])
            require(all(not item.is_symlink() for item in (path, *path.parents)), 'LINKED_LEGACY_IMPORT')
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                info = os.fstat(fd)
                require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and
                        not info.st_mode & 0o077 and info.st_size <= 4*1024*1024, 'UNSAFE_LEGACY_IMPORT')
                with os.fdopen(os.dup(fd), 'rb') as stream: raw = stream.read(4*1024*1024+1)
            finally: os.close(fd)
            require(sha(raw) == extension['sha256'], 'LEGACY_IMPORT_EXTENSION_CHANGED')

    def _require_supersession_authority(self, parent):
        """A different release never inherits the failed release's identity.

        This is a separate, immutable parent authority sidecar, not a rewrite of
        the old journal or the old prepared metadata.  An orphan child prepared
        before its authority is published cannot perform even its first effect.
        """
        require(isinstance(parent, dict) and set(parent) == {
            'path', 'sha256', 'identity', 'policy_sha256'}, 'SUPERSESSION_PARENT_BINDING_REQUIRED')
        original_path = Path(parent['path'])
        require(original_path.is_absolute() and original_path != self.path and
                all(not p.is_symlink() for p in (original_path, *original_path.parents)) and
                re.fullmatch(r'[a-f0-9]{64}', str(parent['sha256'])) and
                re.fullmatch(r'[a-f0-9]{64}', str(parent['policy_sha256'])),
                'SUPERSESSION_PARENT_BINDING_REQUIRED')
        old_identity = parent['identity']
        require(isinstance(old_identity, dict) and set(old_identity) == set(self.identity) and
                old_identity['site'] == self.site and
                old_identity['from_release'] == self.identity['from_release'] and
                old_identity['transaction_id'] != self.identity['transaction_id'] and
                old_identity['to_release'] != self.identity['to_release'],
                'DISTINCT_SAME_SITE_SUPERSESSION_REQUIRED')
        original = ReplacementTransaction(original_path, old_identity, self.host, self.publisher)
        original._protected_parent()
        old = original._load()
        require(sha(original_path.read_bytes()) == parent['sha256'] and
                old['phase'] == 'FAILED_PRE_DATABASE' and not old.get('last_effect') and
                old.get('database_mutation_started') is False and old.get('database_split') is None and
                old.get('metadata_committed') is False and not old.get('effect_receipts'),
                'SUPERSESSION_ORIGINAL_CHANGED')
        authority = self._read_continuation(original._continuation_file(), expected_identity=old_identity)
        require(authority == {'schema_version': 2, 'kind': 'PRE_FENCE_RELEASE_SUPERSESSION',
            'identity': old_identity, 'parent_sha256': parent['sha256'],
            'child_path': str(self.path), 'child_identity': self.identity,
            'policy_sha256': parent['policy_sha256']}, 'SUPERSESSION_CHILD_NOT_ACTIVE')

    def _effect(self, record, phase, callback):
        self._require_effect_authority(record)
        record['last_effect'] = phase
        self._save(record, phase + '_STARTED')
        result = callback()
        # Retain typed outcomes for crash reconciliation before later bindings.
        json.dumps(result, allow_nan=False)
        record.setdefault('effect_receipts', {})[phase] = result
        self._save(record, phase + '_DONE')
        return result

    def prepare(self):
        """Complete verification/password/preservation capture before effects."""
        with self._locked():
            if self.path.exists() or self.path.is_symlink():
                record = self._load()
                require(record['phase'] == 'PREPARED', 'EXISTING_TRANSACTION_REQUIRES_STATUS_OR_RECOVERY')
                return record
            verified = self.host.verify_inputs()
            require(isinstance(verified, dict) and verified.get('status') == 'PASS' and
                    verified.get('contract_sha256') == self.identity['contract_sha256'], 'INPUT_ADMISSION_FAILED')
            require(self.host.prepare_admin_input() is True, 'ADMIN_INPUT_NOT_PREPARED')
            preservation = self.host.capture_preservation()
            require(isinstance(preservation, dict) and preservation.get('status') == 'PASS' and
                    type(preservation.get('old_database_oid')) is int and preservation['old_database_oid'] > 0 and
                    type(preservation.get('valkey_db_index')) is int and preservation['valkey_db_index'] >= 0 and
                    isinstance(preservation.get('old_media_instance'), str) and preservation['old_media_instance'] and
                    re.fullmatch(r'[a-f0-9]{64}', str(preservation.get('preservation_sha256', ''))), 'PRESERVATION_CAPTURE_REQUIRED')
            record = {'schema_version': 1, 'identity': self.identity,
                      'preservation': {key: preservation[key] for key in (
                          'old_database_oid', 'valkey_db_index', 'old_media_instance', 'preservation_sha256')},
                      'database_mutation_started': False, 'database_split': None,
                      'metadata_committed': False, 'error_class': None}
            self._save(record, 'SNAPSHOTTING_METADATA')
            metadata = self.publisher.prepare(self.site, verified['model'], verified['manager'], verified['release'])
            require(metadata['to_release'] == self.identity['to_release'] and
                    metadata['from_release'] == self.identity['from_release'], 'METADATA_RELEASE_BINDING_FAILED')
            record['new_model_sha256'] = metadata['files']['model']['new_sha256']
            self._save(record, 'PREPARED')
            return record

    def apply(self):
        """Never retries uncertain destructive calls or automatically starts old roles."""
        with self._locked():
            record = self._load()
            self._require_effect_authority(record)
            require(record['phase'] in ('PREPARED', 'PRE_FENCE_CONTINUATION_ADMITTED'), 'UNCERTAIN_OR_COMPLETED_TRANSACTION_REQUIRES_REVIEW')
            parent = record.get('continuation_parent')
            if parent:
                original = ReplacementTransaction(parent['path'], self.identity, self.host, self.publisher)
                require(sha(Path(parent['path']).read_bytes()) == parent['sha256'] and
                        original._load()['phase'] == parent['phase'], 'CONTINUATION_PARENT_CHANGED')
            try:
                with self.host.global_lock():
                    require(self.host.revalidate_prepared() is True, 'PREPARED_HOST_BINDING_CHANGED')
                    guard = self._effect(record, 'PERSISTENT_UNIT_GUARD', self.host.install_persistent_unit_guard)
                    require(isinstance(guard, dict) and guard.get('verified') is True and
                            re.fullmatch(r'[a-f0-9]{64}', str(guard.get('receipt_sha256', ''))), 'PERSISTENT_GUARD_REQUIRED')
                    guarded_manager = self.host.guarded_manager_bytes()
                    self._effect(record, 'ARM_MAINTENANCE_FENCE', lambda: self.publisher.arm_fence(
                        self.site, guarded_manager, bootstrap_guard_verified=True,
                        bootstrap_guard_receipt_sha256=guard['receipt_sha256']))
                    restart = self._effect(record, 'DISABLE_OLD_RESTART_POLICIES', self.host.capture_and_disable_old_restart_policies)
                    require(isinstance(restart, dict) and restart.get('all_exact_owned_restart_no') is True,
                            'OLD_RESTART_POLICIES_NOT_FENCED')
                    stopped = self._effect(record, 'STOP_OLD_NONSTORAGE', lambda: self.host.stop_owned_nonstorage(skip_ended_media=True))
                    require(isinstance(stopped, dict) and stopped.get('ended_media_restarted') is False and
                            stopped.get('all_old_nonstorage_stopped') is True, 'OLD_COHORT_NOT_QUIESCED')
                    if getattr(self.host, 'security_identity_required', lambda: False)():
                        security = self._effect(record, 'CAPTURE_PAIRING_SECURITY', self.host.capture_pairing_security)
                        require(isinstance(security, dict) and set(security) == {'schema_version', 'kind', 'identity',
                                'context_sha256', 'packet_sha256', 'rows_sha256', 'row_counts'} and
                                type(security.get('schema_version')) is int and security['schema_version'] == 1 and
                                security.get('kind') == 'SECURITY_EXPORT_BOUND_TO_REPLACEMENT' and
                                security.get('identity') == self.identity and
                                all(re.fullmatch(r'[a-f0-9]{64}', str(security.get(key))) for key in
                                    ('context_sha256', 'packet_sha256', 'rows_sha256')) and
                                isinstance(security.get('row_counts'), dict) and bool(security['row_counts']) and
                                all(isinstance(k, str) and re.fullmatch(r'[a-z][a-z0-9_]{0,62}', k) and
                                    type(v) is int and v >= 0 for k, v in security['row_counts'].items()),
                                'BOUND_PAIRING_SECURITY_EXPORT_REQUIRED')
                    record['database_mutation_started'] = True
                    split = self._effect(record, 'DATABASE_REINITIALIZATION', self.host.reinitialize_application_database)
                    require(isinstance(split, dict) and split.get('old_oid') == record['preservation']['old_database_oid'] and
                            type(split.get('new_oid')) is int and split['new_oid'] > 0 and split['new_oid'] != split['old_oid'],
                            'DATABASE_SPLIT_IDENTITY_FAILED')
                    record['database_split'] = {key: split[key] for key in ('old_oid', 'new_oid')}
                    self._save(record, 'DATABASE_SPLIT_RECORDED')
                    require(self.host.verify_database_split(record['database_split']) is True, 'FRESH_DATABASE_OR_RETIRED_OID_VERIFICATION_FAILED')
                    self.publisher.bind_replacement_databases(self.site, {
                        'status': 'PASS', 'old_oid': split['old_oid'], 'new_oid': split['new_oid'],
                        'retired_database': split['retired_database'], 'new_database': split['new_database']})
                    reset = self._effect(record, 'RESET_APPROVED_VALKEY', self.host.reset_approved_valkey)
                    require(isinstance(reset, dict) and reset.get('database') == record['preservation']['valkey_db_index'] and
                            reset.get('other_database_indexes_reset') is False,
                            'SCOPED_VALKEY_RESET_VERIFICATION_FAILED')
                    if getattr(self.host, 'security_identity_required', lambda: False)():
                        namespace = getattr(self.host, 'contract', {}).get('preserve_socket_auth_namespace')
                        require(isinstance(namespace, str) and namespace and
                            reset.get('scope') == 'APPROVED_DATABASE_INDEX_APPLICATION_KEYS_ONLY' and
                            type(reset.get('after_application_keys')) is int and reset['after_application_keys'] == 0 and
                            type(reset.get('after_keys')) is int and type(reset.get('preserved_security_keys')) is int and
                            reset['after_keys'] == reset['preserved_security_keys'] >= 0 and
                            all(reset.get(k) is True for k in ('socket_auth_replay_preserved',
                                'security_values_unchanged', 'absolute_security_expiry_unchanged', 'strict_tls_hostname_validation')) and
                            reset.get('security_namespace_sha256') == sha(namespace.encode()) and
                            re.fullmatch(r'[a-f0-9]{64}', str(reset.get('reset_script_sha256'))),
                            'PAIRING_SECURITY_CACHE_PRESERVATION_REQUIRED')
                    else:
                        require(reset.get('after_keys') == 0, 'SCOPED_VALKEY_RESET_VERIFICATION_FAILED')
                    self._effect(record, 'BOOTSTRAP_FRESH_ROLES', self.host.bootstrap_fresh_roles)
                    health = self.host.verify_health_and_preservation()
                    self._check_health(health, record)
                    self._save(record, 'HEALTHY')
                    self._effect(record, 'PUBLISH_METADATA', lambda: self.publisher.publish_after_health(self.site, {
                        'status': 'PASS', 'transaction_id': self.identity['transaction_id'],
                        'to_release': self.identity['to_release'], 'model_sha256': record['new_model_sha256']}))
                    record['metadata_committed'] = True
                    self._save(record, 'METADATA_COMMITTED')
                    self._effect(record, 'RESTORE_NEW_RESTART_POLICIES', self.host.restore_new_restart_policies)
                # This method may call systemd; never invoke under manager's FD8.
                self._effect(record, 'FINALIZE_SERVICE', self.host.finalize_service_without_held_global_lock)
                self._save(record, 'COMMITTED')
                return record
            except BaseException as error:
                record['error_class'] = type(error).__name__
                classification = 'POST_COMMIT_REVIEW_REQUIRED' if record['metadata_committed'] else (
                    'RECOVERY_REQUIRED' if record['database_mutation_started'] else 'FAILED_PRE_DATABASE')
                self._save(record, classification)
                raise

    def _check_health(self, health, record):
        require(isinstance(health, dict) and health.get('status') == 'PASS' and
                health.get('all_six_roles_healthy') is True and health.get('preserved_identities') is True and
                health.get('media_objects_retained') is True and health.get('preservation_sha256') ==
                record['preservation']['preservation_sha256'] and isinstance(health.get('managed_media_instance'), str) and
                health['managed_media_instance'] and health['managed_media_instance'] != record['preservation']['old_media_instance'],
                'COHERENT_HEALTH_AND_PRESERVATION_REQUIRED')

    def rollback(self):
        """Replacement-only recovery of retained original OID, never schema downgrade."""
        with self._locked():
            record = self._load()
            self._require_effect_authority(record)
            pre_data_crash = record.get('database_mutation_started') is False and record['phase'] in (
                'PERSISTENT_UNIT_GUARD_STARTED', 'PERSISTENT_UNIT_GUARD_DONE',
                'ARM_MAINTENANCE_FENCE_STARTED', 'ARM_MAINTENANCE_FENCE_DONE',
                'DISABLE_OLD_RESTART_POLICIES_STARTED', 'DISABLE_OLD_RESTART_POLICIES_DONE',
                'STOP_OLD_NONSTORAGE_STARTED', 'STOP_OLD_NONSTORAGE_DONE')
            pre_data_crash = pre_data_crash or (record.get('database_mutation_started') is False and
                record['phase'] in ('CAPTURE_PAIRING_SECURITY_STARTED', 'CAPTURE_PAIRING_SECURITY_DONE'))
            recovery_crash = record['phase'] in (
                'FENCE_RECOVERY_COHORT_STARTED', 'FENCE_RECOVERY_COHORT_DONE',
                'RESTORE_ORIGINAL_DATABASE_STARTED', 'RESTORE_ORIGINAL_DATABASE_DONE',
                'ORIGINAL_DATABASE_RESTORED', 'START_ORIGINAL_ROLES_FRESH_MEDIA_DONE',
                'RESTORE_ORIGINAL_METADATA_STARTED', 'RESTORE_ORIGINAL_METADATA_DONE',
                'RESTORE_ORIGINAL_RESTART_POLICIES_STARTED', 'RESTORE_ORIGINAL_RESTART_POLICIES_DONE',
                'FINALIZE_ORIGINAL_SERVICE_STARTED', 'FINALIZE_ORIGINAL_SERVICE_DONE')
            require(pre_data_crash or recovery_crash or record['phase'] in ('FAILED_PRE_DATABASE', 'RECOVERY_REQUIRED', 'POST_COMMIT_REVIEW_REQUIRED', 'COMMITTED', 'ORIGINAL_FINALIZATION_REQUIRED'),
                    'TYPED_REPLACEMENT_RECOVERY_REVIEW_REQUIRED')
            if record.get('last_effect') == 'RESTORE_ORIGINAL_DATABASE' and not (
                    record.get('database_recovery_receipt') or record.get('effect_receipts', {}).get('RESTORE_ORIGINAL_DATABASE')):
                raise ReplacementTransactionRefused('DATABASE_RESTORATION_OUTCOME_UNKNOWN_NO_SQL_REPLAY')
            if record.get('last_effect') == 'START_ORIGINAL_ROLES_FRESH_MEDIA' and 'START_ORIGINAL_ROLES_FRESH_MEDIA' not in record.get('effect_receipts', {}):
                raise ReplacementTransactionRefused('ORIGINAL_START_OUTCOME_UNKNOWN_NO_REPLAY')
            try:
                if self.publisher.status(self.site)['phase'] in ('RESTORED','REPLACEMENT_RESTORED'):
                    return self._finish_original_finalization(record)
                with self.host.global_lock():
                    metadata_phase = self.publisher.status(self.site)['phase']
                    if metadata_phase in ('COMMITTED', 'REPLACEMENT_RECOVERY_ARMED'):
                        guard = self.host.install_persistent_unit_guard()
                        require(guard.get('verified') is True, 'PERSISTENT_GUARD_REQUIRED')
                        self.publisher.arm_replacement_recovery(self.site, bootstrap_guard_verified=True,
                                                                receipt_sha256=guard['receipt_sha256'])
                    original_started = 'START_ORIGINAL_ROLES_FRESH_MEDIA' in record.get('effect_receipts', {})
                    if not original_started:
                        require(self._effect(record, 'FENCE_RECOVERY_COHORT', self.host.fence_new_cohort_for_recovery) is True, 'RECOVERY_COHORT_NOT_FENCED')
                    if record['database_mutation_started']:
                        require(isinstance(record['database_split'], dict), 'AMBIGUOUS_DATABASE_SPLIT_REQUIRES_MANUAL_REVIEW')
                        receipt = record.get('database_recovery_receipt') or record.get('effect_receipts', {}).get('RESTORE_ORIGINAL_DATABASE')
                        if receipt is None:
                            require(record.get('last_effect') != 'RESTORE_ORIGINAL_DATABASE', 'DATABASE_RESTORATION_OUTCOME_UNKNOWN_NO_SQL_REPLAY')
                            receipt = self._effect(record, 'RESTORE_ORIGINAL_DATABASE', lambda:
                                self.host.restore_original_database(record['database_split']))
                        else:
                            require(self.host.verify_original_database_restoration(receipt) is True,
                                    'RECOVERED_DATABASE_IDENTITIES_CHANGED')
                        require(isinstance(receipt, dict) and receipt.get('scope') == 'REPLACEMENT_IDENTITY_RECOVERY_ONLY' and
                                receipt.get('old_original_never_migrated') is True and receipt.get('schema_downgrade_performed') is False and
                                receipt.get('restored_oid') == record['database_split']['old_oid'] and
                                receipt.get('retained_failed_oid') == record['database_split']['new_oid'],
                                'TYPED_REPLACEMENT_DATABASE_RECOVERY_REQUIRED')
                        record['database_recovery_receipt'] = {key: receipt[key] for key in (
                            'scope', 'old_original_never_migrated', 'schema_downgrade_performed',
                            'restored_oid', 'retained_failed_oid', 'restoration_proof_sha256')}
                        self._save(record, 'ORIGINAL_DATABASE_RESTORED')
                    else:
                        receipt = {'scope': 'PRE_DATABASE_REPLACEMENT_RECOVERY', 'restored_oid': record['preservation']['old_database_oid'],
                                   'old_original_never_migrated': True, 'schema_downgrade_performed': False}
                        require(self.host.verify_original_database_untouched(record['preservation']['old_database_oid']) is True,
                                'ORIGINAL_DATABASE_UNCHANGED_PROOF_REQUIRED')
                    if not original_started:
                        require(record.get('last_effect') != 'START_ORIGINAL_ROLES_FRESH_MEDIA', 'ORIGINAL_START_OUTCOME_UNKNOWN_NO_REPLAY')
                        self._effect(record, 'START_ORIGINAL_ROLES_FRESH_MEDIA', self.host.start_original_roles_fresh_media)
                    health = self.host.verify_original_health_and_preservation()
                    self._check_health(health, record)
                    if record['database_mutation_started']:
                        self._effect(record, 'RESTORE_ORIGINAL_METADATA', lambda:
                            self.publisher.restore_after_replacement_recovery(self.site, {
                                'kind': 'FRESH_REPLACEMENT_RECOVERY', 'transaction_id': self.identity['transaction_id'],
                                'site': self.site, 'restored_release': self.identity['from_release'],
                                'old_database_was_migrated': False, 'old_cohort_health': 'PASS',
                                'original_database_oid': receipt['restored_oid'],
                                'retained_failed_database_oid': receipt['retained_failed_oid'],
                                'restoration_proof_sha256': receipt['restoration_proof_sha256']}))
                    else:
                        self._effect(record, 'RESTORE_ORIGINAL_METADATA', lambda:
                            self.publisher.restore_before_migration(self.site, migration_started=False))
                    self._effect(record, 'RESTORE_ORIGINAL_RESTART_POLICIES', self.host.restore_original_restart_policies)
                self._effect(record, 'FINALIZE_ORIGINAL_SERVICE', self.host.finalize_service_without_held_global_lock)
                self._save(record, 'ORIGINAL_RESTORED')
                return record
            except BaseException as error:
                record['error_class'] = type(error).__name__
                phase = self.publisher.status(self.site)['phase']
                self._save(record, 'ORIGINAL_FINALIZATION_REQUIRED' if phase in ('RESTORED','REPLACEMENT_RESTORED') else 'RECOVERY_REQUIRED')
                raise

    def _finish_original_finalization(self, record):
        # Old metadata is durably restored. Do not repeat inverse SQL, stops or
        # starts after a late policy/systemd failure; re-prove and finish forward.
        with self.host.global_lock():
            state=self.publisher.status(self.site)
            require(state['phase'] in ('RESTORED','REPLACEMENT_RESTORED') and
                    all(state['actual_sha256'][key] == value['old_sha256'] for key,value in state['files'].items()),
                    'RESTORED_METADATA_BYTES_CHANGED')
            if record['database_mutation_started']:
                receipt=record.get('database_recovery_receipt')
                require(isinstance(receipt,dict) and self.host.verify_original_database_restoration(receipt) is True,
                        'ORIGINAL_RECOVERY_IDENTITIES_CHANGED')
            else:
                require(self.host.verify_original_database_untouched(record['preservation']['old_database_oid']) is True,
                        'ORIGINAL_DATABASE_IDENTITY_CHANGED')
            self._check_health(self.host.verify_original_health_and_preservation(),record)
            self.publisher.finalize_restoration(self.site)
            self._effect(record,'RESTORE_ORIGINAL_RESTART_POLICIES',self.host.restore_original_restart_policies)
        self._effect(record,'FINALIZE_ORIGINAL_SERVICE',self.host.finalize_service_without_held_global_lock)
        self._save(record,'ORIGINAL_RESTORED')
        return record

    def resume_publication_after_health(self):
        """Forward-only recovery of a known healthy metadata/policy commit.

        Never repeats database retirement, cache reset, migrations or role starts.
        Partial database/activation phases must use explicit recovery instead.
        """
        with self._locked():
            record = self._load()
            self._require_effect_authority(record)
            require(record['last_effect'] in ('PUBLISH_METADATA', 'RESTORE_NEW_RESTART_POLICIES', 'FINALIZE_SERVICE'),
                    'NOT_A_PUBLICATION_RECOVERY_PHASE')
            require(isinstance(record.get('database_split'), dict), 'VERIFIED_DATABASE_SPLIT_REQUIRED')
            with self.host.global_lock():
                health = self.host.verify_health_and_preservation()
                self._check_health(health, record)
                self.publisher.publish_after_health(self.site, {'status': 'PASS',
                    'transaction_id': self.identity['transaction_id'], 'to_release': self.identity['to_release'],
                    'model_sha256': record['new_model_sha256']})
                record['metadata_committed'] = True
                self._save(record, 'METADATA_COMMITTED')
                self._effect(record, 'RESTORE_NEW_RESTART_POLICIES', self.host.restore_new_restart_policies)
            self._effect(record, 'FINALIZE_SERVICE', self.host.finalize_service_without_held_global_lock)
            self._save(record, 'COMMITTED')
            return record

    def resume_preparation(self):
        """Complete a captured metadata intent; never discard original snapshots."""
        with self._locked():
            record = self._load()
            self._require_effect_authority(record)
            require(record['phase'] == 'SNAPSHOTTING_METADATA' and not record.get('last_effect') and
                    record.get('database_mutation_started') is False, 'NOT_A_METADATA_PREPARATION_INTERRUPTION')
            verified = self.host.verify_inputs()
            require(verified.get('status') == 'PASS' and verified.get('contract_sha256') == self.identity['contract_sha256'],
                    'INPUT_ADMISSION_FAILED')
            current = self.host.capture_preservation()
            require(all(current.get(key) == value for key, value in record['preservation'].items()),
                    'ORIGINAL_PRESERVATION_BINDING_CHANGED')
            metadata = self.publisher.prepare(self.site, verified['model'], verified['manager'], verified['release'])
            require(metadata['phase'] == 'PREPARED', 'METADATA_PREPARATION_NOT_COMPLETE')
            record['new_model_sha256'] = metadata['files']['model']['new_sha256']
            self._save(record, 'PREPARED')
            return record

    def reconcile(self):
        """Classify durable state without changing the original journal/effects.

        Read-only classification is deliberately not an activation receipt. The
        next explicit command must re-prove its own live admission under lock.
        """
        with self._locked():
            record = self._load()
            phase, last = record['phase'], record.get('last_effect')
            metadata = self.publisher.status(self.site)
            action, reason = 'BLOCKED', 'AMBIGUOUS_EFFECT_REQUIRES_TYPED_RECOVERY'
            if self._continuation_file().exists():
                action, reason = 'status', 'READ_ONLY_PARENT_SUPERSEDED_BY_CONTINUATION'
            elif phase in ('COMMITTED', 'ORIGINAL_RESTORED') and not metadata.get('fenced'):
                action, reason = 'verify', 'VERIFY_FINAL_STATE_NO_EFFECT_REPLAY'
            elif last == 'RESTORE_ORIGINAL_DATABASE' and not (record.get('database_recovery_receipt') or record.get('effect_receipts', {}).get('RESTORE_ORIGINAL_DATABASE')):
                action, reason = 'BLOCKED', 'DATABASE_RESTORATION_OUTCOME_UNKNOWN_NO_SQL_REPLAY'
            elif last == 'START_ORIGINAL_ROLES_FRESH_MEDIA' and 'START_ORIGINAL_ROLES_FRESH_MEDIA' not in record.get('effect_receipts', {}):
                action, reason = 'BLOCKED', 'ORIGINAL_START_OUTCOME_UNKNOWN_NO_REPLAY'
            elif phase == 'PREPARED':
                action, reason = 'apply', 'PREPARED_REQUIRES_LIVE_READMISSION'
            elif (phase == 'FAILED_PRE_DATABASE' and not last and
                  record.get('database_mutation_started') is False and
                  record.get('database_split') is None and record.get('metadata_committed') is False and
                  metadata['phase'] == 'PREPARED' and not metadata.get('fenced') and
                  all(metadata['actual_sha256'][key] == item['old_sha256'] for key, item in metadata['files'].items())):
                action, reason = 'fork-pre-fence-continuation', 'NO_RECORDED_EFFECT_REQUIRES_ACTUAL_NO_EFFECTS_PROOF'
            elif metadata['phase'] in ('RESTORED', 'REPLACEMENT_RESTORED'):
                action, reason = 'recover', 'FINISH_RESTORATION_AND_FENCE_CLEANUP'
            elif last in ('PUBLISH_METADATA', 'RESTORE_NEW_RESTART_POLICIES', 'FINALIZE_SERVICE') and record.get('database_split'):
                action, reason = 'resume-publication', 'VERIFY_CURRENT_COHORT_THEN_FINISH_FORWARD'
            elif phase == 'SNAPSHOTTING_METADATA':
                action, reason = 'resume-preparation', 'VERIFY_COMPLETE_METADATA_SNAPSHOT_OR_BLOCK'
            elif record.get('database_mutation_started') is False and metadata.get('fenced'):
                action, reason = 'recover', 'FENCED_PRE_DATABASE_RECOVERY'
            elif record.get('database_mutation_started') is True and record.get('database_split'):
                action, reason = 'recover', 'TYPED_DATABASE_RECOVERY_REQUIRED'
            return {'status': 'BLOCKED' if action == 'BLOCKED' else 'PASS',
                    'phase': phase, 'last_effect': last, 'next_action': action,
                    'reason': reason, 'runtime_actions_enabled': False,
                    'identity': dict(self.identity)}

    def fork_pre_fence_continuation(self, journal_path, admission=None):
        """Create a new engine journal, preserving original R2 bytes unchanged.

        This admits only a failed initial revalidation with no STARTED effect.
        The same host, locks, publisher, identity and apply engine are reused.
        No state reset, marker deletion, SQL or service operation is performed.
        """
        destination = Path(journal_path).absolute()
        require(destination != self.path, 'ORIGINAL_JOURNAL_MUST_BE_PRESERVED')
        with self._locked():
            record = self._load()
            self._require_effect_authority(record)
            require(record['phase'] == 'FAILED_PRE_DATABASE' and not record.get('last_effect') and
                    record.get('database_mutation_started') is False and
                    record.get('database_split') is None and record.get('metadata_committed') is False,
                    'NOT_A_PROVEN_PRE_FENCE_FAILURE')
            parent_bytes = self.path.read_bytes()
            with self.host.global_lock():
                metadata = self.publisher.status(self.site)
                require(metadata['phase'] == 'PREPARED' and not metadata.get('fenced') and
                        all(metadata['actual_sha256'][key] == item['old_sha256'] for key, item in metadata['files'].items()),
                        'PRE_FENCE_METADATA_OR_FENCE_CHANGED')
                extension = admission() if admission is not None else None
                if extension is not None:
                    require(isinstance(extension, dict) and set(extension) == {'path', 'sha256'},
                            'LEGACY_IMPORT_BINDING_REQUIRED')
                require(self.host.verify_pre_fence_no_effects() is True, 'ACTUAL_PRE_FENCE_NO_EFFECTS_PROOF_REQUIRED')
                child = ReplacementTransaction(destination, self.identity, self.host, self.publisher)
                with child._locked():
                    value = dict(record)
                    value['continuation_parent'] = {'path': str(self.path), 'sha256': sha(parent_bytes),
                        'phase': record['phase'], 'identity': dict(self.identity), 'canonical_preservation_version': 1}
                    if extension is not None: value['legacy_import'] = extension
                    if destination.exists() or destination.is_symlink():
                        current=child._load()
                        require(current['phase']=='PRE_FENCE_CONTINUATION_ADMITTED' and not current.get('last_effect'),
                                'CONTINUATION_EXISTS_REVIEW_REQUIRED')
                        omit={'phase','sequence','updated_utc'}
                        require({k:v for k,v in current.items() if k not in omit}==
                                {k:v for k,v in value.items() if k not in omit},'ORPHAN_CONTINUATION_BINDING_CHANGED')
                    else:child._save(value, 'PRE_FENCE_CONTINUATION_ADMITTED')
                authority = {'schema_version': 1, 'identity': dict(self.identity),
                    'parent_sha256': sha(parent_bytes), 'child_path': str(destination)}
                raw = (json.dumps(authority, sort_keys=True) + '\n').encode()
                temporary=self.path.parent/('.continuation-'+uuid.uuid4().hex)
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
                try:
                    view = memoryview(raw)
                    while view:
                        count = os.write(fd, view); require(count > 0, 'CONTINUATION_AUTHORITY_SHORT_WRITE'); view = view[count:]
                    os.fchmod(fd, 0o600); os.fsync(fd)
                finally: os.close(fd)
                # Parent lock and private directory exclude another writer.
                # Publish complete bytes atomically, never expose a torn marker.
                require(not self._continuation_file().exists() and not self._continuation_file().is_symlink(),
                        'CONTINUATION_AUTHORITY_ALREADY_EXISTS')
                os.replace(temporary,self._continuation_file())
                directory = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                try: os.fsync(directory)
                finally: os.close(directory)
                require(self.path.read_bytes() == parent_bytes, 'ORIGINAL_JOURNAL_CHANGED')
                return child

    def status(self):
        with self._locked():
            record = self._load()
            return {'identity': record['identity'], 'phase': record['phase'],
                    'database_mutation_started': record['database_mutation_started'],
                    'database_split': record['database_split'], 'metadata_committed': record['metadata_committed'],
                    'target_operations_claimed_by_engine': False, 'real_host_adapter_provided': False}

    def fork_pre_fence_supersession(self, successor, *, policy_sha256, admission):
        """Prepare a new release under the *existing* pre-fence lifecycle lock.

        The trusted outer controller verifies the separately signed policy and
        supplies locked legacy readmission.  This method does not accept a new
        baseline in place of an old one: all observed preservation fields must
        match, except the three explicitly checked desired-release fields.
        Preparation may stage new files; no service, database or fence effect is
        performed.  All activation/recovery still uses this engine's methods.
        """
        from preservation import require_same
        require(isinstance(successor, ReplacementTransaction) and successor.path != self.path and
                successor.site == self.site and
                successor.identity['from_release'] == self.identity['from_release'] and
                successor.identity['transaction_id'] != self.identity['transaction_id'] and
                successor.identity['to_release'] != self.identity['to_release'] and
                successor.host is not self.host and callable(admission) and
                re.fullmatch(r'[a-f0-9]{64}', str(policy_sha256)),
                'DISTINCT_SIGNED_RELEASE_SUPERSESSION_REQUIRED')
        with self._locked():
            old = self._load()
            self._require_effect_authority(old)
            require(old['phase'] == 'FAILED_PRE_DATABASE' and not old.get('last_effect') and
                    old.get('database_mutation_started') is False and old.get('database_split') is None and
                    old.get('metadata_committed') is False and not old.get('effect_receipts') and
                    not old.get('continuation_parent') and not old.get('supersession_parent'),
                    'NOT_A_PROVEN_PRE_FENCE_FAILURE')
            parent_bytes = self.path.read_bytes()
            parent = {'path': str(self.path), 'sha256': sha(parent_bytes),
                      'identity': dict(self.identity), 'policy_sha256': policy_sha256}
            with self.host.global_lock():
                metadata = self.publisher.status(self.site)
                require(metadata['phase'] == 'PREPARED' and not metadata.get('fenced') and
                        all(metadata['actual_sha256'][key] == item['old_sha256']
                            for key, item in metadata['files'].items()), 'PRE_FENCE_METADATA_OR_FENCE_CHANGED')
                observed = admission()
                require(isinstance(observed, dict) and set(observed) == {'legacy_import', 'complete_snapshot'} and
                        isinstance(observed['legacy_import'], dict) and
                        set(observed['legacy_import']) == {'path', 'sha256'} and
                        isinstance(observed['complete_snapshot'], dict), 'LOCKED_SUPERSESSION_READMISSION_REQUIRED')
                require(self.host.verify_pre_fence_no_effects() is True,
                        'ACTUAL_PRE_FENCE_NO_EFFECTS_PROOF_REQUIRED')
                baseline = observed['complete_snapshot']
                require(baseline.get('site') == self.site and
                        baseline.get('release') == self.identity['to_release'] and
                        baseline.get('transaction_id') == self.identity['transaction_id'] and
                        baseline.get('from_release') == self.identity['from_release'] and
                        baseline.get('preservation_schema_version') == 1,
                        'COMPLETE_SUPERSESSION_PARENT_OBSERVATIONS_REQUIRED')
                with successor.host.borrow_global_lock(self.host), successor._locked():
                    require(successor.host.reuse_supersession_bindings(self.host, baseline) is True,
                            'SUPERSESSION_PRESERVED_BINDINGS_REQUIRED')
                    if successor.path.exists() or successor.path.is_symlink():
                        record = successor._load()
                        require(record.get('supersession_parent') == parent and
                                record.get('supersession_readmission') == observed['legacy_import'] and
                                record['phase'] in ('SUPERSESSION_PREPARING', 'SNAPSHOTTING_METADATA', 'PREPARED') and
                                not record.get('last_effect') and not record.get('effect_receipts') and
                                record.get('database_mutation_started') is False and
                                record.get('database_split') is None and record.get('metadata_committed') is False,
                                'SUPERSESSION_CHILD_REQUIRES_REVIEW')
                    else:
                        record = {'schema_version': 1, 'identity': dict(successor.identity),
                            'supersession_parent': parent,
                            'supersession_readmission': observed['legacy_import'],
                            'database_mutation_started': False, 'database_split': None,
                            'metadata_committed': False, 'error_class': None}
                        successor._save(record, 'SUPERSESSION_PREPARING')
                    verified = successor.host.verify_inputs()
                    require(isinstance(verified, dict) and verified.get('status') == 'PASS' and
                            verified.get('contract_sha256') == successor.identity['contract_sha256'],
                            'INPUT_ADMISSION_FAILED')
                    require(successor.host.prepare_admin_input() is True, 'ADMIN_INPUT_NOT_PREPARED')
                    current = successor.host.capture_preservation()
                    require(isinstance(current, dict) and current.get('status') == 'PASS' and
                            current.get('site') == self.site and
                            current.get('release') == successor.identity['to_release'] and
                            current.get('transaction_id') == successor.identity['transaction_id'] and
                            current.get('from_release') == self.identity['from_release'] and
                            current.get('new_release_root') == str(Path('/opt/darshan') / successor.identity['to_release']),
                            'SUPERSESSION_NEW_RELEASE_OBSERVATIONS_REQUIRED')
                    desired = {'release', 'transaction_id', 'new_release_root'}
                    require_same({k: v for k, v in baseline.items() if k not in desired},
                                 {k: v for k, v in current.items() if k not in desired})
                    require(type(current.get('old_database_oid')) is int and current['old_database_oid'] > 0 and
                            type(current.get('valkey_db_index')) is int and current['valkey_db_index'] >= 0 and
                            isinstance(current.get('old_media_instance'), str) and current['old_media_instance'] and
                            re.fullmatch(r'[a-f0-9]{64}', str(current.get('preservation_sha256'))),
                            'PRESERVATION_CAPTURE_REQUIRED')
                    summary = {key: current[key] for key in ('old_database_oid', 'valkey_db_index',
                                                            'old_media_instance', 'preservation_sha256')}
                    require(record.get('preservation', summary) == summary, 'SUPERSESSION_PREPARATION_DRIFT')
                    record['preservation'] = summary
                    successor._save(record, 'SNAPSHOTTING_METADATA')
                    prepared = successor.publisher.prepare(self.site, verified['model'], verified['manager'], verified['release'])
                    require(prepared['from_release'] == successor.identity['from_release'] and
                            prepared['to_release'] == successor.identity['to_release'], 'METADATA_RELEASE_BINDING_FAILED')
                    record['new_model_sha256'] = prepared['files']['model']['new_sha256']
                    successor._save(record, 'PREPARED')
                    authority = {'schema_version': 2, 'kind': 'PRE_FENCE_RELEASE_SUPERSESSION',
                        'identity': dict(self.identity), 'parent_sha256': parent['sha256'],
                        'child_path': str(successor.path), 'child_identity': dict(successor.identity),
                        'policy_sha256': policy_sha256}
                    self._publish_continuation_authority(authority)
                    require(self.path.read_bytes() == parent_bytes, 'ORIGINAL_JOURNAL_CHANGED')
                    successor._require_effect_authority(record)
                    return successor

    def _publish_continuation_authority(self, authority):
        raw = (json.dumps(authority, sort_keys=True) + '\n').encode()
        require(len(raw) <= 65536, 'CONTINUATION_AUTHORITY_TOO_LARGE')
        temporary = self.path.parent / ('.continuation-' + uuid.uuid4().hex)
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            view = memoryview(raw)
            while view:
                count = os.write(fd, view)
                require(count > 0, 'CONTINUATION_AUTHORITY_SHORT_WRITE')
                view = view[count:]
            os.fchmod(fd, 0o600)
            os.fsync(fd)
        finally:
            os.close(fd)
        require(not self._continuation_file().exists() and not self._continuation_file().is_symlink(),
                'CONTINUATION_AUTHORITY_ALREADY_EXISTS')
        os.replace(temporary, self._continuation_file())
        directory = os.open(self.path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)

    def prepare_execution(self, operation):
        """Descriptor-driven operations share this engine's locks and journal.

        The host performs real canonical effects. No operation can submit its own
        shell plan, replace step order, or turn a failed update into a reset.
        """
        require(operation in self.EXECUTION_STEPS, 'EXPLICIT_EXECUTION_OPERATION_REQUIRED')
        with self._locked():
            if self.path.exists():
                record=self._load()
                require(record.get('schema_version')==2 and record.get('operation')==operation,
                        'EXECUTION_TRANSACTION_OPERATION_CHANGED')
                if record['phase']!='EXECUTION_PREPARING':return record
            else:
                record={'schema_version':2,'identity':self.identity,'operation':operation,
                        'baseline_sha256':None,'baseline':None,'database_mutation_started':False,
                        'database_split':None,'metadata_committed':False,'completed_steps':[],'effect_receipts':{}}
                record.update(environment=getattr(self.host,'descriptor',{}).get('environment'),
                              original_manifest_sha256=getattr(self.host,'trust',{}).get('manifest_sha256'),
                              original_key_sha256=getattr(self.host,'trust',{}).get('trust_anchor_sha256'),
                              original_package=str(self.host.package) if getattr(self.host,'package',None) else None)
                self._save(record,'EXECUTION_PREPARING')
            with self.host.global_lock():
                admitted=self.host.prepare_execution(operation)
                require(isinstance(admitted,dict) and admitted.get('status')=='PASS' and
                        re.fullmatch(r'[a-f0-9]{64}',str(admitted.get('baseline_sha256',''))),
                        'COMPLETE_EXECUTION_ADMISSION_REQUIRED')
                record.update(baseline_sha256=admitted['baseline_sha256'],baseline=admitted)
                self._save(record,'EXECUTION_PREPARED')
                return record

    def execute(self):
        """Run/resume the fixed operation; never blindly replay an uncertain effect."""
        with self._locked():
            record=self._load();self._require_effect_authority(record)
            operation=record.get('operation')
            require(record.get('schema_version')==2 and operation in self.EXECUTION_STEPS,
                    'VERSIONED_EXECUTION_RECORD_REQUIRED')
            require(record.get('baseline') is not None,'EXECUTION_PREPARATION_MUST_RESUME_FIRST')
            require(not record.get('recovery_started') and record.get('last_effect')!='EXEC_RECOVERY' and
                    record['phase'] not in ('EXECUTION_RECOVERED','EXECUTION_RECOVERY_STARTED',
                                            'EXEC_RECOVERY_STARTED','EXEC_RECOVERY_DONE'),
                    'RECOVERED_EXECUTION_CANNOT_REACTIVATE')
            if record['phase']=='EXECUTION_COMPLETE':
                with self.host.global_lock():
                    return self.host.verify_completed_execution(record)
            try:
                with self.host.global_lock():
                    require(self.host.revalidate_execution(record) is True,'EXECUTION_HOST_DRIFT')
                    for step in self.EXECUTION_STEPS[operation]:
                        name='EXEC_'+step
                        if step in record['completed_steps']:
                            require(self.host.verify_step_receipt(step,record['effect_receipts'][name],record) is True,
                                    'COMPLETED_EXECUTION_EFFECT_DRIFT:'+step)
                            continue
                        if name in record['effect_receipts']:
                            require(self.host.verify_step_receipt(step,record['effect_receipts'][name],record) is True,
                                    'DURABLE_EXECUTION_RECEIPT_DRIFT:'+step)
                            record['completed_steps'].append(step)
                            if step=='RESET_DATABASE':record['database_split']=record['effect_receipts'][name]['detail']['database_split']
                            if step=='PUBLISH_METADATA':record['metadata_committed']=True
                            self._save(record,name+'_RECORDED')
                            continue
                        require(self.host.revalidate_execution(record) is True,'EXECUTION_HOST_DRIFT_BEFORE:'+step)
                        if record.get('last_effect')==name:
                            require(name not in record['effect_receipts'],'EXECUTION_PROGRESS_BINDING_CHANGED')
                            probe=self.host.reconcile_execution_step(step,record)
                            require(isinstance(probe,dict) and probe.get('outcome') in ('NOT_STARTED','COMPLETED'),
                                    'UNCERTAIN_EXECUTION_EFFECT_NO_REPLAY:'+step)
                            if probe['outcome']=='COMPLETED':
                                receipt=probe.get('receipt')
                                require(self.host.verify_step_receipt(step,receipt,record) is True,
                                        'RECONCILED_EXECUTION_RECEIPT_INVALID')
                                record['effect_receipts'][name]=receipt
                                record['completed_steps'].append(step)
                                if step=='RESET_DATABASE':record['database_split']=receipt['detail']['database_split']
                                if step=='PUBLISH_METADATA':record['metadata_committed']=True
                                self._save(record,name+'_DONE')
                                continue
                        if step in ('RESET_DATABASE','UPGRADE_BACKEND','INSTALL_BACKEND'):
                            record['database_mutation_started']=True
                        receipt=self._effect(record,name,lambda step=step:self.host.execute_step(step,record))
                        require(self.host.verify_step_receipt(step,receipt,record) is True,
                                'EXECUTION_EFFECT_READBACK_FAILED:'+step)
                        record['completed_steps'].append(step)
                        if step=='RESET_DATABASE':record['database_split']=receipt['detail']['database_split']
                        if step=='PUBLISH_METADATA':record['metadata_committed']=True
                        self._save(record,name+'_RECORDED')
                # The manager takes the same site lock. systemd must run outside it.
                if 'FINALIZE_SERVICE' not in record['completed_steps']:
                    if record.get('last_effect')=='EXEC_FINALIZE_SERVICE':
                        probe=self.host.reconcile_execution_step('FINALIZE_SERVICE',record)
                        require(probe.get('outcome') in ('NOT_STARTED','COMPLETED'),
                                'UNCERTAIN_SERVICE_FINALIZATION')
                        if probe['outcome']=='COMPLETED':
                            receipt=probe['receipt']
                            require(self.host.verify_step_receipt('FINALIZE_SERVICE',receipt,record) is True,
                                    'FINAL_SERVICE_READBACK_FAILED')
                            record['effect_receipts']['EXEC_FINALIZE_SERVICE']=receipt
                        else:receipt=self._effect(record,'EXEC_FINALIZE_SERVICE',lambda:self.host.execute_step('FINALIZE_SERVICE',record))
                    else:receipt=self._effect(record,'EXEC_FINALIZE_SERVICE',lambda:self.host.execute_step('FINALIZE_SERVICE',record))
                    require(self.host.verify_step_receipt('FINALIZE_SERVICE',receipt,record) is True,
                            'FINAL_SERVICE_READBACK_FAILED')
                    record['completed_steps'].append('FINALIZE_SERVICE')
                self._save(record,'EXECUTION_COMPLETE')
                return self.host.verify_completed_execution(record)
            except BaseException as error:
                record['error_class']=type(error).__name__
                self._save(record,'EXECUTION_RECOVERY_REQUIRED' if record['database_mutation_started'] else 'EXECUTION_FAILED_PRE_DATABASE')
                raise

    def recover_execution(self):
        """Explicit typed host recovery, separate from forward continuation."""
        with self._locked():
            record=self._load();self._require_effect_authority(record)
            require(record.get('schema_version')==2,'VERSIONED_EXECUTION_RECORD_REQUIRED')
            if record['phase']=='EXECUTION_RECOVERED':return self.host.verify_recovered_execution(record)
            with self.host.global_lock():
                require(self.host.revalidate_recovery(record) is True,'RECOVERY_HOST_DRIFT')
                # This irreversible direction choice survives a callback failure,
                # coordinator loss and later phase writes. Forward resume may not
                # reactivate a cohort after even a partial inverse.
                if not record.get('recovery_started') and record.get('last_effect')!='EXEC_RECOVERY':
                    require('recovery_origin_last_effect' not in record and 'recovery_origin_phase' not in record,
                            'RECOVERY_ORIGIN_WITHOUT_DURABLE_INTENT')
                    record['recovery_origin_last_effect']=record.get('last_effect')
                    record['recovery_origin_phase']=record['phase']
                record['recovery_started']=True
                self._save(record,'EXECUTION_RECOVERY_STARTED')
                if 'EXEC_RECOVERY' in record.get('effect_receipts',{}):
                    receipt=record['effect_receipts']['EXEC_RECOVERY']
                elif record.get('last_effect')=='EXEC_RECOVERY':
                    probe=self.host.reconcile_execution_step('RECOVERY',record)
                    require(probe.get('outcome') in ('COMPLETED','RESUMABLE'),'UNCERTAIN_RECOVERY_NO_REPLAY')
                    if probe['outcome']=='COMPLETED':receipt=probe['receipt']
                    else:
                        require(isinstance(probe.get('progress'),dict) and
                                self.host.verify_recovery_progress(probe['progress'],record) is True,
                                'RECOVERY_PROGRESS_BINDING_REQUIRED')
                        receipt=self._effect(record,'EXEC_RECOVERY',lambda:self.host.recover_execution(record))
                else:receipt=self._effect(record,'EXEC_RECOVERY',lambda:self.host.recover_execution(record))
                require(self.host.verify_recovery_receipt(receipt,record) is True,'RECOVERY_READBACK_REQUIRED')
                record['recovery_receipt']=receipt;self._save(record,'EXEC_RECOVERY_EFFECTS_VERIFIED')
            # The ordinary manager takes the global site lock itself. Service
            # finalization must therefore run outside it, under this journal's
            # writer lock, after the data/cohort recovery receipt is durable.
            needs=getattr(self.host,'needs_recovery_finalization',lambda receipt,record:False)(receipt,record)
            require(type(needs) is bool,'TYPED_RECOVERY_FINALIZATION_POLICY_REQUIRED')
            if needs:
                if 'recovery_finalization_receipt' in record:
                    final=record['recovery_finalization_receipt']
                else:
                    final=self.host.finalize_recovered_execution(receipt,record)
                require(self.host.verify_recovery_finalization(final,record) is True,
                        'RECOVERY_SERVICE_FINALIZATION_READBACK_REQUIRED')
                record['recovery_finalization_receipt']=final
                self._save(record,'EXEC_RECOVERY_FINALIZATION_VERIFIED')
            self._save(record,'EXECUTION_RECOVERED')
            return self.host.verify_recovered_execution(record)

"""Owned temporary filesystem fixtures; no real host/runtime paths are used."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('metadata', HERE / 'update_metadata.py')
metadata = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metadata)


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.site = 'fixture'
        self.installed = self.root / 'opt/darshan/single-vm/fixture'
        self.state = self.root / 'var/lib/darshan/single-vm/fixture'
        self.installed.mkdir(parents=True, mode=0o700)
        self.state.mkdir(parents=True, mode=0o700)
        for directory in self.root.rglob('*'):
            if directory.is_dir():
                directory.chmod(0o700)
        self.old = {'model': b'{"site":"fixture","release":"old"}\n', 'manager': b'#!/bin/sh\n# old\n', 'release': b'old\n'}
        self.new = {'model': b'{"site":"fixture","release":"new"}\n', 'manager': b'#!/bin/sh\n# guarded new\n', 'release': b'new\n'}
        for key, path in self.paths().items():
            path.write_bytes(self.old[key])
            path.chmod(0o750 if key == 'manager' else 0o640)
        self.publisher = metadata.StatePublisher(self.root, 'owned-transaction')
        self.record = self.publisher.prepare(self.site, self.new['model'], self.new['manager'], self.new['release'])
        self.receipt = {'status': 'PASS', 'transaction_id': 'owned-transaction', 'to_release': 'new', 'model_sha256': metadata.digest(self.new['model'])}

    def tearDown(self):
        self.tmp.cleanup()

    def paths(self):
        return {'model': self.installed / 'SINGLE_VM.json', 'manager': self.installed / 'manage-single-vm.sh', 'release': self.state / 'release'}

    def assert_bytes(self, expected):
        for key, path in self.paths().items():
            self.assertEqual(path.read_bytes(), expected[key])

    def arm(self, guarded_manager=None):
        return self.publisher.arm_fence(self.site, guarded_manager,
            bootstrap_guard_verified=True, bootstrap_guard_receipt_sha256='b' * 64)

    def test_prepare_preserves_current_and_hash_binds_snapshots(self):
        self.assert_bytes(self.old)
        for key in self.old:
            self.assertEqual(self.record['files'][key]['old_sha256'], metadata.digest(self.old[key]))
            self.assertEqual(self.record['files'][key]['new_sha256'], metadata.digest(self.new[key]))
        again = self.publisher.prepare(self.site, self.new['model'], self.new['manager'], self.new['release'])
        self.assertEqual(again, self.record)
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.prepare(self.site, self.new['model'], b'changed', self.new['release'])

    def test_health_and_fence_required_before_publication(self):
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.publish_after_health(self.site, self.receipt)
        self.arm()
        for receipt in ({}, {**self.receipt, 'status': 'FAIL'}, {**self.receipt, 'model_sha256': '0' * 64}):
            with self.assertRaises(metadata.MetadataRefused):
                self.publisher.publish_after_health(self.site, receipt)
        self.assert_bytes(self.old)

    def test_commit_is_durable_coherent_idempotent_and_preserves_backup(self):
        self.arm(self.new['manager'])
        with patch.object(metadata.os, 'fsync', wraps=os.fsync) as sync:
            committed = self.publisher.publish_after_health(self.site, self.receipt)
        self.assertGreaterEqual(sync.call_count, 10)
        self.assertEqual(committed['phase'], 'COMMITTED')
        self.assert_bytes(self.new)
        self.assertFalse(self.publisher.fence.exists())
        self.publisher.publish_after_health(self.site, self.receipt)
        for key in self.old:
            self.assertEqual((self.publisher.tx / (key + '.old')).read_bytes(), self.old[key])

    def test_crash_during_partial_publication_remains_fenced_and_resumes(self):
        self.arm()
        replace = self.publisher._replace
        def interrupted(path, data, mode):
            if path == self.paths()['manager']:
                raise OSError('fixture process interruption')
            return replace(path, data, mode)
        with patch.object(self.publisher, '_replace', side_effect=interrupted):
            with self.assertRaises(OSError):
                self.publisher.publish_after_health(self.site, self.receipt)
        self.assertEqual(self.paths()['model'].read_bytes(), self.new['model'])
        self.assertEqual(self.paths()['release'].read_bytes(), self.old['release'])
        self.assertTrue(self.publisher.fence.exists())
        resumed = metadata.StatePublisher(self.root, 'owned-transaction')
        self.assertEqual(resumed.status(self.site)['phase'], 'PUBLISHING')
        resumed.publish_after_health(self.site, self.receipt)
        self.assert_bytes(self.new)

    def test_committed_retry_refuses_changed_safe_mode_and_keeps_fence(self):
        self.arm(self.new['manager'])
        with patch.object(self.publisher, '_clear_fence', side_effect=OSError('loss after committed receipt')):
            with self.assertRaises(OSError):self.publisher.publish_after_health(self.site, self.receipt)
        self.assertEqual(self.publisher.status(self.site)['phase'], 'COMMITTED')
        self.paths()['manager'].chmod(0o640)
        with self.assertRaisesRegex(metadata.MetadataRefused, 'INSTALLED_METADATA_CHANGED'):
            self.publisher.publish_after_health(self.site, self.receipt)
        self.assertTrue(self.publisher.fence.exists())
        self.paths()['manager'].chmod(self.record['files']['manager']['new_mode'])
        self.publisher.publish_after_health(self.site, self.receipt)
        self.assertFalse(self.publisher.fence.exists())

    def test_guard_bootstrap_fence_precedes_manager_and_keeps_old_model(self):
        seen = []
        replace = self.publisher._replace
        def observe(path, data, mode):
            if path == self.paths()['manager']:
                self.assertTrue(self.publisher.fence.exists())
                self.assertEqual(self.paths()['model'].read_bytes(), self.old['model'])
                self.assertEqual(self.paths()['release'].read_bytes(), self.old['release'])
            seen.append(path)
            return replace(path, data, mode)
        with patch.object(self.publisher, '_replace', side_effect=observe):
            self.arm(self.new['manager'])
        self.assertLess(seen.index(self.publisher.fence), seen.index(self.paths()['manager']))
        self.arm(self.new['manager'])
        self.assertEqual(self.paths()['manager'].read_bytes(), self.new['manager'])

    def test_premigration_metadata_restore_has_no_database_effect(self):
        self.arm(self.new['manager'])
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.restore_before_migration(self.site, migration_started=True)
        self.assertTrue(self.publisher.fence.exists())
        record = self.publisher.restore_before_migration(self.site, migration_started=False)
        self.assertEqual(record['phase'], 'RESTORED')
        self.assert_bytes(self.old)
        self.assertFalse(self.publisher.fence.exists())
        self.publisher.restore_before_migration(self.site, migration_started=False)

    def test_partial_restore_remains_fenced_and_resumes(self):
        self.arm(self.new['manager'])
        replace = self.publisher._replace
        def interrupted(path, data, mode):
            if path == self.paths()['release']:
                raise OSError('fixture interrupted restore')
            return replace(path, data, mode)
        with patch.object(self.publisher, '_replace', side_effect=interrupted):
            with self.assertRaises(OSError):
                self.publisher.restore_before_migration(self.site, migration_started=False)
        self.assertTrue(self.publisher.fence.exists())
        self.assertEqual(self.publisher.status(self.site)['phase'], 'RESTORING')
        self.publisher.restore_before_migration(self.site, migration_started=False)
        self.assert_bytes(self.old)

    def test_unknown_current_bytes_and_corrupt_backup_refused(self):
        self.arm()
        self.paths()['manager'].write_bytes(b'unknown')
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.publish_after_health(self.site, self.receipt)
        self.paths()['manager'].write_bytes(self.old['manager'])
        (self.publisher.tx / 'model.old').write_bytes(b'tampered backup')
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.restore_before_migration(self.site, migration_started=False)
        self.assertTrue(self.publisher.fence.exists())

    def test_foreign_fence_and_second_writer_refused(self):
        self.arm()
        with self.publisher._locked():
            with self.assertRaises(BlockingIOError):
                self.publisher.status(self.site)
        self.publisher.fence.write_text('{"site":"fixture","transaction_id":"other"}')
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.publish_after_health(self.site, self.receipt)

    def test_links_and_unprotected_files_refused(self):
        self.arm()
        path = self.paths()['model']
        path.unlink()
        path.symlink_to(self.publisher.tx / 'model.old')
        with self.assertRaises(OSError):
            self.publisher.publish_after_health(self.site, self.receipt)
        path.unlink()
        path.write_bytes(self.old['model'])
        path.chmod(0o666)
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.publish_after_health(self.site, self.receipt)

    def test_verified_persistent_guard_required_before_any_fence(self):
        for kwargs in ({}, {'bootstrap_guard_verified': True},
                       {'bootstrap_guard_verified': False, 'bootstrap_guard_receipt_sha256': 'b' * 64}):
            with self.assertRaises(metadata.MetadataRefused):
                self.publisher.arm_fence(self.site, self.new['manager'], **kwargs)
        self.assertFalse(self.publisher.fence.exists())
        self.assert_bytes(self.old)
        self.arm(self.new['manager'])
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.arm_fence(self.site, self.new['manager'], bootstrap_guard_verified=True,
                                     bootstrap_guard_receipt_sha256='c' * 64)

    def bind_replacement(self):
        return self.publisher.bind_replacement_databases(self.site, {'status': 'PASS',
            'old_oid': 123, 'new_oid': 456, 'retired_database': 'fixture_retired', 'new_database': 'fixture_app'})

    def recovery_receipt(self):
        return {'kind': 'FRESH_REPLACEMENT_RECOVERY', 'transaction_id': 'owned-transaction',
                'site': self.site, 'restored_release': 'old', 'old_database_was_migrated': False,
                'old_cohort_health': 'PASS', 'original_database_oid': 123,
                'retained_failed_database_oid': 456, 'restoration_proof_sha256': 'd' * 64}

    def test_replacement_database_binding_is_immutable(self):
        self.bind_replacement()
        self.bind_replacement()
        for old, new in ((123, 999), (123, 123), (False, 456)):
            with self.assertRaises(metadata.MetadataRefused):
                self.publisher.bind_replacement_databases(self.site, {'status': 'PASS', 'old_oid': old,
                    'new_oid': new, 'retired_database': 'fixture_retired', 'new_database': 'fixture_app'})

    def test_committed_replacement_recovery_requires_new_fence_and_exact_receipt(self):
        self.arm(self.new['manager'])
        self.bind_replacement()
        self.publisher.publish_after_health(self.site, self.receipt)
        with self.assertRaises(metadata.MetadataRefused):
            self.publisher.restore_after_replacement_recovery(self.site, self.recovery_receipt())
        self.publisher.arm_replacement_recovery(self.site, bootstrap_guard_verified=True, receipt_sha256='b' * 64)
        for changes in ({'kind': 'UPGRADE'}, {'old_database_was_migrated': True},
                        {'original_database_oid': 456}, {'retained_failed_database_oid': 999},
                        {'old_cohort_health': 'FAIL'}, {'restoration_proof_sha256': 'invalid'}):
            with self.assertRaises(metadata.MetadataRefused):
                self.publisher.restore_after_replacement_recovery(self.site, {**self.recovery_receipt(), **changes})
        self.assertTrue(self.publisher.fence.exists())
        self.publisher.restore_after_replacement_recovery(self.site, self.recovery_receipt())
        self.assert_bytes(self.old)
        self.assertFalse(self.publisher.fence.exists())
        self.publisher.restore_after_replacement_recovery(self.site, self.recovery_receipt())

    def test_replacement_restore_crash_keeps_fence_and_resumes_exact_receipt(self):
        self.arm(self.new['manager'])
        self.bind_replacement()
        self.publisher.publish_after_health(self.site, self.receipt)
        self.publisher.arm_replacement_recovery(self.site, bootstrap_guard_verified=True, receipt_sha256='b' * 64)
        replace = self.publisher._replace
        def interrupted(path, data, mode):
            if path == self.paths()['release']:
                raise OSError('fixture restore crash')
            return replace(path, data, mode)
        with patch.object(self.publisher, '_replace', side_effect=interrupted):
            with self.assertRaises(OSError):
                self.publisher.restore_after_replacement_recovery(self.site, self.recovery_receipt())
        self.assertTrue(self.publisher.fence.exists())
        self.assertEqual(self.publisher.status(self.site)['phase'], 'REPLACEMENT_RESTORING')
        self.publisher.restore_after_replacement_recovery(self.site, self.recovery_receipt())
        self.assert_bytes(self.old)


if __name__ == '__main__':
    unittest.main()

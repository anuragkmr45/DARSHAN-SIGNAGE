"""Owned filesystem + injected runtime fixtures. Runtime effects SIMULATED."""
from contextlib import contextmanager
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module
engine = load('replacement_engine', 'replacement_transaction.py')
metadata = load('replacement_metadata', 'update_metadata.py')


class OwnedHost:
    """No Docker/systemd/DB calls; prove protocol ordering with owned state."""
    def __init__(self, owner):
        self.owner = owner; self.calls = []; self.held = False; self.fail = None
        self.old_oid = 123; self.new_oid = None; self.failed_oid = None
        self.old_rows = ['old-row', 'old-ledger']; self.new_rows = []; self.media_objects = ['retained-object']
        self.ended_restarted = False

    def called(self, name, locked=True):
        self.calls.append(name)
        if locked:
            assert self.held, name + ' must hold lifecycle lock'
        if self.fail == name:
            raise RuntimeError('Injected owned fixture failure: ' + name)

    def verify_inputs(self):
        self.called('verify', False)
        return {'status': 'PASS', 'contract_sha256': 'a' * 64, 'model': self.owner.new['model'],
                'manager': self.owner.new['manager'], 'release': self.owner.new['release']}
    def prepare_admin_input(self):
        self.called('admin', False); return True
    def capture_preservation(self):
        self.called('preserve', False)
        return {'status': 'PASS', 'old_database_oid': 123, 'valkey_db_index': 4,
                'old_media_instance': 'ended-instance-never-restart', 'preservation_sha256': 'b' * 64}
    @contextmanager
    def global_lock(self):
        assert not self.held
        self.held = True
        try: yield
        finally: self.held = False
    def revalidate_prepared(self):
        self.called('revalidate'); return True
    def install_persistent_unit_guard(self):
        self.called('guard'); return {'verified': True, 'receipt_sha256': 'c' * 64}
    def guarded_manager_bytes(self): return self.owner.new['manager']
    def capture_and_disable_old_restart_policies(self):
        self.called('restart-no'); return {'all_exact_owned_restart_no': True}
    def stop_owned_nonstorage(self, *, skip_ended_media):
        self.called('stop'); assert skip_ended_media is True
        return {'ended_media_restarted': False, 'all_old_nonstorage_stopped': True}
    def reinitialize_application_database(self):
        record = json.loads(self.owner.journal.read_text())
        assert record['phase'] == 'DATABASE_REINITIALIZATION_STARTED'
        assert record['database_mutation_started'] is True
        self.called('database')
        assert self.old_oid == 123 and self.new_oid is None
        self.new_oid = 456
        return {'old_oid': 123, 'new_oid': 456, 'retired_database': 'fixture_retired', 'new_database': 'fixture_app'}
    def verify_database_split(self, split):
        self.called('verify-split'); return split == {'old_oid': 123, 'new_oid': 456} and self.new_rows == []
    def reset_approved_valkey(self):
        self.called('cache'); return {'database': 4, 'after_keys': 0, 'other_database_indexes_reset': False}
    def bootstrap_fresh_roles(self):
        self.called('bootstrap'); self.new_rows.append('new-schema-ledger')
    def verify_health_and_preservation(self):
        self.called('new-health'); return {'status': 'PASS', 'all_six_roles_healthy': True,
            'preserved_identities': True, 'media_objects_retained': self.media_objects == ['retained-object'],
            'preservation_sha256': 'b' * 64, 'managed_media_instance': 'fresh-new-instance'}
    def restore_new_restart_policies(self): self.called('new-restart-normal')
    def finalize_service_without_held_global_lock(self):
        assert not self.held
        self.called('finalize', False)
    def fence_new_cohort_for_recovery(self): self.called('recovery-fence'); return True
    def restore_original_database(self, split):
        self.called('restore-database')
        assert split == {'old_oid': 123, 'new_oid': 456}
        self.failed_oid = self.new_oid
        return {'scope': 'REPLACEMENT_IDENTITY_RECOVERY_ONLY', 'old_original_never_migrated': True,
            'schema_downgrade_performed': False, 'restored_oid': 123, 'retained_failed_oid': 456,
            'restoration_proof_sha256': 'd' * 64}
    def verify_original_database_untouched(self, oid): self.called('verify-old-untouched'); return oid == 123
    def verify_original_database_restoration(self, receipt):
        self.called('verify-restored-identities')
        return receipt['restored_oid'] == 123 and self.failed_oid == receipt['retained_failed_oid'] == 456
    def start_original_roles_fresh_media(self): self.called('old-fresh-start')
    def verify_original_health_and_preservation(self):
        self.called('old-health')
        return {'status': 'PASS', 'all_six_roles_healthy': True, 'preserved_identities': True,
            'media_objects_retained': True, 'preservation_sha256': 'b' * 64,
            'managed_media_instance': 'fresh-original-instance'}
    def restore_original_restart_policies(self): self.called('old-restart-normal')


class Transactions(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.root = Path(self.tmp.name)
        installed = self.root / 'opt/darshan/single-vm/fixture'
        state = self.root / 'var/lib/darshan/single-vm/fixture'
        installed.mkdir(parents=True); state.mkdir(parents=True)
        for path in self.root.rglob('*'):
            if path.is_dir(): path.chmod(0o700)
        self.paths = {'model': installed / 'SINGLE_VM.json', 'manager': installed / 'manage-single-vm.sh', 'release': state / 'release'}
        self.old = {'model': b'{"site":"fixture","release":"old"}', 'manager': b'#!/bin/sh\n# old', 'release': b'old\n'}
        self.new = {'model': b'{"site":"fixture","release":"new"}', 'manager': b'#!/bin/sh\n# guard', 'release': b'new\n'}
        for key, path in self.paths.items(): path.write_bytes(self.old[key]); path.chmod(0o700 if key == 'manager' else 0o600)
        self.journal = self.root / 'replacement.json'
        self.identity = {'transaction_id': 'fixture-transaction', 'site': 'fixture', 'from_release': 'old',
                         'to_release': 'new', 'contract_sha256': 'a' * 64}
        self.publisher = metadata.StatePublisher(self.root, 'fixture-transaction')
        self.host = OwnedHost(self)
        self.transaction = engine.ReplacementTransaction(self.journal, self.identity, self.host, self.publisher)

    def tearDown(self): self.tmp.cleanup()
    def assert_metadata(self, values):
        for key, path in self.paths.items(): self.assertEqual(path.read_bytes(), values[key])

    def test_prepare_verification_password_and_capture_before_any_effect(self):
        record = self.transaction.prepare()
        self.assertEqual(record['phase'], 'PREPARED')
        self.assertEqual(self.host.calls, ['verify', 'admin', 'preserve'])
        self.assert_metadata(self.old)
        self.assertFalse(self.publisher.fence.exists())

    def test_success_is_ordered_and_new_metadata_commits_only_after_health(self):
        self.transaction.prepare(); record = self.transaction.apply()
        self.assertEqual(record['phase'], 'COMMITTED')
        self.assert_metadata(self.new)
        for before, after in [('restart-no', 'stop'), ('stop', 'database'), ('database', 'cache'),
                              ('verify-split', 'bootstrap'), ('new-health', 'new-restart-normal')]:
            self.assertLess(self.host.calls.index(before), self.host.calls.index(after))
        self.assertEqual(self.host.calls[-1], 'finalize')
        self.assertEqual(self.host.old_rows, ['old-row', 'old-ledger'])
        self.assertFalse(self.host.ended_restarted)

    def test_failure_after_database_is_fenced_no_automatic_old_start(self):
        self.transaction.prepare(); self.host.fail = 'bootstrap'
        with self.assertRaises(RuntimeError): self.transaction.apply()
        status = self.transaction.status()
        self.assertEqual(status['phase'], 'RECOVERY_REQUIRED')
        self.assertTrue(self.publisher.fence.exists())
        self.assertNotIn('old-fresh-start', self.host.calls)
        self.host.fail = None
        restored = self.transaction.rollback()
        self.assertEqual(restored['phase'], 'ORIGINAL_RESTORED')
        self.assert_metadata(self.old)
        self.assertEqual(self.host.failed_oid, 456)
        self.assertFalse(self.host.ended_restarted)

    def test_pre_database_recovery_never_calls_inverse_or_schema_downgrade(self):
        self.transaction.prepare(); self.host.fail = 'stop'
        with self.assertRaises(RuntimeError): self.transaction.apply()
        self.assertEqual(self.transaction.status()['phase'], 'FAILED_PRE_DATABASE')
        self.host.fail = None; self.transaction.rollback()
        self.assertNotIn('restore-database', self.host.calls)
        self.assertIn('verify-old-untouched', self.host.calls)
        self.assert_metadata(self.old)

    def test_uncertain_database_call_never_repeats_or_guesses_new_oid(self):
        self.transaction.prepare(); self.host.fail = 'database'
        with self.assertRaises(RuntimeError): self.transaction.apply()
        self.host.fail = None
        with self.assertRaises(engine.ReplacementTransactionRefused): self.transaction.apply()
        with self.assertRaises(engine.ReplacementTransactionRefused): self.transaction.rollback()
        self.assertEqual(self.host.calls.count('database'), 1)
        self.assertTrue(self.publisher.fence.exists())

    def test_committed_replacement_can_recover_both_database_identities(self):
        self.transaction.prepare(); self.transaction.apply(); self.transaction.rollback()
        self.assert_metadata(self.old)
        self.assertEqual(self.host.old_rows, ['old-row', 'old-ledger'])
        self.assertEqual(self.host.new_rows, ['new-schema-ledger'])
        self.assertEqual(self.host.failed_oid, 456)

    def test_post_commit_policy_failure_resumes_forward_without_reinitialization(self):
        self.transaction.prepare(); self.host.fail = 'new-restart-normal'
        with self.assertRaises(RuntimeError): self.transaction.apply()
        self.assertEqual(self.transaction.status()['phase'], 'POST_COMMIT_REVIEW_REQUIRED')
        self.assert_metadata(self.new)
        self.host.fail = None; self.transaction.resume_publication_after_health()
        self.assertEqual(self.host.calls.count('database'), 1)
        self.assertEqual(self.host.calls.count('bootstrap'), 1)
        self.assertEqual(self.transaction.status()['phase'], 'COMMITTED')

    def test_changed_identity_cannot_open_owned_transaction(self):
        self.transaction.prepare()
        altered = engine.ReplacementTransaction(self.journal, {**self.identity, 'to_release': 'other'}, self.host, self.publisher)
        with self.assertRaises(engine.ReplacementTransactionRefused): altered.status()

    def test_recovery_after_old_health_failure_does_not_repeat_inverse_sql(self):
        self.transaction.prepare(); self.host.fail = 'bootstrap'
        with self.assertRaises(RuntimeError): self.transaction.apply()
        self.host.fail = 'old-health'
        with self.assertRaises(RuntimeError): self.transaction.rollback()
        self.assertTrue(self.publisher.fence.exists())
        self.host.fail = None; self.transaction.rollback()
        self.assertEqual(self.host.calls.count('restore-database'), 1)
        self.assertIn('verify-restored-identities', self.host.calls)
        self.assert_metadata(self.old)

    def test_late_original_finalization_retries_only_forward_without_inverse_or_restart(self):
        self.transaction.prepare();self.transaction.apply()
        self.host.fail='finalize'
        with self.assertRaises(RuntimeError):self.transaction.rollback()
        self.assertEqual(self.transaction.status()['phase'],'ORIGINAL_FINALIZATION_REQUIRED')
        self.assertEqual(self.publisher.status('fixture')['phase'],'REPLACEMENT_RESTORED')
        self.assertFalse(self.publisher.fence.exists())
        inverse=self.host.calls.count('restore-database');starts=self.host.calls.count('old-fresh-start')
        self.host.fail=None;self.transaction.rollback()
        self.assertEqual(self.transaction.status()['phase'],'ORIGINAL_RESTORED')
        self.assertEqual(self.host.calls.count('restore-database'),inverse)
        self.assertEqual(self.host.calls.count('old-fresh-start'),starts)

    def test_original_finalization_refuses_modified_restored_metadata(self):
        self.transaction.prepare();self.transaction.apply();self.host.fail='finalize'
        with self.assertRaises(RuntimeError):self.transaction.rollback()
        self.paths['manager'].write_bytes(b'unexpected protected manager')
        before=self.host.calls.count('finalize');self.host.fail=None
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'RESTORED_METADATA_BYTES_CHANGED'):
            self.transaction.rollback()
        self.assertEqual(self.host.calls.count('finalize'),before)


if __name__ == '__main__': unittest.main()

"""Real private journals/metadata/locks; injected host effects are SIMULATED.

No staging VM, database or container is changed by these tests.
"""
from contextlib import contextmanager
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('supersession_owned_fixture', HERE / 'replacement-transaction.test.py')
owned = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owned)
engine = owned.engine


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


class ParentHost(owned.OwnedHost):
    def capture_preservation(self):
        result = super().capture_preservation()
        return dict(result, site='fixture', release='new', from_release='old',
                    transaction_id='fixture-transaction', new_release_root='/opt/darshan/new',
                    preservation_schema_version=1, containers=[],
                    volume_objects=[{'Name': 'retained-volume', 'Mountpoint': '/retained'}],
                    negative_authority={'epoch': 'retained-epoch', 'revision': 8})

    def verify_pre_fence_no_effects(self):
        self.called('prove-no-effects')
        return not self.ended_restarted


class SuccessorHost(ParentHost):
    def reuse_supersession_bindings(self, parent, baseline):
        assert self.held and parent.held
        return True

    @contextmanager
    def borrow_global_lock(self, parent):
        assert parent.held and not self.held
        self.held = True
        try:
            yield
        finally:
            self.held = False

    def capture_preservation(self):
        result = super().capture_preservation()
        result.update(release='newer', transaction_id='successor-transaction', new_release_root='/opt/darshan/newer')
        if getattr(self, 'drift', False):
            result['negative_authority']['revision'] = 7
        return result


class Supersession(owned.Transactions):
    # Inherit setup, not the parent's broad runtime test suite.
    def setUp(self):
        super().setUp()
        self.host = ParentHost(self)
        self.transaction = engine.ReplacementTransaction(self.journal, self.identity, self.host, self.publisher)
        self.transaction.prepare()
        self.baseline = self.host.capture_preservation()
        self.host.fail = 'revalidate'
        with self.assertRaises(RuntimeError):
            self.transaction.apply()
        self.host.fail = None
        self.original = self.journal.read_bytes()
        self.original_metadata = self.publisher.record.read_bytes()
        self.extension = self.root / 'locked-legacy-readmission.json'
        self.extension.write_text('{"scope":"SIMULATED_READMISSION"}\n')
        self.extension.chmod(0o600)
        self.binding = {'path': str(self.extension), 'sha256': sha(self.extension.read_bytes())}
        self.child_path = self.root / 'successor.json'
        self.child_identity = dict(self.identity, transaction_id='successor-transaction', to_release='newer')
        self.child_owner = type('ChildFixture', (), {})()
        self.child_owner.new = {'model': b'{"site":"fixture","release":"newer"}',
                                'manager': b'#!/bin/sh\n# successor guard', 'release': b'newer\n'}
        self.child_owner.journal = self.child_path
        self.child_owner.root = self.root
        self.child_host = SuccessorHost(self.child_owner)
        self.child_publisher = owned.metadata.StatePublisher(self.root, 'successor-transaction')
        self.child = engine.ReplacementTransaction(self.child_path, self.child_identity,
                                                    self.child_host, self.child_publisher)

    def admit(self):
        self.assertTrue(self.host.held)
        return {'legacy_import': dict(self.binding), 'complete_snapshot': copy.deepcopy(self.baseline)}

    def fork(self):
        return self.transaction.fork_pre_fence_supersession(self.child, policy_sha256='d' * 64,
                                                          admission=self.admit)

    def originals_unchanged(self):
        self.assertEqual(self.journal.read_bytes(), self.original)
        self.assertEqual(self.publisher.record.read_bytes(), self.original_metadata)
        self.assert_metadata(self.old)
        self.assertFalse(self.publisher.fence.exists())

    def test_new_release_has_own_identity_and_prepared_metadata(self):
        child = self.fork()
        self.assertEqual(child._load()['phase'], 'PREPARED')
        self.assertEqual(child.identity['to_release'], 'newer')
        self.assertEqual(child._load()['supersession_parent']['identity'], self.identity)
        child._require_effect_authority(child._load())
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused, 'SUPERSEDED'):
            self.transaction.apply()
        self.originals_unchanged()
        self.assertNotIn('guard', self.child_host.calls)

    def test_drift_cannot_be_hidden_by_new_release_fields(self):
        self.child_host.drift = True
        with self.assertRaisesRegex(ValueError, 'PRESERVATION_CHANGED'):
            self.fork()
        self.assertFalse(self.transaction._continuation_file().exists())
        self.assertNotIn('guard', self.child_host.calls)
        self.originals_unchanged()

    def test_crash_after_child_prepared_before_authority_is_non_activatable(self):
        with patch.object(self.transaction, '_publish_continuation_authority', side_effect=SystemExit('injected crash')):
            with self.assertRaises(SystemExit):
                self.fork()
        self.assertEqual(self.child._load()['phase'], 'PREPARED')
        with self.assertRaises((engine.ReplacementTransactionRefused, FileNotFoundError)):
            self.child.apply()
        self.assertNotIn('guard', self.child_host.calls)
        self.originals_unchanged()
        # Re-prove original facts and exact child preservation; never replay effects.
        self.fork()
        self.child._require_effect_authority(self.child._load())
        self.originals_unchanged()

    def test_crash_before_capture_can_resume_only_same_parent_policy_and_identity(self):
        self.child_host.fail = 'preserve'
        with self.assertRaises(RuntimeError):
            self.fork()
        self.assertEqual(self.child._load()['phase'], 'SUPERSESSION_PREPARING')
        self.child_host.fail = None
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused, 'CHILD_REQUIRES_REVIEW'):
            self.transaction.fork_pre_fence_supersession(self.child, policy_sha256='e' * 64, admission=self.admit)
        self.fork()
        self.originals_unchanged()

    def test_actual_process_kill_releases_locks_and_leaves_no_activatable_orphan(self):
        pid = os.fork()
        if pid == 0:
            try:
                with patch.object(self.transaction, '_publish_continuation_authority',
                                  side_effect=lambda value: os.kill(os.getpid(), signal.SIGKILL)):
                    self.fork()
            finally:
                os._exit(91)
        _, status = os.waitpid(pid, 0)
        self.assertTrue(os.WIFSIGNALED(status))
        self.assertEqual(os.WTERMSIG(status), signal.SIGKILL)
        self.assertEqual(self.child._load()['phase'], 'PREPARED')
        self.assertFalse(self.transaction._continuation_file().exists())
        with self.assertRaises((engine.ReplacementTransactionRefused, FileNotFoundError)):
            self.child.apply()
        # The private journal locks were released by the kernel; exact same
        # admission resumes the preparation without replaying any runtime effect.
        self.fork()
        self.child._require_effect_authority(self.child._load())
        self.originals_unchanged()

    def test_parent_drift_after_publication_blocks_every_child_effect(self):
        self.fork()
        self.journal.write_bytes(self.original + b' ')
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused, 'ORIGINAL_CHANGED'):
            self.child.apply()
        self.assertNotIn('guard', self.child_host.calls)

    def test_readmission_tamper_after_publication_blocks_every_child_effect(self):
        self.fork()
        self.extension.write_bytes(self.extension.read_bytes() + b' ')
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused, 'EXTENSION_CHANGED'):
            self.child.apply()
        self.assertNotIn('guard', self.child_host.calls)

    def test_wrong_child_marker_and_ended_media_are_refused(self):
        self.host.ended_restarted = True
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused, 'NO_EFFECTS_PROOF'):
            self.fork()
        self.host.ended_restarted = False
        self.fork()
        marker = self.transaction._continuation_file()
        value = json.loads(marker.read_text())
        value['child_path'] = str(self.root / 'other.json')
        marker.write_text(json.dumps(value))
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused, 'CHILD_NOT_ACTIVE'):
            self.child.apply()
        self.assertNotIn('guard', self.child_host.calls)

    def test_parent_started_effect_and_wrong_site_are_not_supersedable(self):
        self.child.site = 'wrong-site'
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused, 'DISTINCT_SIGNED'):
            self.fork()
        self.child.site = self.child.identity['site']
        record = self.transaction._load()
        record['last_effect'] = 'DATABASE_REINITIALIZATION'
        self.transaction._save(record, 'FAILED_PRE_DATABASE')
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused, 'NOT_A_PROVEN'):
            self.fork()


# Avoid accidentally inheriting/repeating the broader fixture tests.
for name in list(vars(owned.Transactions)):
    if name.startswith('test_') and name not in Supersession.__dict__:
        setattr(Supersession, name, None)

if __name__ == '__main__':
    unittest.main()

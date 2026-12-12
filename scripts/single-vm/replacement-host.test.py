"""Owned pure fixtures: refusal boundaries, no host commands or activation."""
import importlib.util
import json
import hashlib
from pathlib import Path
import tempfile
import types
import unittest
import os
import sys
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('replacement_host', HERE / 'replacement_host.py')
host = importlib.util.module_from_spec(spec); spec.loader.exec_module(host)


class GuardBoundaries(unittest.TestCase):
    def test_real_child_receives_only_the_live_owned_lock_descriptor(self):
        with tempfile.TemporaryDirectory() as dirname:
            path=Path(dirname)/'owned-lock';fd=os.open(path,os.O_RDWR|os.O_CREAT|os.O_EXCL,0o600)
            adapter=host.LinuxReplacementHost('/owned-fixture','a'*64)
            try:
                adapter.held=True;adapter._global_lock_fd=fd
                code="import json,os;f=int(os.environ['DARSHAN_SECURITY_GUARD_LOCK_FD']);print(json.dumps({'inode':os.fstat(f).st_ino,'owner':int(os.environ['DARSHAN_SECURITY_GUARD_LOCK_OWNER_PID'])}))"
                value=json.loads(adapter.command([sys.executable,'-c',code],env=dict(os.environ,
                    DARSHAN_SECURITY_GUARD_LOCK_FD='99999',DARSHAN_SECURITY_GUARD_LOCK_OWNER_PID='1')))
                self.assertEqual(value,{'inode':os.fstat(fd).st_ino,'owner':os.getpid()})
                adapter.held=False
                code="import json,os;print(json.dumps([k for k in os.environ if k.startswith('DARSHAN_SECURITY_GUARD_LOCK_')]))"
                self.assertEqual(json.loads(adapter.command([sys.executable,'-c',code],env=dict(os.environ,
                    DARSHAN_SECURITY_GUARD_LOCK_FD='99999',DARSHAN_SECURITY_GUARD_LOCK_OWNER_PID='1'))),[])
            finally:os.close(fd)

    def test_fixed_staging_identity_refuses_other_hosts_before_commands(self):
        with patch.object(host.os, 'geteuid', return_value=0), \
             patch.object(host.socket, 'gethostname', return_value='other-host'), \
             patch.object(host.subprocess, 'run', side_effect=AssertionError('No host command allowed')):
            with self.assertRaises(host.HostRefused): host.staging_identity()

    def test_fresh_only_package_cannot_enter_replacement_or_create_host_state(self):
        with tempfile.TemporaryDirectory() as dirname:
            package = Path(dirname); (package / 'checksums').mkdir()
            names = ['SINGLE_VM.json', 'REPLACEMENT.json', 'activate-replacement-database.sh',
                     'replacement_host.py', 'check-preserved-live-inputs.py', 'prepare-admin-input.sh',
                     'validate-admin-input.py', 'reinitialize-application-database.sql',
                     'restore-retired-application-database.sql', 'reset-application-valkey.py',
                     'manage-single-vm.sh', 'transfer/install-signed-role.sh', 'replacement_admission.py',
                     'replacement_actuation.py', 'replacement_control.py', 'replacement_transaction.py',
                     'update_metadata.py', 'single_vm_update.py', 'check-host.sh', 'render-rollback-entry.py', 'preservation.py', 'database_fingerprint.py']
            (package / 'checksums/PACKAGE_SHA256SUMS.txt').write_text(''.join('a'*64+'  '+name+'\n' for name in names))
            (package / 'SINGLE_VM.json').write_text(json.dumps({'installation_scope': 'fresh-install-only',
                'site': host.SITE, 'address': host.ADDRESS, 'environment': 'staging'}))
            (package / 'REPLACEMENT.json').write_text('{}')
            adapter = host.LinuxReplacementHost(package, 'a' * 64)
            verifier = types.SimpleNamespace(verify_package=lambda *args: {'status': 'PASS'})
            with patch.object(host, 'staging_identity'), patch.object(host, 'load', return_value=verifier):
                with self.assertRaisesRegex(host.HostRefused, 'SIGNED_STAGING_REPLACEMENT_REQUIRED'):
                    adapter.verify_inputs()
            self.assertIsNone(adapter.package)

    def test_saved_summary_pass_never_substitutes_for_live_admission(self):
        adapter = host.LinuxReplacementHost('/owned-fixture', 'a' * 64)
        adapter.contract = {'status': 'PASS', 'verified': True, 'live_admission': True}
        with self.assertRaisesRegex(host.HostRefused, 'FIXED_REPLACEMENT_CONTRACT_REQUIRED'):
            adapter._actual_admission()

    def test_guard_and_systemd_finalization_require_correct_lock_boundary(self):
        adapter = host.LinuxReplacementHost('/owned-fixture', 'a' * 64)
        with patch.object(adapter, 'command', side_effect=AssertionError('No command allowed')):
            with self.assertRaisesRegex(host.HostRefused, 'GLOBAL_LOCK_REQUIRED'):
                adapter.install_persistent_unit_guard()
            adapter.held = True
            with self.assertRaisesRegex(host.HostRefused, 'SYSTEMD_START_UNDER_GLOBAL_LOCK_REFUSED'):
                adapter.finalize_service_without_held_global_lock()

    def test_unprepared_database_and_bootstrap_actuators_fail_closed(self):
        adapter = host.LinuxReplacementHost('/owned-fixture', 'a' * 64)
        for method in (adapter.reinitialize_application_database, adapter.reset_approved_valkey,
                       adapter.bootstrap_fresh_roles, adapter.start_original_roles_fresh_media):
            with self.assertRaises(host.HostRefused): method()
        import replacement_control as control
        with patch.object(control.host_module, 'staging_identity'), patch.object(control.host_module, 'json_file', side_effect=FileNotFoundError('No protected admission')):
            with self.assertRaises(FileNotFoundError):
                host.check_bootstrap_admission(Path('/owned-state'), Path('/owned-package'))

    def test_ended_barrier_binds_raw_ack_and_actual_database_not_pass_summary(self):
        managed = '0e972444-ffca-4d3f-8a6e-b0fda660c2d0'
        node = 'c3a70363-b514-4798-9431-0a032000c8da'
        epoch = '40fb31ed-39ea-4976-abb2-30d0e30ddb28'
        witness = '17fbeb3e-9f42-4f9e-8514-3e7a6222cd7d'
        raw = json.dumps({'managed_instance_id': managed, 'node_instance_id': node,
                          'authority_epoch': epoch, 'witness_id': witness}).encode()
        checksum = hashlib.sha256(raw).hexdigest()
        expected = {'managed_instance_id': managed, 'node_instance_id': node, 'authority_epoch': epoch,
                    'witness_id': witness, 'proof_body_sha256': checksum, 'status': 'PASS'}
        adapter = host.LinuxReplacementHost('/owned-fixture', 'a' * 64)
        adapter.contract = {'expected_media_proof': expected,
            'expected_ended_media': {'container_id': 'f' * 64, 'image_id': 'sha256:' + 'c' * 64}}
        adapter.containers = [{'id': 'f' * 64, 'role': 'media', 'service': 'media', 'status': 'exited',
                               'exit_code': 137, 'image_id': 'sha256:' + 'c' * 64}]
        database = {**expected, 'observed_dead_at': '2026-12-02T00:00:00', 'accepting_new_runs': False,
                    'pending_runs': 0, 'pending_admissions': 0}
        for kind in ('good', 'ack', 'pending', 'epoch'):
            ack = {'witness_id': witness, 'body_sha256': checksum if kind != 'ack' else '0' * 64}
            observed = dict(database)
            if kind == 'pending': observed['pending_admissions'] = 1
            if kind == 'epoch': observed['authority_epoch'] = 'different'
            def read(path, **kwargs):
                return json.dumps(ack).encode() if str(path).endswith('.ack') else raw
            def query(sql):
                for relation in ('live_runs', 'live_admissions', 'live_media_nodes', 'live_media_death_witnesses'):
                    self.assertRegex(sql, r'(?:FROM|JOIN) public\.' + relation + r'\b')
                return observed
            with patch.object(host, 'read', side_effect=read), \
                 patch.object(adapter, '_pg_readonly', side_effect=query):
                if kind == 'good': self.assertEqual(adapter._ended_barrier(), expected)
                else:
                    with self.assertRaises(host.HostRefused): adapter._ended_barrier()

    def test_postgres_probe_is_readonly_strict_tls_without_password_argv(self):
        adapter = host.LinuxReplacementHost('/owned-fixture', 'a' * 64)
        adapter.postgres_container_id = 'f' * 64
        observed = []
        def command(args, **kwargs):
            observed.append((args, kwargs)); return '{"observed":true}'
        with patch.object(adapter, 'command', side_effect=command):
            self.assertEqual(adapter._pg_readonly('SELECT 1'), {'observed': True})
            with self.assertRaises(host.HostRefused): adapter._pg_readonly('SELECT 1', database='unrelated')
        self.assertEqual(len(observed), 1)
        args, kwargs = observed[0]
        self.assertIn('PGSSLMODE=verify-full', args[8])
        self.assertIn('POSTGRES_PASSWORD_FILE', args[8])
        self.assertTrue(kwargs['stdin'].startswith(b'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;'))
        self.assertIn(b'SET LOCAL search_path=pg_catalog;', kwargs['stdin'])

    def test_staging_never_prepares_shared_supervision_or_starts_roles(self):
        with tempfile.TemporaryDirectory() as dirname:
            adapter = host.LinuxReplacementHost('/owned-fixture', 'a' * 64)
            adapter.package = Path(dirname) / 'package'; adapter.new = Path(dirname) / 'new'
            adapter.old = Path(dirname) / 'old'; adapter.model = {'release': 'fixture-new'}
            adapter.contract = {'expected_pki_checks': {}}; adapter.admission = {'status': 'PASS'}
            calls = []
            def command(args, **kwargs):
                calls.append((args, kwargs))
                if '--archive' in args:
                    role = args[args.index('--role') + 1]
                    (adapter.new / role).mkdir(parents=True)
                if args[0] == 'tar': return 'owned-manifest\n'
                if args[:3] == ['docker', 'compose', '--env-file']:
                    return json.dumps({'services': {name: {'image': 'owned-image'} for name in ('postgres','minio','valkey')}})
                if args[:3] == ['docker', 'image', 'inspect']: return 'sha256:' + 'a' * 64
                return ''
            with patch.object(adapter, 'command', side_effect=command), \
                 patch.object(host, 'read', return_value=b'owned-manifest\n'), \
                 patch.object(adapter, '_preflight_image_references', return_value={'owned-image':'sha256:'+'a'*64}), \
                 patch.object(adapter, '_environment', return_value={}), \
                 patch.object(adapter, '_storage', return_value={'image_id': 'sha256:' + 'a' * 64}):
                adapter._stage()
            self.assertEqual(sum('--archive' in args for args, _kwargs in calls), 6)
            for args, kwargs in calls:
                text = ' '.join(str(arg) for arg in args)
                self.assertNotIn('prepare-host.sh', text)
                self.assertNotIn('./start.sh', text)
                self.assertNotIn('./deploy.sh', text)
                if 'env' in kwargs:
                    self.assertEqual(kwargs['env']['DARSHAN_UPDATE_RESTART_POLICY'], 'no')


if __name__ == '__main__': unittest.main()

"""Pure guard tests; simulated stat ownership, no services or private inputs."""
import importlib.util
from pathlib import Path
import stat
import tempfile
import os
import json
import hashlib
import subprocess
import unittest
from unittest.mock import patch
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location('compiled', Path(__file__).with_name('prepare-compiled-live-runtime.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
BACKEND = Path('/etc/darshan/sites/owned-local-live-20261129/private/backend')
TIME = Path('/run/darshan-owned-time/config')


class MountGuards(unittest.TestCase):
    def check(self, path, overrides=None):
        overrides = overrides or {}
        def lstat(value):
            uid, mode = overrides.get(str(value), (0, stat.S_IFDIR | 0o755))
            return SimpleNamespace(st_uid=uid, st_mode=mode)
        with patch.object(Path, 'lstat', lstat):
            module.validate_protected_mount(path, BACKEND)

    def test_exact_node_backend_and_root_time_are_accepted(self):
        self.check(BACKEND, {str(BACKEND): (1000, stat.S_IFDIR | 0o700)})
        self.check(TIME, {str(TIME): (0, stat.S_IFREG | 0o600)})

    def test_backend_exception_does_not_extend_to_other_node_owned_paths(self):
        for path in (BACKEND.parent / 'other', TIME):
            with self.subTest(path=str(path)), self.assertRaises(ValueError):
                self.check(path, {str(path): (1000, stat.S_IFDIR | 0o700)})

    def test_backend_requires_exact_uid_directory_and_0700(self):
        for uid, mode in ((0, stat.S_IFDIR | 0o700), (1000, stat.S_IFDIR | 0o750), (1000, stat.S_IFREG | 0o700)):
            with self.subTest(uid=uid, mode=mode), self.assertRaises(ValueError):
                self.check(BACKEND, {str(BACKEND): (uid, mode)})

    def test_symlink_or_writable_or_nonroot_ancestor_is_rejected(self):
        for uid, mode in ((0, stat.S_IFLNK | 0o777), (0, stat.S_IFDIR | 0o777), (1000, stat.S_IFDIR | 0o700)):
            with self.subTest(uid=uid, mode=mode), self.assertRaises(ValueError):
                self.check(BACKEND, {str(BACKEND): (1000, stat.S_IFDIR | 0o700), str(BACKEND.parent): (uid, mode)})

    def test_broad_or_traversing_mounts_are_rejected(self):
        for path in ('/', '/run', '/etc', '/tmp', '/run/../etc/secret'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.check(Path(path))


class PreparedInputTests(unittest.TestCase):
    def test_extra_ca_reuses_approved_copied_ca_without_fixture_mount(self):
        with tempfile.TemporaryDirectory(prefix='compiled-role-input-') as temp:
            root = Path(temp)
            ca = root / 'approved.crt'; ca.write_text('PUBLIC TEST CA'); ca.chmod(0o600)
            secret = root / 'database.secret'; secret.write_text('SIMULATED NOT A REAL CREDENTIAL'); secret.chmod(0o600)
            env = {'NODE_ENV': 'production', 'DATABASE_TLS_ENABLED': 'true',
                   'CA_CERT_PATH': str(ca), 'NODE_EXTRA_CA_CERTS': str(ca),
                   'DATABASE_URL_FILE': str(secret)}
            state = {'time_mounts': ['/run/owned-test-clock'], 'private_root': '/etc/darshan/sites/owned-test/private'}
            with patch.object(module, 'validate_protected_mount'):
                module.prepare_role('api', env, state, root, 'sha256:' + 'a' * 64)
            prepared = module.read_env(root / 'api/runtime.env')
            self.assertEqual(prepared['NODE_EXTRA_CA_CERTS'], '/app/certs/ca_cert_path.crt')
            self.assertEqual(prepared['NODE_EXTRA_CA_CERTS'], prepared['CA_CERT_PATH'])
            self.assertNotIn(str(ca), (root / 'api/runtime.env').read_text())

    def test_different_extra_ca_is_rejected_before_copy_or_directory_creation(self):
        with tempfile.TemporaryDirectory(prefix='compiled-role-input-') as temp:
            root = Path(temp)
            env = {'NODE_ENV': 'production', 'DATABASE_TLS_ENABLED': 'true',
                   'CA_CERT_PATH': '/approved/ca.crt', 'NODE_EXTRA_CA_CERTS': '/other/ca.crt'}
            with self.assertRaises(ValueError):
                module.prepare_role('api', env, {}, root, 'sha256:' + 'a' * 64)
            self.assertFalse((root / 'api').exists())


class WitnessCopyTests(unittest.TestCase):
    # Ownership is explicitly simulated for temp-file unit fixtures; no actual
    # native witness, host clock, container or service is touched here.
    def test_exact_witness_bytes_bound_as_one_root_authority_file_without_generic_evidence_copy(self):
        with tempfile.TemporaryDirectory(prefix='compiled-witness-test-') as temp:
            root = Path(temp); fixture = root / 'owned-fixture'; (fixture / 'authority').mkdir(parents=True)
            witness = fixture / 'authority/witness.json'
            data = b'{ "generation": 17, "epoch": "SIMULATED" }\n'
            witness.write_bytes(data); witness.chmod(0o644)
            ca = root / 'approved.crt'; ca.write_text('PUBLIC TEST CA'); ca.chmod(0o600)
            secret = root / 'database.secret'; secret.write_text('SIMULATED'); secret.chmod(0o600)
            output = root / 'output'; output.mkdir()
            env = {'NODE_ENV': 'production', 'DATABASE_TLS_ENABLED': 'true', 'CA_CERT_PATH': str(ca),
                   'DATABASE_URL_FILE': str(secret), 'DARSHAN_PLAYBACK_AUTHORITY_FILE': str(witness)}
            state = {'fixture': str(fixture), 'time_mounts': ['/run/owned-time'], 'private_root': '/etc/owned/private'}
            original_fstat = os.fstat
            def simulated_root_stat(fd):
                values = list(original_fstat(fd)); values[4] = 0
                return os.stat_result(values)
            with patch.object(module, 'TRUSTED_FIXTURE', fixture), patch.object(module.os, 'fstat', simulated_root_stat), patch.object(module, 'validate_protected_mount'):
                result = module.prepare_role('api', env, state, output, 'sha256:' + 'a' * 64)
            self.assertEqual(witness.read_bytes(), data)
            self.assertEqual((output / 'api/playback-authority/witness.json').read_bytes(), data)
            prepared = module.read_env(output / 'api/runtime.env')
            self.assertEqual(prepared['DARSHAN_PLAYBACK_AUTHORITY_FILE'], '/run/darshan-playback-authority/witness.json')
            argv = json.loads((output / 'api/argv.json').read_text())
            self.assertIn(str(output / 'api/playback-authority/witness.json') + ':/run/darshan-playback-authority/witness.json:ro', argv)
            self.assertFalse(any(value.startswith(str(fixture) + ':') for value in argv))
            self.assertFalse(any('/run/darshan-input-evidence' in value for value in argv))
            self.assertEqual(stat.S_IMODE((output / 'api/playback-authority/witness.json').stat().st_mode), 0o644)
            record = next(row for row in result['copied_inputs'] if row['key'] == 'DARSHAN_PLAYBACK_AUTHORITY_FILE')
            self.assertEqual(record['sha256'], hashlib.sha256(data).hexdigest())
            self.assertEqual(record['generation'], 17)
            self.assertTrue(record['original_unchanged'])

    def test_different_witness_path_is_rejected_before_output_mutation(self):
        with tempfile.TemporaryDirectory(prefix='compiled-witness-test-') as temp:
            root = Path(temp)
            env = {'NODE_ENV': 'production', 'DATABASE_TLS_ENABLED': 'true',
                   'DARSHAN_PLAYBACK_AUTHORITY_FILE': '/tmp/other/witness.json'}
            with self.assertRaises(ValueError):
                module.prepare_role('api', env, {'fixture': str(module.TRUSTED_FIXTURE)}, root, 'sha256:' + 'a' * 64)
            self.assertFalse((root / 'api').exists())

    def test_nonroot_witness_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix='compiled-witness-test-') as temp:
            fixture = Path(temp); (fixture / 'authority').mkdir()
            witness = fixture / 'authority/witness.json'; witness.write_text('{}'); witness.chmod(0o644)
            original_fstat = os.fstat
            def simulated_nonroot_stat(fd):
                values = list(original_fstat(fd)); values[4] = 1000
                return os.stat_result(values)
            with patch.object(module, 'TRUSTED_FIXTURE', fixture), patch.object(module.os, 'fstat', simulated_nonroot_stat), self.assertRaises(ValueError):
                module.read_playback_witness({'DARSHAN_PLAYBACK_AUTHORITY_FILE': str(witness)}, {'fixture': str(fixture)})


class RuntimeStateTests(unittest.TestCase):
    def test_fresh_prepared_state_and_stopped_state_are_accepted_without_relabeling(self):
        for status in ('PREPARED_TRANSPORT_ACTIVATION_AND_NATIVE_STOP_PENDING', 'STOPPED_EVIDENCE_RETAINED'):
            state = {'source_commit': 'frozen', 'status': status, 'containers': []}
            module.assert_preparable_state(state, 'frozen', lambda name: None)
            self.assertEqual(state['status'], status)

    def test_running_or_unowned_roles_and_already_started_prepared_state_are_rejected(self):
        state = {'source_commit': 'frozen', 'status': 'PREPARED_TRANSPORT_ACTIVATION_AND_NATIVE_STOP_PENDING', 'containers': []}
        for owner, running in (('site-time-local-live-20261129', True), ('unrelated', False)):
            existing = {'Config': {'Labels': {'com.darshan.qa.owner': owner}}, 'State': {'Running': running}}
            with self.subTest(owner=owner, running=running), self.assertRaises(ValueError):
                module.assert_preparable_state(state, 'frozen', lambda name: existing)
        with self.assertRaises(ValueError):
            module.assert_preparable_state({**state, 'containers': ['old-launch']}, 'frozen', lambda name: None)


class DockerInventoryTests(unittest.TestCase):
    def test_successful_exact_name_absence_never_depends_on_inspect_error_wording(self):
        name = 'darshan-owned-live-api-20261129'
        result = subprocess.CompletedProcess([], 0, stdout=b'', stderr=b'')
        with patch.object(module.subprocess, 'run', return_value=result) as run:
            self.assertIsNone(module.existing_container(name))
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.args[0], ['docker', 'container', 'ls', '--all', '--filter', 'name=^/' + name + '$', '--format', '{{.Names}}'])

    def test_daemon_unavailable_is_not_absence(self):
        result = subprocess.CompletedProcess([], 1, stdout=b'', stderr=b'Cannot connect to the Docker daemon')
        with patch.object(module.subprocess, 'run', return_value=result), self.assertRaises(ValueError):
            module.existing_container('darshan-owned-live-api-20261129')

    def test_actual_lowercase_missing_inspect_after_listing_refuses_race(self):
        name = 'darshan-owned-live-api-20261129'
        listing = subprocess.CompletedProcess([], 0, stdout=(name + '\n').encode(), stderr=b'')
        # Actual captured rc/stdout/stderr; after successful listing this would
        # mean a race, so do not silently assume a safe stable inventory.
        missing = subprocess.CompletedProcess([], 1, stdout=b'[]\n', stderr=b'error: no such object: darshan-owned-live-api-20261129\n')
        with patch.object(module.subprocess, 'run', side_effect=[listing, missing]), self.assertRaises(ValueError):
            module.existing_container(name)


class ServerComponentEqualityTests(unittest.TestCase):
    def test_real_git_host_only_commit_is_accepted_but_any_server_tree_or_dirty_change_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix='compiled-component-tree-') as temp:
            repo = Path(temp)
            def git(*args):
                return subprocess.check_output(['git', '-c', 'user.name=Owned QA', '-c', 'user.email=owned-qa@example.invalid', '-C', str(repo), *args], stderr=subprocess.DEVNULL).decode().strip()
            git('init', '-q')
            (repo / 'darshan-server').mkdir(); (repo / 'darshan-media').mkdir()
            server = repo / 'darshan-server/package.json'; server.write_text('{"name":"owned-test"}\n')
            host = repo / 'darshan-media/host.py'; host.write_text('# original\n')
            git('add', '.'); git('commit', '-qm', 'owned initial fixture'); original = git('rev-parse', 'HEAD')
            host.write_text('# changed host only\n'); git('add', '.'); git('commit', '-qm', 'owned host-only fixture'); combined = git('rev-parse', 'HEAD')
            with patch.object(module, 'REPO', repo):
                proof = module.verify_server_source(original, combined)
                self.assertEqual(proof['status'], 'IDENTICAL_ENTIRE_TRACKED_SERVER_TREE')
                self.assertEqual(proof['server_tree_sha1'], proof['combined_server_tree_sha1'])
                self.assertEqual(proof['comparison_argv'][-5:], ['--exit-code', original, combined, '--', 'darshan-server'])
                server.write_text('{"name":"dirty-change"}\n')
                with self.assertRaises(ValueError):module.verify_server_source(original, combined)
                git('add', '.'); git('commit', '-qm', 'owned server fixture delta'); changed = git('rev-parse', 'HEAD')
                with self.assertRaises(ValueError):module.verify_server_source(original, changed)


if __name__ == '__main__':
    unittest.main()

import json
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from deployment.contract.tests.fixtures import descriptor
from deployment.discovery import inventory as adapter
from deployment.discovery.tests.test_operation_admission import observations


class InventoryAdapterTests(unittest.TestCase):
    def collect(self, model, volume_present=False, volume_failure=False, collector_unreadable=False,
                installed_public=None, installed_mode=0o644):
        raw, _ = observations(model)
        commands = []
        selected = []
        def command(args):
            commands.append(args)
            if args == ['docker', 'volume', 'ls', '-q']:
                output = model['volumes'][0] + '\n' if volume_present else ''
            elif args[:3] == ['docker', 'volume', 'inspect']:
                if volume_failure:
                    return {'exit': 1, 'stdout': '', 'error': 'failed'}
                output = json.dumps([{'Name': args[3], 'Driver': 'local', 'Mountpoint': '/var/lib/docker/volumes/v/_data', 'Options': {}}])
            elif args == ['docker', 'ps', '-aq']:
                output = ''
            elif args[:2] == ['systemctl', 'list-unit-files']:
                output = ''
            elif args == ['ip', '-j', 'address']:
                output = json.dumps([{'addr_info': [{'local': '192.0.2.10'}]}])
            else:
                raise AssertionError('unexpected or mutating command: ' + repr(args))
            return {'exit': 0, 'stdout': output, 'truncated': False}
        def main():
            if collector_unreadable:
                raise PermissionError('protected installation root')
            print(json.dumps(raw))
        module = SimpleNamespace(main=main, command=command)
        def spec(name, path):
            selected.append(str(path))
            return SimpleNamespace(loader=SimpleNamespace(exec_module=lambda value: None))
        with tempfile.TemporaryDirectory() as directory:
            if installed_public is not None:
                trust = Path(directory) / 'etc/darshan/trust/release-signing.pem'
                trust.parent.mkdir(parents=True)
                trust.write_bytes(installed_public)
                trust.chmod(installed_mode)
            def local_path(value):
                if str(value).startswith(('/var/lib/darshan', '/opt/darshan', '/etc/darshan', '/var/lib/postgresql')):
                    return Path(directory) / str(value).lstrip('/')
                return Path(value)
            actual_fstat = adapter.os.fstat
            def root_owned_file(fd):
                info = actual_fstat(fd)
                # Only ownership metadata is simulated; actual bounded file
                # opens and actual openssl DER parsing operate on fixture bytes.
                return SimpleNamespace(st_uid=0, st_mode=info.st_mode, st_nlink=info.st_nlink, st_size=info.st_size)
            with patch.object(adapter.importlib.util, 'spec_from_file_location', side_effect=spec), \
                 patch.object(adapter.importlib.util, 'module_from_spec', return_value=module), \
                 patch.object(adapter, 'Path', side_effect=local_path), \
                 patch.object(adapter.os, 'fstat', side_effect=root_owned_file):
                result = adapter.collect_inventory(model)
        self.assertTrue(selected[0].endswith('/scripts/single-vm/inspect-single-vm.py'))
        self.assertIn(['docker', 'volume', 'ls', '-q'], commands)
        self.assertIn(['docker', 'ps', '-aq'], commands)
        return result

    def test_existing_collector_is_reused_and_complete_empty_probe_is_read_only(self):
        result = self.collect(descriptor())
        self.assertEqual(result['classification'], 'EMPTY')
        self.assertTrue(result['coverage_complete'])
        self.assertFalse(result['target_operations_performed'])

    def test_unmounted_volume_is_still_prior_state(self):
        model = descriptor()
        result = self.collect(model, volume_present=True)
        self.assertEqual(result['classification'], 'UNMANAGED_INCONSISTENT')
        self.assertEqual(result['volumes_unmounted'], [model['volumes'][0]])

    def test_failed_volume_probe_cannot_become_empty(self):
        result = self.collect(descriptor(), volume_present=True, volume_failure=True)
        self.assertEqual(result['classification'], 'UNMANAGED_INCONSISTENT')
        self.assertFalse(result['coverage_complete'])
        self.assertIn('CORROBORATION_FAILED_VOLUMES', result['blockers'])

    def test_unreadable_existing_collector_root_is_incomplete_not_absent(self):
        result = self.collect(descriptor(), collector_unreadable=True)
        self.assertEqual(result['classification'], 'UNMANAGED_INCONSISTENT')
        self.assertFalse(result['coverage_complete'])
        self.assertIn('COLLECTOR_INSPECTION_ERRORS', result['blockers'])

    @unittest.skipUnless(shutil.which('openssl'), 'openssl is an offline prerequisite')
    def test_installed_protected_key_is_snapshotted_and_hashed_as_der(self):
        private = subprocess.run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'],
                                 check=True, capture_output=True).stdout
        public = subprocess.run(['openssl', 'pkey', '-pubout'], input=private, check=True, capture_output=True).stdout
        der = subprocess.run(['openssl', 'pkey', '-pubin', '-outform', 'DER'], input=public,
                             check=True, capture_output=True).stdout
        result = self.collect(descriptor(), installed_public=public.replace(b'\n', b'\r\n'))
        self.assertEqual(result['installed_trust']['state'], 'present')
        self.assertTrue(result['installed_trust']['protected'])
        self.assertEqual(result['installed_trust']['fingerprint_sha256'], hashlib.sha256(der).hexdigest())
        self.assertEqual(result['classification'], 'EMPTY')
        self.assertNotIn('BEGIN PUBLIC KEY', str(result))
        unprotected = self.collect(descriptor(), installed_public=public, installed_mode=0o666)
        self.assertFalse(unprotected['coverage_complete'])
        self.assertEqual(unprotected['installed_trust']['state'], 'unverified')

    @unittest.skipUnless(shutil.which('openssl'), 'openssl is an offline prerequisite')
    def test_corrupt_installed_key_is_unverified_and_never_absent(self):
        result = self.collect(descriptor(), installed_public=b'invalid key bytes')
        self.assertEqual(result['installed_trust']['state'], 'unverified')
        self.assertFalse(result['coverage_complete'])
        self.assertIn('CORROBORATION_FAILED_TRUST', result['blockers'])

    def test_inaccessible_installed_key_parent_is_unverified_not_missing(self):
        original = Path.lstat
        def unreadable(path, *args, **kwargs):
            if path.name == 'release-signing.pem':
                raise PermissionError('protected installed trust parent')
            return original(path, *args, **kwargs)
        with patch.object(Path, 'lstat', autospec=True, side_effect=unreadable):
            result = self.collect(descriptor())
        self.assertEqual(result['installed_trust']['state'], 'unverified')
        self.assertFalse(result['coverage_complete'])
        self.assertIn('CORROBORATION_FAILED_TRUST', result['blockers'])


if __name__ == '__main__':
    unittest.main()

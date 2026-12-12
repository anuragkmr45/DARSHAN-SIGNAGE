"""SIMULATED host guards using real archive/read guards; no Docker or target effects."""
import hashlib
import fcntl
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location('supersession_guard_host', HERE / 'replacement_host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
from deployment import image_archive

REAL_READ = host.read


def fixture_read(path, **kwargs):
    # The fixture owns only a temp tree. Keep real type/link/mode/size guards;
    # map the required root owner to this test process's actual UID only.
    kwargs['owner'] = os.geteuid()
    return REAL_READ(path, **kwargs)


def write(path, raw, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.write_bytes(raw)
    path.chmod(mode)


class StageImageGuards(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='darshan-SIMULATED-supersession-stage-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.adapter = host.LinuxReplacementHost(self.root / 'package', 'a' * 64)
        self.adapter.package = self.root / 'package'
        self.adapter.old, self.adapter.new = self.root / 'old', self.root / 'new'
        self.adapter.model = {'release': 'fixture-new'}
        self.adapter.contract = {'expected_pki_checks': {}}
        self.adapter.admission = {'status': 'PASS', 'scope': 'SIMULATED_NOT_RUNTIME_ADMISSION'}
        self.adapter._environment = lambda *args: {}
        self.reference = 'registry.invalid/owned:fixture'
        self.layer = b'SIMULATED image layer, never loaded'
        self.layer_name = '1' * 64 + '/layer.tar'
        self.config = json.dumps({'architecture': 'amd64', 'os': 'linux', 'rootfs': {'type': 'layers',
            'diff_ids': ['sha256:' + hashlib.sha256(self.layer).hexdigest()]}}, separators=(',', ':')).encode()
        self.image = 'sha256:' + hashlib.sha256(self.config).hexdigest()
        self.existing = [{'Id': self.image, 'RepoTags': [self.reference], 'RepoDigests': []}]
        self.calls, self.loads = [], []
        self.adapter._storage = lambda role, service: {'image_id': self.image}
        self.adapter._sealed_module = lambda name, asset: self.require_inspector(asset)
        self.adapter.command = self.command
        for role in host.ROLES:
            directory = self.adapter.new / role
            write(directory / 'ROLE_MANIFEST.sha256', b'SIMULATED role manifest\n')
            self.archive(role)

    def require_inspector(self, asset):
        self.assertEqual(asset, 'deployment/image_archive.py')
        return image_archive  # exact actual parser, no archive/crypto bypass in it

    def archive(self, role, hidden=False):
        config_name = self.image[7:] + '.json'
        manifest = [{'Config': config_name, 'RepoTags': [self.reference] +
                     (['unrelated:existing'] if hidden else []), 'Layers': [self.layer_name]}]
        path = self.adapter.new / role / 'images/fixture.tar'
        path.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(path, 'w') as archive:
            for name, raw in [(config_name, self.config), (self.layer_name, self.layer),
                              ('manifest.json', json.dumps(manifest).encode())]:
                entry = tarfile.TarInfo(name)
                entry.size = len(raw)
                archive.addfile(entry, io.BytesIO(raw))
        path.chmod(0o600)
        write(path.with_name('IMAGE_MANIFEST.tsv'), ('fixture.tar\t' + self.reference + '\t' + self.image +
              '\tamd64\tlinux\t' + self.image + '\n').encode())

    def command(self, args, **kwargs):
        args = [str(x) for x in args]
        self.calls.append(args)
        if args[0] == 'tar':
            return 'SIMULATED role manifest\n'
        if args[0] == 'openssl':
            return ''  # signature operation belongs to separate qualification
        if args[:3] == ['bash', '-ec', 'cd "$1"; sha256sum -c ROLE_MANIFEST.sha256; ./verify-role.sh']:
            return ''
        if args[:3] == ['bash', '-ec', 'cd "$1"; exec ./load-images.sh']:
            self.loads.append(args)
            return ''  # never invoke Docker or any generated script
        if args[:3] == ['docker', 'image', 'ls']:
            return '\n'.join(x['Id'] for x in self.existing)
        if args[:3] == ['docker', 'image', 'inspect']:
            return self.image + '\n' if '--format' in args else json.dumps(self.existing)
        if args[:2] == ['docker', 'compose']:
            return json.dumps({'services': {x: {'image': self.reference} for x in ('postgres', 'minio', 'valkey')}})
        self.fail('UNEXPECTED_COMMAND_IN_NO_EFFECT_FIXTURE: ' + repr(args))

    def stage(self):
        with patch.object(host, 'read', side_effect=fixture_read):
            self.adapter._stage()

    def test_all_roles_verified_and_exact_image_proven_before_any_load(self):
        self.stage()
        self.assertEqual(len(self.loads), len(host.ROLES))
        first_load = self.calls.index(self.loads[0])
        verifications = [i for i, args in enumerate(self.calls) if './verify-role.sh' in ' '.join(args)]
        self.assertEqual(len(verifications), len(host.ROLES))
        self.assertTrue(all(i < first_load for i in verifications))

    def test_hidden_secondary_archive_tag_blocks_with_zero_loads(self):
        self.archive(host.ROLES[-1], hidden=True)
        with self.assertRaisesRegex(image_archive.ImageArchiveRefused, 'TAG_CLOSURE'):
            self.stage()
        self.assertEqual(self.loads, [])

    def test_unrelated_existing_reference_collision_blocks_with_zero_loads(self):
        self.existing[0]['Id'] = 'sha256:' + 'f' * 64
        with self.assertRaisesRegex(host.HostRefused, 'REFERENCE_COLLISION_BEFORE_LOAD'):
            self.stage()
        self.assertEqual(self.loads, [])

    def test_storage_image_difference_blocks_with_zero_loads(self):
        self.adapter._storage = lambda role, service: {'image_id': 'sha256:' + 'f' * 64}
        with self.assertRaisesRegex(host.HostRefused, 'STORAGE_ENGINE_IMAGE_CHANGED_BEFORE_LOAD'):
            self.stage()
        self.assertEqual(self.loads, [])


class OriginalValkeyBindingGuards(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='darshan-SIMULATED-supersession-url-')
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.owner = host.LinuxReplacementHost(root / 'old-package', 'a' * 64)
        self.successor = host.LinuxReplacementHost(root / 'new-package', 'b' * 64)
        self.owner.state, self.successor.state = root / 'old-tx', root / 'new-tx'
        self.owner.state.mkdir(mode=0o700)
        self.successor.state.mkdir(mode=0o700)
        self.owner.old = self.successor.old = root / 'installed-old'
        for adapter in (self.owner, self.successor):
            adapter.model = {'site': host.SITE, 'from_release': host.OLD_RELEASE}
            adapter.contract = {'security_preservation': 'retain-existing-security-v1'}
            adapter._environment = lambda role: {'VALKEY_URL_FILE': '/run/secrets/valkey-url'}
        self.owner.held = True  # explicit lock simulation, never staging authority
        descriptor = os.open(Path(self.tmp.name) / 'owned-global-lock', os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.owner._global_lock_fd = descriptor
        self.addCleanup(os.close, descriptor)
        self.path = self.owner.state / 'valkey-url'
        self.owner.valkey_url_file = self.path
        self.normal = ('rediss://:SIMULATED-NOT-A-CREDENTIAL@' + host.ADDRESS + ':6379/0').encode()
        write(self.path, self.normal)
        write(self.owner.old / 'backend/secrets/valkey-url', self.normal)
        write(self.owner.old / 'valkey/tls/ca.crt', b'SIMULATED CA')
        self.baseline = {'valkey_url_file': str(self.path)}

    def bound(self):
        return self.successor.borrow_global_lock(self.owner)

    def bind_url(self):
        real_digest = host.digest
        with patch.object(host, 'read', side_effect=fixture_read), \
             patch.object(host, 'digest', side_effect=lambda raw: 'abb9f0fbc7e36277939e0218294a3bd99fd744fb807192f69261e95025470a27' if raw == b'SIMULATED CA' else real_digest(raw)):
            self.successor._bind_valkey_url()

    def test_exact_original_private_url_reused_without_relocation_or_write(self):
        before = self.path.read_bytes(), self.path.stat().st_ino, self.path.stat().st_mode
        with self.bound(), patch.object(host, 'read', side_effect=fixture_read), \
             patch.object(host, 'write', side_effect=AssertionError('No URL write allowed')):
            self.assertTrue(self.successor.reuse_supersession_bindings(self.owner, self.baseline))
            self.bind_url()
        self.assertEqual(self.successor.valkey_url_file, self.path)
        self.assertFalse((self.successor.state / 'valkey-url').exists())
        self.assertEqual((self.path.read_bytes(), self.path.stat().st_ino, self.path.stat().st_mode), before)
        self.assertFalse(self.successor.held)
        self.assertTrue(self.owner.held)

    def test_cold_host_uses_signed_canonical_r2_origin_without_runtime_attribute(self):
        self.successor.contract['supersedes_transaction_id'] = host.R2_TRANSACTION
        self.assertFalse(hasattr(self.successor, '_supersession_valkey_url'))
        with patch.object(host, 'R2_STATE', self.owner.state), \
             patch.object(host, 'write', side_effect=AssertionError('No cold-resume relocation allowed')):
            self.bind_url()
        self.assertEqual(self.successor.valkey_url_file, self.path)
        self.assertFalse((self.successor.state / 'valkey-url').exists())

    def test_cold_host_refuses_wrong_signed_origin_or_conflicting_runtime_path(self):
        self.successor.contract['supersedes_transaction_id'] = 'unrelated-transaction'
        with patch.object(host, 'R2_STATE', self.owner.state):
            with self.assertRaisesRegex(host.HostRefused, 'SIGNED_ORIGINAL_R2_BINDING_REQUIRED'):
                self.bind_url()
            self.successor.contract['supersedes_transaction_id'] = host.R2_TRANSACTION
            self.successor._supersession_valkey_url = self.successor.state / 'valkey-url'
            with self.assertRaisesRegex(host.HostRefused, 'SUPERSESSION_VALKEY_ORIGIN_CHANGED'):
                self.bind_url()
        self.assertFalse((self.successor.state / 'valkey-url').exists())

    def test_wrong_original_path_or_owner_binding_refused(self):
        for kind in ('baseline', 'owner'):
            with self.subTest(kind=kind), self.bound(), patch.object(host, 'read', side_effect=fixture_read):
                original = self.owner.valkey_url_file
                baseline = dict(self.baseline)
                if kind == 'baseline': baseline['valkey_url_file'] = str(self.successor.state / 'valkey-url')
                else: self.owner.valkey_url_file = self.successor.state / 'valkey-url'
                with self.assertRaisesRegex(host.HostRefused, 'CANONICAL_ORIGINAL_VALKEY_BINDING'):
                    self.successor.reuse_supersession_bindings(self.owner, baseline)
                self.owner.valkey_url_file = original
        self.assertFalse(hasattr(self.successor, '_supersession_valkey_url'))

    def test_wrong_private_mode_refused_without_mutation(self):
        self.path.chmod(0o640)
        with self.bound(), patch.object(host, 'read', side_effect=fixture_read):
            with self.assertRaisesRegex(host.HostRefused, 'UNSAFE_HOST_INPUT'):
                self.successor.reuse_supersession_bindings(self.owner, self.baseline)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o640)

    def test_changed_url_bytes_refused_not_repaired(self):
        with self.bound(), patch.object(host, 'read', side_effect=fixture_read), \
             patch.object(host, 'write', side_effect=AssertionError('No repair allowed')):
            self.successor.reuse_supersession_bindings(self.owner, self.baseline)
            self.path.write_bytes(b'changed URL bytes')
            with self.assertRaisesRegex(host.HostRefused, 'CAPTURED_VALKEY_URL_CHANGED'):
                self.bind_url()
        self.assertEqual(self.path.read_bytes(), b'changed URL bytes')

    def test_disappeared_reused_url_is_never_recreated(self):
        with self.bound(), patch.object(host, 'read', side_effect=fixture_read), \
             patch.object(host, 'write', side_effect=AssertionError('Original binding must not be recreated')):
            self.successor.reuse_supersession_bindings(self.owner, self.baseline)
            self.path.unlink()
            with self.assertRaises(host.HostRefused):
                self.bind_url()
        self.assertFalse(self.path.exists())
        self.assertFalse((self.successor.state / 'valkey-url').exists())

    def test_reuse_refuses_unheld_or_nonpreserving_context(self):
        with patch.object(host, 'read', side_effect=fixture_read):
            with self.assertRaisesRegex(host.HostRefused, 'LOCKED_SECURITY_PRESERVING'):
                self.successor.reuse_supersession_bindings(self.owner, self.baseline)
        with self.bound(), patch.object(host, 'read', side_effect=fixture_read):
            self.successor.contract['security_preservation'] = 'other'
            with self.assertRaisesRegex(host.HostRefused, 'LOCKED_SECURITY_PRESERVING'):
                self.successor.reuse_supersession_bindings(self.owner, self.baseline)


if __name__ == '__main__':
    unittest.main(verbosity=2)

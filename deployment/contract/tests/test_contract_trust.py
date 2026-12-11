import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

from deployment.contract import ContractError, verify_inputs
from deployment.contract.tests.fixtures import descriptor


@unittest.skipUnless(shutil.which('openssl'), 'openssl is an offline prerequisite')
class ContractTrustTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keys = tempfile.TemporaryDirectory()
        cls.private = Path(cls.keys.name) / 'private.pem'
        cls.public = Path(cls.keys.name) / 'public.pem'
        subprocess.run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', str(cls.private)], check=True, capture_output=True)
        subprocess.run(['openssl', 'pkey', '-in', str(cls.private), '-pubout', '-out', str(cls.public)], check=True, capture_output=True)
        cls.public.chmod(0o644)
        der = subprocess.run(['openssl', 'pkey', '-pubin', '-in', str(cls.public), '-outform', 'DER'], check=True, capture_output=True).stdout
        cls.key_pin = hashlib.sha256(der).hexdigest()

    @classmethod
    def tearDownClass(cls):
        cls.keys.cleanup()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / 'checksums').mkdir()
        (self.root / 'SITE.json').write_text(json.dumps(descriptor()))
        (self.root / 'controller.py').write_text('raise RuntimeError("must never execute")\n')
        self.sign()

    def sign(self):
        names = sorted(path.relative_to(self.root).as_posix() for path in self.root.rglob('*') if path.is_file() and 'checksums' not in path.parts)
        manifest = ''.join(hashlib.sha256((self.root / name).read_bytes()).hexdigest() + '  ' + name + '\n' for name in names).encode()
        (self.root / 'checksums/PACKAGE_SHA256SUMS.txt').write_bytes(manifest)
        subprocess.run(['openssl', 'dgst', '-sha256', '-sign', str(self.private), '-out', str(self.root / 'checksums/PACKAGE_SHA256SUMS.sig'), str(self.root / 'checksums/PACKAGE_SHA256SUMS.txt')], check=True, capture_output=True)
        self.manifest_pin = hashlib.sha256(manifest).hexdigest()

    def verify(self, **changes):
        args = {'package_root': self.root, 'descriptor_path': 'SITE.json', 'manifest_sha256': self.manifest_pin,
                'trust_anchor_path': self.public, 'trust_anchor_sha256': self.key_pin}
        args.update(changes)
        return verify_inputs(**args)

    def test_external_pin_anchor_and_payload_verify_without_executing_code(self):
        model, receipt = self.verify()
        self.assertEqual(model['site'], 'test-site')
        self.assertEqual(receipt['files_verified'], 2)
        self.assertFalse(receipt['runtime_operations_performed'])

    def test_tamper_unknown_pin_and_unlisted_payload_block(self):
        with self.assertRaisesRegex(ContractError, 'MANIFEST_PIN_MISMATCH'):
            self.verify(manifest_sha256='0' * 64)
        with self.assertRaisesRegex(ContractError, 'TRUST_ANCHOR_PIN_MISMATCH'):
            self.verify(trust_anchor_sha256='0' * 64)
        (self.root / 'controller.py').write_text('tampered')
        with self.assertRaisesRegex(ContractError, 'SIGNED_PACKAGE_FILE_MISMATCH'):
            self.verify()
        self.sign()
        (self.root / 'unexpected.py').write_text('unsigned')
        with self.assertRaisesRegex(ContractError, 'PAYLOAD_CLOSURE_MISMATCH'):
            self.verify()

    def test_package_key_cannot_be_its_own_trust_anchor(self):
        packaged_key = self.root / 'public.pem'
        packaged_key.write_bytes(self.public.read_bytes())
        self.sign()
        with self.assertRaisesRegex(ContractError, 'EXTERNAL_TRUST_ANCHOR_REQUIRED'):
            self.verify(trust_anchor_path=packaged_key)

    def test_unprotected_external_key_and_symlink_payload_block(self):
        with tempfile.TemporaryDirectory() as directory:
            public = Path(directory) / 'public.pem'
            public.write_bytes(self.public.read_bytes())
            public.chmod(0o666)
            with self.assertRaisesRegex(ContractError, 'PROTECTED_EXTERNAL_TRUST_ANCHOR_REQUIRED'):
                self.verify(trust_anchor_path=public)
        (self.root / 'linked').symlink_to('/etc/passwd')
        with self.assertRaisesRegex(ContractError, 'LINKED_PAYLOAD_REFUSED'):
            self.verify()


if __name__ == '__main__':
    unittest.main()

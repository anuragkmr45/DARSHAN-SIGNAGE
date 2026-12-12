"""Actual ephemeral RSA package bindings; target effects NOT RUN."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from deployment import r2_supersession as s
from deployment.contract.site import ContractError, canonical_sha256
from legacy_import import ADDED_KEYS
from single_vm_update import verify_package


def raw(value):
    return json.dumps(value, sort_keys=True).encode()


def sha(value):
    return hashlib.sha256(value).hexdigest()


def cmd(args):
    return subprocess.run(list(map(str, args)), capture_output=True, check=True)


class SignedSupersessionBinding(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.package = self.root / 'delivery'
        (self.package / 'site').mkdir(parents=True)
        (self.package / 'checksums').mkdir()
        self.key = self.root / 'fixture-private'
        self.pub = self.package / 'site/import-authority.pem'
        cmd(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', self.key])
        cmd(['openssl', 'pkey', '-in', self.key, '-pubout', '-out', self.pub])
        self.pin = sha(cmd(['openssl', 'pkey', '-pubin', '-in', self.pub, '-outform', 'DER']).stdout)
        self.release = '2026-12-12-fixture-staging-patch'
        self.tx = 'replacement-20261212-fixture'
        self.ref = 'FIXTURE_OPERATOR_RESET_WITH_SECURITY_PRESERVATION'
        self.descriptor = {'site': s.SITE, 'environment': 'staging', 'release': self.release}
        self.intent = {**self.descriptor, 'action': 'resume', 'transaction_id': self.tx,
                       'from_release': s.OLD, 'authorization_ref': self.ref}
        self.nested = self.package / 'payload/replacement/current'
        (self.nested / 'checksums').mkdir(parents=True)
        (self.nested / 'trust').mkdir()
        (self.nested / 'trust/release-signing.pem').write_bytes(self.pub.read_bytes())
        self.model = {'site': s.SITE, 'environment': 'staging', 'address': '192.168.128.74',
                      'release': self.release, 'from_release': s.OLD}
        self.contract = {'site': s.SITE, 'environment': 'staging', 'address': '192.168.128.74',
                         'transaction_id': self.tx, 'from_release': s.OLD,
                         'supersedes_transaction_id': s.TRANSACTION,
                         'security_preservation': 'retain-existing-security-v1',
                         'authorization': {'preserve_pairing_security_records': True, 'production_activation': False},
                         'staging_approval_valid_through': '2026-12-18T23:59:59+05:30'}
        hashes = {k: 'a' * 64 for k in ('journal', 'preservation', 'metadata', 'site_model', 'replacement_contract')}
        hashes['package_manifest'] = s.ORIGINAL_MANIFEST
        self.policy = {'schema_version': 1, 'kind': 'LEGACY_PRE_FENCE_IMPORT', 'site': s.SITE,
                       'environment': 'staging', 'transaction_id': s.TRANSACTION, 'from_release': s.OLD,
                       'to_release': s.RELEASE, 'original_hashes': hashes,
                       'allowed_added_fields': sorted(ADDED_KEYS), 'authorization_ref': self.ref,
                       'valid_until': '2026-12-18T18:29:59+00:00'}
        policy_path = self.package / 'site/import-policy.json'
        policy_path.write_bytes(raw(self.policy))
        cmd(['openssl', 'dgst', '-sha256', '-sign', self.key, '-out', self.package / 'site/import-policy.sig', policy_path])
        self.config = {'schema_version': 1, 'kind': 'R2_PRE_FENCE_RELEASE_SUPERSESSION',
                       **self.descriptor, 'address': '192.168.128.74', 'from_release': s.OLD,
                       'transaction_id': self.tx, 'authorization_ref': self.ref,
                       'original_transaction_id': s.TRANSACTION, 'original_release': s.RELEASE,
                       'original_hashes': hashes, 'original_package_key_sha256': s.PIN,
                       'new_package_path': self.nested.relative_to(self.package).as_posix(),
                       'security_preservation': 'retain-existing-security-v1',
                       'import_policy': {'path': 'site/import-policy.json', 'sha256': sha(raw(self.policy)),
                                         'signature_path': 'site/import-policy.sig',
                                         'public_key_path': 'site/import-authority.pem', 'authority_sha256': self.pin}}
        self.reader = patch.object(s.control.host_module, 'read', side_effect=lambda path, **_: Path(path).read_bytes())
        self.reader.start()
        self.addCleanup(self.reader.stop)
        self.verifier = patch.object(s.control, 'verify_package',
                                    side_effect=lambda package, digest: verify_package(package, digest, self.pin))
        self.verifier.start()
        self.addCleanup(self.verifier.stop)

    def bind(self):
        (self.nested / 'SINGLE_VM.json').write_bytes(raw(self.model))
        (self.nested / 'REPLACEMENT.json').write_bytes(raw(self.contract))
        nm = self.nested / 'checksums/PACKAGE_SHA256SUMS.txt'
        nm.write_text(''.join(sha(p.read_bytes()) + '  ' + p.relative_to(self.nested).as_posix() + '\n'
                             for p in sorted(self.nested.rglob('*')) if p.is_file() and
                             p not in (nm, self.nested / 'checksums/PACKAGE_SHA256SUMS.sig')))
        cmd(['openssl', 'dgst', '-sha256', '-sign', self.key, '-out', self.nested / 'checksums/PACKAGE_SHA256SUMS.sig', nm])
        self.config.update(new_manifest_sha256=sha(nm.read_bytes()), new_model_sha256=sha(raw(self.model)),
                           new_contract_sha256=sha(raw(self.contract)))
        (self.package / s.PATH).write_bytes(raw(self.config))
        outer = self.package / 'checksums/PACKAGE_SHA256SUMS.txt'
        outer.write_text(''.join(sha(p.read_bytes()) + '  ' + p.relative_to(self.package).as_posix() + '\n'
                                for p in sorted(self.package.rglob('*')) if p.is_file() and p != outer))
        trust = {'status': 'PASS', 'manifest_sha256': sha(outer.read_bytes()),
                 'descriptor_sha256': canonical_sha256(self.descriptor)}
        return s.supersession_binding(self.package, self.intent, self.descriptor, trust)

    def test_exact_distinct_signed_successor_retains_old_identity(self):
        config, values, policy_hash = self.bind()
        self.assertEqual(config['original_release'], s.RELEASE)
        self.assertNotEqual(config['release'], config['original_release'])
        self.assertEqual(sha(values['path']), config['import_policy']['sha256'])
        self.assertEqual(policy_hash, sha(raw(self.config)))

    def test_original_release_cannot_be_relabelled_or_wrong_target_selected(self):
        self.descriptor['release'] = self.intent['release'] = self.config['release'] = s.RELEASE
        with self.assertRaisesRegex(ContractError, 'EXACT_STAGING'):
            self.bind()
        self.descriptor['release'] = self.intent['release'] = self.config['release'] = self.release
        self.config['address'] = '192.168.1.3'
        with self.assertRaisesRegex(ContractError, 'EXACT_STAGING'):
            self.bind()

    def test_security_preservation_is_not_optional_and_production_is_refused(self):
        self.contract['authorization']['preserve_pairing_security_records'] = False
        with self.assertRaisesRegex(ContractError, 'SECURITY_PRESERVING'):
            self.bind()
        self.contract['authorization']['preserve_pairing_security_records'] = True
        self.config['environment'] = self.descriptor['environment'] = self.intent['environment'] = 'production'
        with self.assertRaisesRegex(ContractError, 'EXACT_STAGING'):
            self.bind()

    def test_original_hashes_and_import_authorization_are_bound(self):
        self.config['original_hashes']['package_manifest'] = '0' * 64
        with self.assertRaisesRegex(ContractError, 'EXACT_ORIGINAL'):
            self.bind()
        self.config['original_hashes']['package_manifest'] = s.ORIGINAL_MANIFEST
        self.config['authorization_ref'] = self.intent['authorization_ref'] = 'OTHER'
        with self.assertRaisesRegex(ContractError, 'READMISSION_POLICY_SCOPE'):
            self.bind()

    def test_nested_package_traversal_and_expired_contract_refused(self):
        self.config['new_package_path'] = '../outside'
        with self.assertRaisesRegex(ContractError, 'MANIFESTED_PATH'):
            self.bind()
        self.config['new_package_path'] = self.nested.relative_to(self.package).as_posix()
        self.contract['staging_approval_valid_through'] = '2020-01-01'
        with self.assertRaisesRegex(s.control.host_module.HostRefused, 'EXPIRED'):
            self.bind()


if __name__ == '__main__':
    unittest.main()

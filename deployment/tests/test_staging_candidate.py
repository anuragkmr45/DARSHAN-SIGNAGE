"""Candidate contract and signed collection dispatch; no actual target effects."""
import copy
from contextlib import redirect_stdout
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from deployment.contract.site import ContractError
from deployment.contract.staging_candidate import (
    CONTRACT_PATH, KIND, R2_FROM_RELEASE, R2_MANIFEST, R2_RELEASE, R2_TRANSACTION,
    validate_staging_candidate)
from deployment.contract.trust import verify_inputs
import deployment.staging_candidate as runtime


def descriptor():
    address = '192.168.128.74'
    return {'schema_version': 1, 'site': 'pxe-drdo-single', 'environment': 'staging',
        'release': 'current-delivery',
        'hosts': [{'id': 'staging-single-vm', 'platform': 'linux', 'addresses': [address]}],
        'endpoints': {k: 'https://' + address + ':' + str(p) for k, p in
                      [('cms', 443), ('api', 3000), ('media', 18784), ('object_store', 9000)]},
        'tls': {'mode': 'verify-full', 'ca_sha256': '1' * 64, 'minimum_version': 'TLSv1.2',
                'server_names': [address]},
        'ports': {'cms': 443, 'api': 3000, 'media': 18784, 'object_store': 9000},
        'compatibility': {'family': 'fixture', 'api_contract': 'fixture',
                          'database_schema': {'minimum': 0, 'maximum': 100}},
        'volumes': ['owned-' + str(n) for n in range(6)],
        'policy': {'allowed_actions': ['status', 'verify'],
                   'valid_from': '2020-01-01T00:00:00Z',
                   'valid_until': '2099-01-01T00:00:00Z', 'authorization_refs': {}}}


def contract():
    value = {'schema_version': 1, 'kind': KIND, 'site': 'pxe-drdo-single',
        'environment': 'staging', 'delivery_release': 'current-delivery',
        'source_commit': 'a' * 40,
        'target': {'host': 'staging-single-vm', 'address': '192.168.128.74'},
        'qualification': 'NOT_QUALIFIED', 'operation_scopes': []}
    for operation in ('resume', 'recover'):
        binding = {'site': value['site'], 'environment': 'staging',
            'target_host': value['target']['host'], 'target_address': value['target']['address'],
            'target_release': R2_RELEASE, 'from_release': R2_FROM_RELEASE,
            'transaction_id': R2_TRANSACTION, 'original_manifest_sha256': R2_MANIFEST}
        value['operation_scopes'].append({'id': 'r2-' + operation, 'operation': operation,
            'target_release': R2_RELEASE, 'from_release': R2_FROM_RELEASE,
            'transaction_id': R2_TRANSACTION, 'admission_state': 'REQUIRED_TARGET_COLLECTION',
            'required_inputs': [{'id': 'protected-original-records',
                'collection_command': ['runtime/scripts/single-vm/inspect-single-vm.py'],
                'expected_binding': binding}]})
    return value


class CandidateContract(unittest.TestCase):
    def test_delivery_and_historical_operation_releases_remain_distinct(self):
        value = contract()
        self.assertEqual(validate_staging_candidate(value, descriptor=descriptor()), value)
        self.assertNotEqual(value['delivery_release'], value['operation_scopes'][0]['target_release'])
        result = runtime.assess_operation(value, 'resume', scope_id='r2-resume')
        self.assertEqual(result['reason'], 'STAGING_OPERATION_ADMISSION_RECORDS_REQUIRED')
        self.assertFalse(result['runtime_actions_enabled'])

    def test_strict_kind_schema_environment_qualification_and_unknown_fields(self):
        for key, value in [('schema_version', True), ('kind', 'darshan.production'),
                           ('environment', 'production'), ('qualification', 'PASS'),
                           ('extra', True)]:
            altered = contract(); altered[key] = value
            with self.subTest(key=key), self.assertRaises(ContractError):
                validate_staging_candidate(altered, descriptor=descriptor())

    def test_descriptor_is_readonly_and_exact_single_target(self):
        changes = []
        d = descriptor(); d['policy']['allowed_actions'].append('resume')
        d['policy']['authorization_refs']['resume'] = 'fixture'; changes.append(d)
        d = descriptor(); d['release'] = R2_RELEASE; changes.append(d)
        d = descriptor(); d['hosts'][0]['addresses'].append('192.168.128.75'); changes.append(d)
        d = descriptor(); d['hosts'].append({'id': 'other', 'platform': 'linux',
                                           'addresses': ['192.168.128.75']}); changes.append(d)
        for d in changes:
            with self.subTest(descriptor=d), self.assertRaises(ContractError):
                validate_staging_candidate(contract(), descriptor=d)

    def test_ready_missing_inputs_or_wrong_expected_scope_cannot_create_authority(self):
        for mutate in [lambda s: s.update(admission_state='READY'),
                       lambda s: s.update(required_inputs=[]),
                       lambda s: s['required_inputs'][0]['expected_binding'].update(target_release='other'),
                       lambda s: s['required_inputs'][0]['expected_binding'].update(environment='production'),
                       lambda s: s.update(extra=True)]:
            value = contract(); mutate(value['operation_scopes'][0])
            with self.subTest(value=value), self.assertRaises(ContractError):
                validate_staging_candidate(value)

    def test_exact_r2_original_selector_cannot_be_relabelled_new(self):
        for key, replacement in [('target_release', 'current-delivery'),
                                 ('from_release', 'other')]:
            value = contract(); scope = value['operation_scopes'][0]
            scope[key] = replacement
            scope['required_inputs'][0]['expected_binding'][key] = replacement
            with self.subTest(key=key), self.assertRaisesRegex(ContractError, 'EXACT_R2'):
                validate_staging_candidate(value)
        value = contract()
        value['operation_scopes'][0]['required_inputs'][0]['expected_binding']['original_manifest_sha256'] = '0' * 64
        with self.assertRaisesRegex(ContractError, 'EXACT_R2'):
            validate_staging_candidate(value)

    def test_operation_and_transaction_are_explicit_never_fresh_or_reset_inferred(self):
        for operation, options in [('resume', {}), ('reset', {'scope_id': 'r2-resume'}),
                                   ('resume', {'scope_id': 'r2-resume', 'transaction_id': 'other'}),
                                   ('resume', {'scope_id': 'r2-resume', 'from_release': 'other'}),
                                   ('', {})]:
            with self.subTest(operation=operation), self.assertRaises(ContractError):
                runtime.assess_operation(contract(), operation, **options)

    def test_collection_commands_are_non_shell_readonly_guidance(self):
        for command in [['bash', '-c', 'arbitrary'], ['deploy.sh', '--operation', 'reset'],
                        ['Deploy-Player.exe', '--operation', 'update'],
                        ['deploy.sh', '--operation', 'status', '--operation=reset'],
                        ['runtime/scripts/single-vm/inspect-single-vm.py', '--anything'],
                        ['deploy.sh', '--operation', 'status', '$(secret)'], [None]]:
            value = contract(); value['operation_scopes'][0]['required_inputs'][0]['collection_command'] = command
            with self.subTest(command=command), self.assertRaises(ContractError):
                validate_staging_candidate(value)

    def test_native_candidate_collection_needs_no_sid_or_profile_plan(self):
        for operation in ('status', 'verify'):
            value = contract()
            value['operation_scopes'][0]['required_inputs'][0]['collection_command'] = [
                'Deploy-Player.exe', '--staging-candidate', '--operation', operation]
            with self.subTest(operation=operation):
                self.assertEqual(validate_staging_candidate(value), value)
        commands = [
            ['Deploy-Player.exe', '--staging-candidate', '--operation', 'update'],
            ['Deploy-Player.exe', '--staging-candidate', '--operation', 'unknown'],
            ['Deploy-Player.exe', '--staging-candidate', '--operation', 'status',
             '--operation', 'recover'],
            ['Deploy-Player.exe', '--staging-candidate', '--operation', 'status', 'extra'],
            ['Deploy-Player.exe', '--staging-candidate', '--operation', 'status;update']]
        for command in commands:
            value = contract()
            value['operation_scopes'][0]['required_inputs'][0]['collection_command'] = command
            with self.subTest(command=command), self.assertRaises(ContractError):
                validate_staging_candidate(value)

    def test_input_bindings_are_relative_exact_and_not_the_contract_itself(self):
        for path in ['/etc/private', '../private', 'site/../private', 'site/a:stream',
                     CONTRACT_PATH]:
            value = contract(); value['input_bindings'] = {'record': {'path': path, 'sha256': '0' * 64}}
            with self.subTest(path=path), self.assertRaises(ContractError):
                validate_staging_candidate(value)


class SignedCandidateRuntime(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='owned-staging-candidate-')
        cls.root = Path(cls.temporary.name)
        cls.key = cls.root / 'private.pem'; cls.public = cls.root / 'public.pem'
        subprocess.run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt',
                        'rsa_keygen_bits:2048', '-out', str(cls.key)],
                       check=True, capture_output=True)
        subprocess.run(['openssl', 'pkey', '-in', str(cls.key), '-pubout', '-out', str(cls.public)],
                       check=True, capture_output=True)
        cls.public.chmod(0o600)
        der = subprocess.run(['openssl', 'pkey', '-pubin', '-in', str(cls.public),
                              '-outform', 'DER'], check=True, capture_output=True).stdout
        cls.key_sha = hashlib.sha256(der).hexdigest()

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def setUp(self):
        self.owned = tempfile.TemporaryDirectory(dir=self.root)
        self.package = Path(self.owned.name)
        self.write('site/descriptor.json', descriptor())
        self.write(CONTRACT_PATH, contract())
        self.write('runtime/scripts/single-vm/inspect-single-vm.py', 'NOT_EXECUTED_OWNED_FIXTURE')
        self.sign()

    def tearDown(self):
        self.owned.cleanup()

    def write(self, name, value):
        path = self.package / name; path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value) if not isinstance(value, str) else value)

    def sign(self):
        paths = sorted(p for p in self.package.rglob('*') if p.is_file() and
                       'checksums' not in p.relative_to(self.package).parts)
        manifest = self.package / 'checksums/PACKAGE_SHA256SUMS.txt'
        manifest.parent.mkdir(exist_ok=True)
        manifest.write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest() + '  ' +
                                   p.relative_to(self.package).as_posix() + '\n' for p in paths))
        subprocess.run(['openssl', 'dgst', '-sha256', '-sign', str(self.key), '-out',
                        str(manifest.with_suffix('.sig')), str(manifest)],
                       check=True, capture_output=True)
        self.manifest_sha = hashlib.sha256(manifest.read_bytes()).hexdigest()

    def run_candidate(self, operation='status', **kwargs):
        return runtime.execute_candidate(self.package,
            expected_manifest_sha256=self.manifest_sha, trust_anchor_path=self.public,
            trust_anchor_sha256=self.key_sha, operation=operation, **kwargs)

    def test_real_rsa_outer_closure_and_readonly_collection_are_not_qualification(self):
        with patch.object(runtime, 'collect_inventory', return_value={
                'scope': 'SIMULATED_COLLECTION_NOT_TARGET_ACCEPTANCE',
                'host_matches': True, 'coverage_complete': True}) as collector:
            value = self.run_candidate()
        collector.assert_called_once()
        self.assertEqual(value['status'], 'PASS')
        self.assertEqual(value['qualification'], 'NOT_QUALIFIED')
        self.assertFalse(value['runtime_actions_enabled'])
        self.assertTrue(value['requires_new_immutable_candidate'])

    def test_pending_mutation_does_not_reach_collector_or_any_admission_effect(self):
        with patch.object(runtime, 'collect_inventory') as collector:
            value = self.run_candidate('resume', scope_id='r2-resume',
                                       authorization_ref='AUTHENTIC_REFERENCE_CANNOT_FILL_RECORDS')
        collector.assert_not_called()
        self.assertEqual(value['status'], 'BLOCKED')
        self.assertEqual(value['reason'], 'STAGING_OPERATION_ADMISSION_RECORDS_REQUIRED')
        self.assertEqual(value['operation_scopes'][0]['target_release'], R2_RELEASE)

    def test_wrong_host_and_incomplete_collection_are_recorded_as_blocked(self):
        for observation, reason in [({'host_matches': False, 'coverage_complete': True},
                                    'STAGING_TARGET_IDENTITY_NOT_VERIFIED'),
                                   ({'host_matches': True, 'coverage_complete': False},
                                    'STAGING_TARGET_COLLECTION_INCOMPLETE')]:
            with self.subTest(observation=observation), patch.object(runtime, 'collect_inventory',
                    return_value=observation):
                self.assertEqual(self.run_candidate('verify')['reason'], reason)

    def test_contract_tamper_or_unsigned_extra_refuses_before_collection(self):
        for path in [CONTRACT_PATH, 'unsigned-extra.json']:
            with self.subTest(path=path):
                original = (self.package / path).read_bytes() if (self.package / path).exists() else None
                self.write(path, {'changed': True})
                with patch.object(runtime, 'collect_inventory') as collector, self.assertRaises(ContractError):
                    self.run_candidate()
                collector.assert_not_called()
                if original is None: (self.package / path).unlink()
                else: (self.package / path).write_bytes(original)

    def test_signed_ready_scope_is_still_unsupported(self):
        value = contract(); value['operation_scopes'][0]['admission_state'] = 'READY'
        self.write(CONTRACT_PATH, value); self.sign()
        with self.assertRaisesRegex(ContractError, 'READY_SCOPE_UNSUPPORTED'):
            self.run_candidate('resume', scope_id='r2-resume')

    def test_contract_is_rechecked_after_outer_verification(self):
        original_verifier = runtime.verify_inputs
        def swap_contract(*args, **kwargs):
            verified = original_verifier(*args, **kwargs)
            self.write(CONTRACT_PATH, dict(contract(), qualification='PASS'))
            return verified
        with patch.object(runtime, 'verify_inputs', side_effect=swap_contract), \
             patch.object(runtime, 'collect_inventory') as collector, \
             self.assertRaisesRegex(ContractError, 'SIGNED_STAGING_CANDIDATE_CONTRACT_REQUIRED'):
            self.run_candidate()
        collector.assert_not_called()

    def test_collection_tool_and_input_records_must_be_manifested(self):
        value = contract(); value['input_bindings'] = {
            'record': {'path': 'site/not-present.json', 'sha256': '0' * 64}}
        self.write(CONTRACT_PATH, value); self.sign()
        with self.assertRaisesRegex(ContractError, 'INPUT_NOT_MANIFESTED'):
            self.run_candidate()
        self.write(CONTRACT_PATH, contract())
        (self.package / 'runtime/scripts/single-vm/inspect-single-vm.py').unlink(); self.sign()
        with self.assertRaisesRegex(ContractError, 'TOOL_NOT_MANIFESTED'):
            self.run_candidate()

    def test_existing_trust_verifier_default_stays_unchanged(self):
        value, receipt = verify_inputs(self.package, 'site/descriptor.json', self.manifest_sha,
                                       self.public, self.key_sha)
        self.assertEqual(value, descriptor())
        self.assertTrue(receipt['files_verified'] >= 3)
        with self.assertRaises(ContractError):
            verify_inputs(self.package, 'site/descriptor.json', '0' * 64,
                          self.public, self.key_sha)

    def test_cli_returns_structured_blocked_without_unsolicited_override_flags(self):
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            result = runtime.main(['--skip-admission'])
        self.assertEqual(result, 2)
        self.assertFalse(json.loads(stdout.getvalue())['runtime_actions_enabled'])


if __name__ == '__main__':
    unittest.main()

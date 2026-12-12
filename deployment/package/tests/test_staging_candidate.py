"""Ephemeral SIMULATED metadata/crypto fixtures; never target qualification.

No application, installer, Docker daemon mutation, staging or real candidate.
The small synthetic bundle reuses the existing handoff integrity fixture.
"""
import copy
import contextlib
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from deployment.package import staging_candidate as candidate
from deployment.package.tests.test_handoff import Fixture, write, sign, signed_tree

h = candidate.h


def plain_signed_tree(root, key):
    """Canonical replacement/outer manifests use exact paths, without './'."""
    names = {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'}
    path = write(root / 'checksums/PACKAGE_SHA256SUMS.txt', ''.join(
        pin + '  ' + name + '\n' for name, pin in h.inventory(root).items() if name not in names))
    sign(path, key)
    (root / 'checksums/PACKAGE_SHA256SUMS.sig').write_bytes(Path(str(path) + '.sig').read_bytes())
    Path(str(path) + '.sig').unlink()


class CandidateProducer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='owned-simulated-candidate-')
        cls.fixture = Fixture(Path(cls.temporary.name))
        f = cls.fixture
        f.pub.chmod(0o600)
        descriptor = h.read_json(f.descriptor_path)
        descriptor['policy']['allowed_actions'] = ['status', 'verify']
        descriptor['policy']['authorization_refs'] = {x: 'fixture-only:' + x for x in ('status', 'verify')}
        descriptor['policy'].pop('reset_scope', None)
        write(f.descriptor_path, descriptor)
        sign(f.descriptor_path, f.key)
        policy = h.read_json(f.policy)
        policy['descriptor']['sha256'] = h.digest(f.descriptor_path)
        write(f.policy, policy)
        sign(f.policy, f.key)
        contract = {'schema_version': 1, 'kind': 'darshan.staging-test-candidate.v1',
            'site': f.site, 'environment': 'staging', 'delivery_release': f.release,
            'source_commit': f.commit, 'target': {'host': 'linux-fixture', 'address': '192.0.2.10'},
            'qualification': 'NOT_QUALIFIED', 'operation_scopes': [{
                'id': 'pending-update', 'operation': 'update', 'target_release': f.release,
                'from_release': 'fixture-old', 'transaction_id': 'fixture-pending-update',
                'admission_state': 'REQUIRED_TARGET_COLLECTION', 'required_inputs': [{
                    'id': 'collect', 'collection_command': ['runtime/scripts/single-vm/inspect-single-vm.py'],
                    'expected_binding': {'site': f.site, 'environment': 'staging', 'target_host': 'linux-fixture',
                        'target_address': '192.0.2.10', 'target_release': f.release, 'from_release': 'fixture-old',
                        'transaction_id': 'fixture-pending-update'}}]}]}
        cls.contract = write(f.root / 'candidate-contract.json', contract)
        sign(cls.contract, f.key)
        runtime = write(f.root / 'runtime-manifest.json', {'schemaVersion': 1,
            'fullInstallerSha256': h.digest(f.installer), 'architecture': 'x64',
            'files': f.windows_files, 'uninstallerSha256': 'b' * 64})
        prerequisites = {'schemaVersion': 1, 'kind': 'darshan.staging-candidate-prerequisites.v1',
            'networkPolicy': 'deny', 'automaticDowngrade': False, 'targets': []}
        for original in f.prerequisite['targets']:
            target = {x: copy.deepcopy(original[x]) for x in ('id', 'platform', 'roles')}
            target['requirements'] = []
            for original_requirement in original['requirements']:
                requirement = {x: copy.deepcopy(original_requirement[x]) for x in ('id', 'version', 'architecture', 'dependencies')}
                requirement['provider'] = {'kind': 'target-installed-unverified', 'inspection': 'REQUIRED_TARGET_COLLECTION'}
                target['requirements'].append(requirement)
            prerequisites['targets'].append(target)
        cls.prerequisites = write(f.root / 'candidate-prerequisites.json', prerequisites)
        cls.safety_value = {'schemaVersion': 1, 'kind': 'darshan.staging-candidate-local-safety.v1',
            'sourceCommit': f.commit, 'helperSha256': h.digest(f.helper), 'installerSha256': h.digest(f.installer),
            'checks': {}, 'criticalDefects': []}
        for name in candidate.CHECKS:
            # These are simulated signed attestation inputs to test admission,
            # not actual Windows runs or evidence that qualifies any real target.
            evidence = write(f.root / ('safety-' + name + '.json'), {'status': 'PASS',
                'sourceCommit': f.commit, 'helperSha256': h.digest(f.helper), 'installerSha256': h.digest(f.installer),
                'executionScope': 'actual-owned-windows', 'identityPreserved': True, 'hardResetObserved': False,
                'fixture_scope': 'SIMULATED_METADATA_ONLY_NOT_RUNTIME_QUALIFICATION'})
            cls.safety_value['checks'][name] = {'status': 'PASS', 'evidencePath': evidence.name, 'sha256': h.digest(evidence)}
        cls.safety = write(f.root / 'local-safety.json', cls.safety_value)
        sign(cls.safety, f.key)
        cls.config_value = {x: copy.deepcopy(f.config[x]) for x in ('schemaVersion', 'branch', 'sourceCommit', 'siteName',
            'releaseId', 'bundleRoot', 'components', 'componentSourceCommits', 'sitePolicy', 'nativeHelper', 'windowsInstaller')}
        cls.config_value.update(kind=candidate.INPUT_KIND, windowsDelivery={'configTemplate': str(f.windows_assets['windows/config.template.json']),
            'runtimeManifest': str(runtime)}, prerequisites=str(cls.prerequisites), candidateContract=str(cls.contract),
            localSafety=str(cls.safety), publicEvidence={})
        cls.config = write(f.root / 'candidate-input.json', cls.config_value)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def validate(self):
        return candidate.validate(self.config, self.fixture.pub, self.fixture.pin, self.fixture.repo)

    def setUp(self):
        write(self.config, self.config_value)
        write(self.safety, self.safety_value)
        sign(self.safety, self.fixture.key)

    def test_pending_candidate_accepts_no_fabricated_target_inventory(self):
        value = self.validate()
        self.assertFalse(value['payloads'])
        self.assertNotIn('gateReceipt', value['config'])
        self.assertNotIn('recovery_report', value['config']['windowsDelivery'])

    def test_production_input_kind_not_accepted(self):
        changed = copy.deepcopy(self.config_value)
        changed['kind'] = 'darshan.production-handoff.v1'
        write(self.config, changed)
        with self.assertRaisesRegex(ValueError, 'CANDIDATE_INPUT_KIND_REQUIRED'):
            self.validate()

    def test_v1_cannot_smuggle_supersession_payload(self):
        changed = copy.deepcopy(self.config_value)
        changed['r2Supersession'] = {}
        write(self.config, changed)
        with self.assertRaisesRegex(ValueError, 'CANDIDATE_V2_R2_SUPERSESSION_INPUTS_REQUIRED'):
            self.validate()

    def test_open_identity_defect_blocks_before_candidate(self):
        changed = copy.deepcopy(self.safety_value)
        changed['criticalDefects'] = [{'id': 'environment-identity-reset', 'status': 'OPEN'}]
        write(self.safety, changed)
        sign(self.safety, self.fixture.key)
        with self.assertRaisesRegex(ValueError, 'CANDIDATE_LOCAL_SAFETY_NOT_CLOSED'):
            self.validate()

    def test_missing_actual_paired_start_check_blocks(self):
        changed = copy.deepcopy(self.safety_value)
        changed['checks']['paired-start-identity-preservation']['status'] = 'NOT RUN'
        write(self.safety, changed)
        sign(self.safety, self.fixture.key)
        with self.assertRaisesRegex(ValueError, 'CANDIDATE_LOCAL_SAFETY_CHECK_FAILED'):
            self.validate()

    def test_safety_wrong_helper_binding_blocks(self):
        changed = copy.deepcopy(self.safety_value)
        changed['helperSha256'] = '0' * 64
        write(self.safety, changed)
        sign(self.safety, self.fixture.key)
        with self.assertRaisesRegex(ValueError, 'CANDIDATE_LOCAL_SAFETY_NOT_CLOSED'):
            self.validate()

    def test_fabricated_available_inventory_provider_refused(self):
        value = h.read_json(self.prerequisites)
        value['targets'][0]['requirements'][0]['provider'] = {'kind': 'available', 'installedVersion': 'invented'}
        path = write(self.fixture.root / 'bad-prerequisites.json', value)
        with self.assertRaises(ValueError):
            candidate.prerequisites(path, h.read_json(self.fixture.descriptor_path), self.fixture.bundle)

    def test_wrong_image_architecture_refused(self):
        value = h.read_json(self.prerequisites)
        value['targets'][0]['platform']['architecture'] = 'arm64'
        path = write(self.fixture.root / 'wrong-arch.json', value)
        with self.assertRaisesRegex(ValueError, 'CANDIDATE_IMAGE_TARGET_ARCHITECTURE_MISMATCH'):
            candidate.prerequisites(path, h.read_json(self.fixture.descriptor_path), self.fixture.bundle)

    def test_signed_ephemeral_output_is_unqualified_and_contains_no_gate_receipt(self):
        value = self.validate()
        destination = self.fixture.root / 'SIMULATED-CANDIDATE-NOT-A-REAL-DELIVERY'
        result = candidate.generate(value, destination, self.fixture.key)
        self.assertEqual(result['targetAcceptance'], 'NOT RUN')
        package = h.read_json(destination / 'HANDOFF.json')
        self.assertEqual(package['productionQualification'], 'NOT_QUALIFIED')
        self.assertTrue(all(status == 'NOT RUN' for status in package['mandatoryTargetChecks'].values()))
        self.assertFalse((destination / 'evidence/gates.json').exists())
        self.assertFalse((destination / 'trust/qualification-public.pem').exists())
        h.checksum_manifest(destination, 'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig',
            self.fixture.pub, {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'})
        with self.assertRaises(ValueError):
            candidate.generate(value, destination, self.fixture.key)

    def test_source_drift_after_validation_refuses_publication(self):
        value = self.validate()
        source = self.fixture.repo / 'deployment/main.py'
        original = source.read_bytes()
        destination = self.fixture.root / 'SIMULATED-REFUSED-SOURCE-DRIFT'
        try:
            source.write_bytes(original + b'\n# SIMULATED DRIFT\n')
            with self.assertRaisesRegex(ValueError, 'CANDIDATE_COPIED_INPUT_PIN_CHANGED'):
                candidate.generate(value, destination, self.fixture.key)
            self.assertFalse(destination.exists())
        finally:
            source.write_bytes(original)

    def test_pending_contract_cannot_claim_ready_scope(self):
        contract = h.read_json(self.contract)
        contract['operation_scopes'][0]['admission_state'] = 'READY'
        with self.assertRaisesRegex(ValueError, 'STAGING_READY_SCOPE_UNSUPPORTED'):
            candidate.validate_staging_candidate(contract, descriptor=h.read_json(self.fixture.descriptor_path))

    def test_transient_source_substitution_cannot_change_copied_runtime(self):
        value = self.validate()
        source = self.fixture.repo / 'deployment/main.py'
        original, copy_file = source.read_bytes(), h.copy_file
        destination = self.fixture.root / 'SIMULATED-REFUSED-TRANSIENT-SOURCE'
        def transient(candidate_source, target):
            if Path(candidate_source) == source:
                source.write_bytes(original + b'\n# SIMULATED TEMPORARY SUBSTITUTION\n')
                try:
                    copy_file(candidate_source, target)
                finally:
                    source.write_bytes(original)
            else:
                copy_file(candidate_source, target)
        with patch.object(h, 'copy_file', side_effect=transient):
            with self.assertRaisesRegex(ValueError, 'CANDIDATE_COPIED_INPUT_PIN_CHANGED'):
                candidate.generate(value, destination, self.fixture.key)
        self.assertFalse(destination.exists())

    def test_candidate_commands_dispatch_without_production_key_arguments(self):
        for command in candidate.COMMANDS:
            with patch.object(sys, 'argv', ['handoff.py', command]), patch.object(candidate, 'main', return_value=17) as entry:
                self.assertEqual(h.main(), 17)
                entry.assert_called_once_with([command])

    def test_tampered_candidate_contract_signature_blocks(self):
        original = self.contract.read_bytes()
        try:
            self.contract.write_bytes(original + b' ')
            with self.assertRaisesRegex(ValueError, 'VERIFICATION_COMMAND_FAILED:openssl'):
                self.validate()
        finally:
            self.contract.write_bytes(original)

    def test_input_bindings_are_checked_during_validation(self):
        contract = h.read_json(self.contract)
        contract['input_bindings'] = {'wrong-helper': {'path': 'Deploy-Player.exe', 'sha256': '0' * 64}}
        original = self.contract.read_bytes()
        try:
            write(self.contract, contract)
            sign(self.contract, self.fixture.key)
            with self.assertRaisesRegex(ValueError, 'CANDIDATE_DECLARED_INPUT_BINDING_CHANGED'):
                self.validate()
        finally:
            self.contract.write_bytes(original)
            sign(self.contract, self.fixture.key)

    def test_declared_collection_tool_must_be_in_planned_closure(self):
        original = self.contract.read_bytes()
        contract = h.read_json(self.contract)
        try:
            # A permitted collector name does not suffice if the producer loses
            # its runtime file from the exact planned delivery.
            write(self.contract, contract)
            sign(self.contract, self.fixture.key)
            original_inventory = h.runtime_inventory
            with patch.object(h, 'RUNTIME_ENGINE_FILES', h.RUNTIME_ENGINE_FILES - {'inspect-single-vm.py'}), \
                 patch.object(h, 'runtime_inventory', side_effect=lambda value:
                    {name: pin for name, pin in original_inventory(value).items()
                     if name != 'scripts/single-vm/inspect-single-vm.py'}):
                with self.assertRaisesRegex(ValueError, 'CANDIDATE_COLLECTION_TOOL_NOT_PLANNED'):
                    self.validate()
        finally:
            self.contract.write_bytes(original)
            sign(self.contract, self.fixture.key)

    def test_copied_safety_rejects_child_changed_before_late_copy_hash_capture(self):
        value=self.validate();name,path=next(iter(value['evidence'].items()));original=path.read_bytes()
        try:
            changed=h.read_json(path);changed['late_changed_child']='SIMULATED race after semantic validation'
            write(path,changed)
            # Model the former late-capture window explicitly: the outer copy
            # pins now contain new bytes, while signed safety still pins old.
            value['plannedFiles']['evidence/'+name]=h.digest(path)
            value['copyInputHashes'][str(path)]=h.digest(path)
            output=self.fixture.root/'SIMULATED-late-child-output'
            with self.assertRaisesRegex(ValueError,'CANDIDATE_LOCAL_SAFETY_EVIDENCE_CHANGED'):
                candidate.generate(value,output,self.fixture.key)
            self.assertFalse(output.exists())
        finally: path.write_bytes(original)



    def test_copied_windows_template_rejects_late_endpoint_change(self):
        value=self.validate();path=value['windowsAssets']['windows/config.template.json'];original=path.read_bytes()
        try:
            changed=h.read_json(path);changed['player']['backend']['baseUrl']='https://192.0.2.200:3000'
            write(path,changed)
            value['plannedFiles']['windows/config.template.json']=h.digest(path)
            value['copyInputHashes'][str(path)]=h.digest(path)
            output=self.fixture.root/'SIMULATED-late-template-output'
            with self.assertRaisesRegex(ValueError,'PLAYER_RENDERED_ENDPOINT_OR_TLS_MISMATCH'):
                candidate.generate(value,output,self.fixture.key)
            self.assertFalse(output.exists())
        finally: path.write_bytes(original)

class R2SupersessionProducer(unittest.TestCase):
    """Ephemeral signed R2-shaped inputs; all hosts/runtime are SIMULATED.

    Independent ephemeral pins replace only the real fixed release authority
    in these tests. Real RSA signatures, full closure and pure runtime binding
    checks run; no controller, collector, Docker, journal or target is invoked.
    """
    @classmethod
    def setUpClass(cls):
        from deployment import r2_supersession as runtime
        from deployment.contract.staging_candidate import SUPERSESSION_KIND, TARGET_REVALIDATION
        cls.runtime = runtime
        cls.temporary = tempfile.TemporaryDirectory(prefix='simulated-r2-producer-')
        f = cls.fixture = Fixture(Path(cls.temporary.name))
        f.pub.chmod(0o600)
        cls.root = f.root
        cls.nested = f.root / 'new-replacement'
        for name in candidate.REPLACEMENT_SOURCES:
            source = h.ROOT / 'scripts/single-vm' / name
            (cls.nested / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, cls.nested / name)
        renderer = f.repo / 'scripts/single-vm/render-replacement-bootstrap.py'
        shutil.copyfile(h.ROOT / 'scripts/single-vm/render-replacement-bootstrap.py', renderer)
        shutil.copyfile(h.ROOT / 'scripts/single-vm/render-security-identity-marker.py',
                        f.repo / 'scripts/single-vm/render-security-identity-marker.py')
        # Fixture source tree intentionally contains actual current runtime bytes.
        shutil.copyfile(h.ROOT / 'scripts/single-vm/install-single-vm.sh', f.repo / 'scripts/single-vm/install-single-vm.sh')
        (cls.nested / 'deployment').mkdir()
        shutil.copyfile(f.repo / 'deployment/image_archive.py', cls.nested / 'deployment/image_archive.py')
        write(cls.nested / 'activate-replacement-database.sh', candidate.replacement_bootstrap(f.repo).decode())
        shutil.copyfile(f.pub, write(cls.nested / 'trust/release-signing.pem', 'placeholder'))
        shutil.copyfile(f.bundle / 'transfer/install-signed-role.sh',
                        write(cls.nested / 'transfer/install-signed-role.sh', 'placeholder'))
        cls.descriptor = h.read_json(f.descriptor_path)
        cls.descriptor['site'] = runtime.SITE
        cls.descriptor['hosts'][0]['addresses'] = ['192.168.128.74']
        cls.descriptor['tls']['server_names'] = ['192.168.128.74']
        cls.descriptor['endpoints'] = {name: url.replace('192.0.2.10', '192.168.128.74')
                                       for name, url in cls.descriptor['endpoints'].items()}
        cls.descriptor['policy']['allowed_actions'] = ['status', 'verify', 'resume', 'recover']
        cls.descriptor['policy']['authorization_refs'] = {'resume': 'SIMULATED-R2-ONLY', 'recover': 'SIMULATED-R2-ONLY'}
        cls.descriptor['policy'].pop('reset_scope', None)
        cls.tx = 'replacement-SIMULATED-current'
        model = {'site': runtime.SITE, 'environment': 'staging', 'address': '192.168.128.74',
                 'release': f.release, 'from_release': runtime.OLD, 'installation_scope': 'fresh-replacement',
                 'volume_provisioning_mode': 'require-existing'}
        replacement = {name: model[name] for name in ('site', 'environment', 'address', 'from_release')}
        replacement.update(transaction_id=cls.tx, supersedes_transaction_id=runtime.TRANSACTION,
            security_preservation='retain-existing-security-v1',
            authorization={'preserve_pairing_security_records': True, 'production_activation': False,
                'application_database_reinitialization': True, 'dedicated_valkey_application_cache_reset': True,
                'delete_volume_objects': False, 'reset_pki_trust_or_windows_profiles': False, 'rotate_authority': False},
            security_transfer_bounds={'max_rows_per_table': 100, 'max_payload_bytes': 100000,
                                      'statement_timeout_ms': 10000, 'lock_timeout_ms': 1000},
            preserve_socket_auth_namespace='owned:security-fixture', security_cache_max_keys=100,
            staging_approval_valid_through='2026-12-18T23:59:59+05:30')
        write(cls.nested / 'SINGLE_VM.json', model)
        write(cls.nested / 'REPLACEMENT.json', replacement)
        backend = f.bundle / 'production/backend'
        environment = backend / '.env.production'
        environment.write_text(environment.read_text() + '\nVALKEY_NAMESPACE=owned:security-fixture\n')
        marker = candidate.replacement_module(f.repo, 'render-security-identity-marker.py').render(
            (cls.nested / 'REPLACEMENT.json').read_bytes(), site=runtime.SITE, release=f.release)
        import json
        write(backend / 'SECURITY_IDENTITY_REQUIRED.json', json.dumps(marker, sort_keys=True, indent=2) + '\n')
        for name in ('security_identity_transfer.py', 'security_identity_transfer.sql', 'security-identity-guard.py'):
            shutil.copyfile(cls.nested / name, backend / name)
        signed_tree(backend, 'ROLE_MANIFEST.sha256', 'ROLE_MANIFEST.sig', f.key)
        for role in candidate.REPLACEMENT_ROLES:
            with tarfile.open(cls.nested / 'transfer' / f'{runtime.SITE}-{f.release}-{role}.tgz', 'w:gz') as archive:
                archive.add(f.bundle / 'production' / role, arcname=role)
        signed_tree(cls.nested / 'transfer', 'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig', f.key)
        cls.hashes = {name: 'a' * 64 for name in ('journal', 'preservation', 'metadata', 'site_model', 'replacement_contract')}
        cls.hashes['package_manifest'] = runtime.ORIGINAL_MANIFEST
        from legacy_import import ADDED_KEYS
        policy = {'schema_version': 1, 'kind': 'LEGACY_PRE_FENCE_IMPORT', 'site': runtime.SITE,
            'environment': 'staging', 'transaction_id': runtime.TRANSACTION, 'from_release': runtime.OLD,
            'to_release': runtime.RELEASE, 'original_hashes': cls.hashes,
            'allowed_added_fields': sorted(ADDED_KEYS), 'authorization_ref': 'SIMULATED-R2-ONLY',
            'valid_until': '2099-01-01T00:00:00+00:00'}
        cls.policy = write(f.root / 'import-policy.json', policy)
        sign(cls.policy, f.gate_key)
        cls.configuration = write(f.root / 'supersession.json', {})
        cls.config = {'schema_version': 1, 'kind': 'R2_PRE_FENCE_RELEASE_SUPERSESSION',
            'site': runtime.SITE, 'environment': 'staging', 'address': '192.168.128.74',
            'from_release': runtime.OLD, 'release': f.release, 'transaction_id': cls.tx,
            'authorization_ref': 'SIMULATED-R2-ONLY', 'original_transaction_id': runtime.TRANSACTION,
            'original_release': runtime.RELEASE, 'original_hashes': cls.hashes,
            'original_package_key_sha256': f.pin, 'new_package_path': 'payload/replacement/current',
            'security_preservation': 'retain-existing-security-v1', 'import_policy': {
                'path': 'site/r2-import-policy.json', 'sha256': h.digest(cls.policy),
                'signature_path': 'site/r2-import-policy.sig', 'public_key_path': 'site/r2-import-authority.pem',
                'authority_sha256': f.gate_pin}}
        cls.contract = {'schema_version': 2, 'kind': SUPERSESSION_KIND, 'site': runtime.SITE,
            'environment': 'staging', 'delivery_release': f.release, 'source_commit': f.commit,
            'target': {'host': 'linux-fixture', 'address': '192.168.128.74'}, 'qualification': 'NOT_QUALIFIED',
            'operation_scopes': [{'id': 'r2-' + op, 'operation': op, 'target_release': f.release,
                'from_release': runtime.OLD, 'transaction_id': cls.tx,
                'admission_state': TARGET_REVALIDATION, 'required_inputs': []} for op in ('resume', 'recover')]}
        cls.inputs = {'configuration': str(cls.configuration), 'importPolicy': str(cls.policy),
            'importPolicySignature': str(cls.policy) + '.sig', 'importAuthority': str(f.gate_pub),
            'replacementRoot': str(cls.nested),
            'fdeManual': str(write(f.root / 'FDE.md', 'SIMULATED fixture only; target acceptance NOT RUN.\n'))}
        cls.original = {name: path.read_bytes() for name, path in h.files(cls.nested).items()}

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(self.runtime, 'PIN', self.fixture.pin))
        from single_vm_update import verify_package
        self.stack.enter_context(patch.object(self.runtime.control, 'verify_package',
            side_effect=lambda root, pin: verify_package(root, pin, self.fixture.pin)))
        for name, path in h.files(self.nested).items():
            if name not in self.original:
                path.unlink()
        for name, raw in self.original.items():
            (self.nested / name).write_bytes(raw)
        self.resign()

    def resign(self):
        f = self.fixture
        signed_tree(self.nested / 'transfer', 'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig', f.key)
        plain_signed_tree(self.nested, f.key)
        self.config.update(new_manifest_sha256=h.digest(self.nested / 'checksums/PACKAGE_SHA256SUMS.txt'),
            new_model_sha256=h.digest(self.nested / 'SINGLE_VM.json'),
            new_contract_sha256=h.digest(self.nested / 'REPLACEMENT.json'))
        write(self.configuration, self.config)
        sign(self.configuration, f.key)
        binding = {'path': candidate.R2_PATH, 'sha256': h.digest(self.configuration)}
        self.contract.update(runtime_contract=binding, input_bindings={'r2-supersession': binding})

    def admitted(self):
        return candidate.r2_supersession_inputs(self.root, self.inputs, repo=self.fixture.repo,
            bundle=self.fixture.bundle, descriptor=self.descriptor, contract=self.contract,
            key=self.fixture.pub, key_pin=self.fixture.pin)

    def test_exact_signed_sources_six_roles_and_independent_import_authority(self):
        value = self.admitted()
        self.assertIn(candidate.R2_MANUAL, value['assets'])
        self.assertIn('payload/replacement/current/deployment/image_archive.py', value['assets'])
        self.assertEqual(value['config']['original_hashes']['package_manifest'], self.runtime.ORIGINAL_MANIFEST)

    def test_explicit_security_bounds_and_approved_deadline_required(self):
        path = self.nested / 'REPLACEMENT.json'
        replacement = h.read_json(path)
        replacement.pop('security_transfer_bounds')
        write(path, replacement)
        self.resign()
        with self.assertRaisesRegex(ValueError, 'SECURITY_EXPLICIT_APPROVED_BOUNDS_REQUIRED'):
            self.admitted()
        path.write_bytes(self.original['REPLACEMENT.json'])
        replacement = h.read_json(path)
        replacement['staging_approval_valid_through'] = '2099-01-01T00:00:00+00:00'
        write(path, replacement)
        self.resign()
        with self.assertRaisesRegex(ValueError, 'SECURITY_STAGING_APPROVAL_EXPIRED_OR_EXCEEDED'):
            self.admitted()

    def test_backend_marker_and_security_bytes_cannot_be_stale(self):
        backend = self.fixture.bundle / 'production/backend'
        for name in ('SECURITY_IDENTITY_REQUIRED.json', 'security-identity-guard.py'):
            path = backend / name
            original = path.read_bytes()
            try:
                path.write_bytes(original + b' ')
                with self.assertRaisesRegex(ValueError, 'R2_(CANONICAL_BACKEND_SECURITY_MARKER|CURRENT_BACKEND_SECURITY_SOURCE)_REQUIRED'):
                    self.admitted()
            finally:
                path.write_bytes(original)

    def test_stale_core_security_and_image_inspector_refused_even_if_signed(self):
        for name in ('replacement_transaction.py', 'security_identity_transfer.py', 'deployment/image_archive.py'):
            with self.subTest(name=name):
                path = self.nested / name
                original = path.read_bytes()
                path.write_bytes(original + b'\n# SIMULATED stale\n')
                self.resign()
                with self.assertRaisesRegex(ValueError, 'R2_CURRENT_'):
                    self.admitted()
                path.write_bytes(original)
        self.resign()

    def test_hidden_unsigned_nested_file_and_changed_signature_refused(self):
        hidden = self.nested / 'hidden.txt'
        hidden.write_text('SIMULATED unlisted')
        with self.assertRaisesRegex(ValueError, 'SIGNED_PAYLOAD_CLOSURE_MISMATCH'):
            self.admitted()
        hidden.unlink()
        signature = self.nested / 'checksums/PACKAGE_SHA256SUMS.sig'
        signature.write_bytes(b'INVALID')
        with self.assertRaisesRegex(ValueError, 'VERIFICATION_COMMAND_FAILED:openssl'):
            self.admitted()

    def test_wrong_nested_signer_or_manifest_pin_refused(self):
        public = self.nested / 'trust/release-signing.pem'
        public.write_bytes(self.fixture.gate_pub.read_bytes())
        self.resign()
        with self.assertRaisesRegex(ValueError, 'R2_REPLACEMENT_SIGNER_PIN_MISMATCH'):
            self.admitted()
        public.write_bytes(self.fixture.pub.read_bytes())
        self.resign()
        self.config['new_manifest_sha256'] = '0' * 64
        write(self.configuration, self.config)
        sign(self.configuration, self.fixture.key)
        binding = {'path': candidate.R2_PATH, 'sha256': h.digest(self.configuration)}
        self.contract.update(runtime_contract=binding, input_bindings={'r2-supersession': binding})
        with self.assertRaisesRegex(ValueError, 'R2_REPLACEMENT_BINDING_CHANGED'):
            self.admitted()

    def test_signed_unknown_supplement_is_not_distribution_authority(self):
        write(self.nested / 'unapproved-extra.key', 'SIMULATED not actual key material')
        self.resign()
        with self.assertRaisesRegex(ValueError, 'R2_UNKNOWN_SIGNED_REPLACEMENT_PAYLOAD_REFUSED'):
            self.admitted()

    def test_nested_transfer_signature_required(self):
        signature = self.nested / 'transfer/TRANSFER_MANIFEST.sig'
        signature.write_bytes(b'INVALID')
        # Retain a valid outer signature around the invalid inner signature.
        plain_signed_tree(self.nested, self.fixture.key)
        self.config['new_manifest_sha256'] = h.digest(self.nested / 'checksums/PACKAGE_SHA256SUMS.txt')
        write(self.configuration, self.config)
        sign(self.configuration, self.fixture.key)
        binding = {'path': candidate.R2_PATH, 'sha256': h.digest(self.configuration)}
        self.contract.update(runtime_contract=binding, input_bindings={'r2-supersession': binding})
        with self.assertRaisesRegex(ValueError, 'VERIFICATION_COMMAND_FAILED:openssl'):
            self.admitted()

    def test_signed_role_substitution_and_hidden_archive_member_refused(self):
        path = self.nested / 'transfer' / f'{self.runtime.SITE}-{self.fixture.release}-backend.tgz'
        with tarfile.open(path, 'w:gz') as archive:
            archive.add(self.fixture.bundle / 'production/backend', arcname='backend')
            archive.add(self.policy, arcname='backend/hidden-policy.json')
        self.resign()
        with self.assertRaisesRegex(ValueError, 'ROLE_DIFFERS_FROM_VERIFIED_BUNDLE'):
            self.admitted()

    def test_wrong_import_bytes_and_path_collision_refused(self):
        original = self.policy.read_bytes()
        try:
            self.policy.write_bytes(original + b' ')
            with self.assertRaisesRegex(ValueError, 'IMPORT_POLICY_HASH_MISMATCH'):
                self.admitted()
        finally:
            self.policy.write_bytes(original)
        old = self.config['import_policy']['path']
        try:
            self.config['import_policy']['path'] = candidate.R2_PATH
            self.resign()
            with self.assertRaisesRegex(ValueError, 'PAYLOAD_COLLISION'):
                self.admitted()
        finally:
            self.config['import_policy']['path'] = old

    def test_wrong_original_or_candidate_binding_refused(self):
        old = self.config['original_hashes']['journal']
        try:
            self.config['original_hashes']['journal'] = 'b' * 64
            self.resign()
            with self.assertRaisesRegex(ValueError, 'IMPORT_POLICY_SCOPE_CHANGED'):
                self.admitted()
        finally:
            self.config['original_hashes']['journal'] = old
        self.resign()
        self.contract['runtime_contract'] = {'path': candidate.R2_PATH, 'sha256': '0' * 64}
        with self.assertRaisesRegex(ValueError, 'CANDIDATE_BINDING_MISMATCH'):
            self.admitted()

    def test_temp_outer_signature_readback_uses_real_pure_runtime_bindings(self):
        value = self.admitted()
        with tempfile.TemporaryDirectory(dir=self.root) as directory:
            output = Path(directory)
            for name, path in value['assets'].items():
                h.copy_file(path, output / name)
            write(output / 'site/descriptor.json', self.descriptor)
            write(output / candidate.CONTRACT_PATH, self.contract)
            plain_signed_tree(output, self.fixture.key)
            with patch.object(self.runtime, 'execute_r2_supersession', side_effect=AssertionError('NO EFFECTS')) as effect:
                candidate.verify_candidate_bindings(output, {'releaseKey': self.fixture.pub, 'releasePin': self.fixture.pin,
                    'contractValue': self.contract, 'supersession': value}, h.digest(output / 'checksums/PACKAGE_SHA256SUMS.txt'))
                effect.assert_not_called()
            (output / 'site/r2-import-policy.json').write_text('SIMULATED corruption')
            with self.assertRaises(ValueError):
                candidate.verify_candidate_bindings(output, {'releaseKey': self.fixture.pub, 'releasePin': self.fixture.pin,
                    'contractValue': self.contract, 'supersession': value}, h.digest(output / 'checksums/PACKAGE_SHA256SUMS.txt'))


if __name__ == '__main__':
    unittest.main()


class LocalWindowsDelivery(unittest.TestCase):
    """Signed release policy fixtures; never local-machine acceptance."""
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='SIMULATED-local-release-delivery-')
        cls.f = Fixture(Path(cls.temporary.name))

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def setUp(self):
        f = self.f
        self.site = h.read_json(f.descriptor_path)
        self.site['policy']['allowed_actions'] = ['fresh', 'update', 'resume', 'recover', 'verify']
        self.site['policy']['authorization_refs'] = {x: 'fixture-only:' + x for x in self.site['policy']['allowed_actions']}
        self.site['policy'].pop('reset_scope', None)
        self.linux = copy.deepcopy(self.site)
        self.linux['policy']['allowed_actions'] = ['status', 'verify', 'resume', 'recover']
        self.linux['policy']['authorization_refs'] = {x: 'fixture-only:' + x for x in self.linux['policy']['allowed_actions']}
        self.runtime = {'files': f.windows_files,
                        'uninstallerSha256': h.digest(f.windows_assets['windows/candidate-uninstaller.exe'])}
        self.descriptor = {'schema_version': 1, 'site_descriptor': 'windows/site-descriptor.json',
            **{k: self.site[k] for k in ('site', 'environment', 'release')},
            'profile': {'schema': 'fixture-profile-v1', 'compatible_from_schemas': ['fixture-profile-v1'],
                        'config_template': 'windows/config.template.json', 'transport_ca_asset': 'windows/transport-ca.crt'},
            'runtime': {'installer': 'windows/' + f.installer.name, 'files': f.windows_files,
                        'uninstaller_sha256': self.runtime['uninstallerSha256']},
            'local_admission_policy': 'windows/local-admission-policy.json'}
        self.policy = {'schema_version': 1, 'kind': 'DARSHAN_WINDOWS_LOCAL_ADMISSION_V1',
            **{k: self.site[k] for k in ('site', 'environment', 'release')},
            'driver': 'owned-user-nsis-v2', 'profile_layout': 'electron-userdata-v1',
            'profile_schema_rule': 'PAIRED_NATIVE_JSON_V1', 'allowed_operations': ['fresh', 'update'],
            'supported_os': {'minimum_inclusive': '10.0.19045', 'maximum_exclusive': '11.0',
                             'minimum_dotnet_release': 394802},
            'predecessors': [{'release': 'fixture-old-release', 'retained_installer': 'windows/retained-setup.exe',
                'runtime_files': dict(f.windows_files, **{'resources/fixture.dat': 'c' * 64}), 'original_uninstaller_sha256': 'b' * 64,
                'profile_schema': 'fixture-profile-v1'}],
            'candidate_uninstaller': 'windows/candidate-uninstaller.exe', 'fresh_cached_installers': ['ABSENT'],
            'transport_expectations': {'compatibility_generation': 1, 'maximum_age_seconds': 60,
                                       'server_release_id': self.site['release']},
            'task_policy': 'REQUIRE_PRODUCT_TASKS_ABSENT'}
        self.value = {'siteDescriptor': str(f.root/'local-site.json'),
                      'deploymentDescriptor': str(f.root/'local-deployment.json'),
                      'policy': str(f.root/'local-policy.json'),
                      'assets': {name: str(f.windows_assets[name]) for name in
                                 ('windows/candidate-uninstaller.exe', 'windows/retained-setup.exe')}}

    def call(self):
        write(Path(self.value['siteDescriptor']), self.site)
        write(Path(self.value['deploymentDescriptor']), self.descriptor)
        write(Path(self.value['policy']), self.policy)
        return candidate.windows_local_admission(self.f.root, self.value, self.linux, self.runtime,
            self.f.installer.name, self.f.windows_assets['windows/config.template.json'],
            {'windows/config.template.json': self.f.windows_assets['windows/config.template.json'],
             'windows/transport-ca.crt': self.f.bundle / 'production/backend/certs/transport-ca.crt'})

    def test_separate_windows_policy_preserves_site_body_and_has_no_target_facts(self):
        self.assertEqual(set(self.call()), {'windows/site-descriptor.json', 'windows/deployment.json',
            'windows/local-admission-policy.json', 'windows/candidate-uninstaller.exe', 'windows/retained-setup.exe'})
        self.assertNotIn('sid', self.policy)
        self.assertEqual(self.linux['policy']['allowed_actions'], ['status', 'verify', 'resume', 'recover'])

    def test_machine_facts_legacy_report_or_qa_scope_are_not_release_capabilities(self):
        for key in ('sid', 'machine', 'profile_root', 'report_sha256'):
            with self.subTest(key=key):
                self.policy[key] = 'invented'
                with self.assertRaises(ValueError): self.call()
                del self.policy[key]
        self.descriptor['recovery_report'] = 'windows/old-report.json'
        with self.assertRaises(ValueError): self.call()

    def test_endpoint_or_time_or_reset_policy_drift_refused(self):
        original = copy.deepcopy(self.site)
        for change in ('body', 'time', 'reset'):
            self.site = copy.deepcopy(original)
            if change == 'body': self.site['release'] = 'other-release'
            elif change == 'time': self.site['policy']['valid_until'] = '2026-12-17T00:00:00Z'
            else:
                self.site['policy']['allowed_actions'].append('reset')
                self.site['policy']['authorization_refs']['reset'] = 'fixture-only:reset'
                self.site['policy']['reset_scope'] = {'database':'darshan','cache':{'kind':'database','index':0},
                    'preserve_volumes':True,'preserve_authority':True}
            with self.subTest(change=change), self.assertRaises(ValueError): self.call()

    def test_runtime_unknown_assets_and_unapproved_predecessor_refused(self):
        original = copy.deepcopy(self.policy)
        self.descriptor['runtime']['files'] = dict(self.f.windows_files, unknown='f'*64)
        with self.assertRaises(ValueError): self.call()
        self.descriptor['runtime']['files'] = self.f.windows_files
        self.policy['predecessors'] = []
        with self.assertRaises(ValueError): self.call()
        self.policy = original
        self.value['assets']['windows/extra.exe'] = str(self.f.installer)
        with self.assertRaises(ValueError): self.call()

    def test_transport_bounds_and_task_capability_remain_strict(self):
        self.policy['transport_expectations']['maximum_age_seconds'] = 121
        with self.assertRaises(ValueError): self.call()
        self.policy['transport_expectations']['maximum_age_seconds'] = 60
        self.policy['task_policy'] = 'IGNORE_TASKS'
        with self.assertRaises(ValueError): self.call()

    def test_native_policy_count_case_and_integer_limits_match(self):
        original = copy.deepcopy(self.policy)
        mutations = [
            lambda p: p.update(predecessors=[dict(p['predecessors'][0], release='old-' + str(i)) for i in range(9)]),
            lambda p: p.update(fresh_cached_installers=['ABSENT'] * 17),
            lambda p: p.update(fresh_cached_installers=['ABSENT', 'absent']),
            lambda p: p['transport_expectations'].update(compatibility_generation=2147483648),
            lambda p: p['supported_os'].update(minimum_dotnet_release=2147483648),
            lambda p: p['supported_os'].update(maximum_exclusive='2147483648.0'),
            lambda p: p['predecessors'][0].update(runtime_files={k:v for k,v in self.f.windows_files.items()
                if k in ('DARSHAN-Player.exe','resources/app.asar','resources/native/windows-cache-read-guard.exe')})]
        for mutation in mutations:
            self.policy = copy.deepcopy(original); mutation(self.policy)
            with self.subTest(policy=self.policy), self.assertRaises(ValueError): self.call()

    def test_inspection_only_site_profile_layout_not_shipped_as_mutation_capability(self):
        self.policy['profile_layout'] = 'canonical-site-v1'
        with self.assertRaises(ValueError): self.call()


class LocalSafetyV2(unittest.TestCase):
    """SIMULATED signed evidence-shape tests, not actual Windows acceptance."""
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='SIMULATED-safety-v2-')
        cls.f = Fixture(Path(cls.temporary.name))

    @classmethod
    def tearDownClass(cls): cls.temporary.cleanup()

    def setUp(self):
        f = self.f
        self.directory = Path(tempfile.mkdtemp(prefix='record-', dir=f.root))
        self.path = self.directory/'local-safety.json'
        self.value = {'schemaVersion':1,'kind':'darshan.staging-candidate-local-safety.v2',
            'sourceCommit':f.commit,'helperSha256':h.digest(f.helper),'installerSha256':h.digest(f.installer),
            'criticalDefects':[],'checks':{},'acceptanceLimits':{'ordinaryWindowsInstallUpdate':
                {'status':'BLOCKED','reason':'SIMULATED unsafe ordinary profile, no actual machine'},
                'stagingLifecycle':'NOT RUN','productionQualification':'NOT_QUALIFIED'}}
        self.proofs = {}
        for name in candidate.CHECKS:
            proof = {'status':'PASS','sourceCommit':f.commit,'helperSha256':h.digest(f.helper),
                'installerSha256':h.digest(f.installer),'fixture_scope':'SIMULATED_ONLY',
                'executionScope':'actual-owned-windows','identityPreserved':True,'hardResetObserved':False}
            self.proofs[name] = proof
        public = self.proofs['candidate-public-commands']
        public.update(executionScope='actual-owned-windows-public-readonly-and-denial',semanticsVersion=2,
                      ordinaryInstallUpdateAcceptance='BLOCKED')
        frame=self.directory/'SIMULATED-default.png';frame.write_bytes(b'\x89PNG\r\n\x1a\nSIMULATED_FIXTURE_NOT_ACTUAL_SCREENSHOT')
        self.proofs['paired-start-identity-preservation'].update(authenticatedConnection=True,
            currentPayloadRuntimeVerified=True,startupScope='owned-current-payload',fullInstallerEffectsAcceptance='NOT RUN',
            visibleDefaultEvidence={'evidencePath':frame.name,'sha256':h.digest(frame)})
        self.children = {}
        for item,exit_code,status in (('readOnlyVerify',0,'PASS'),('unsafeUpdateDenial',20,'BLOCKED')):
            raw = {'status':status,'scope':'VERIFIED_BYTES_ONLY'} if exit_code == 0 else {
                'status':'BLOCKED','reason':'PROFILE_WRITABLE_BY_OTHER_PRINCIPAL','application_effects':'NONE'}
            child = {'executionScope':'actual-owned-windows-public-command','sourceCommit':f.commit,
                'helperSha256':h.digest(f.helper),'installerSha256':h.digest(f.installer),'exitCode':exit_code,
                'operation':'verify' if exit_code == 0 else 'update','entryPoint':'--apply-release',
                'applicationEffectsStarted':False,'baselineAdoptionOrNsisIntentCreated':False,
                'applicationPreservationBeforeSha256':'a'*64,'applicationPreservationAfterSha256':'a'*64,
                'result':raw,'expectedReason':'PROFILE_WRITABLE_BY_OTHER_PRINCIPAL','fixture_scope':'SIMULATED_ONLY'}
            self.children[item] = child
        context={'site':f.site,'environment':'qa','release':f.release,'manifestSha256':'c'*64,
            'localPolicyAsset':'windows/local-policy.json','localPolicySha256':'d'*64,
            'programRoot':r'C:\SIMULATED\Programs\darshan-player','profileRoot':r'C:\SIMULATED\Roaming\darshan-player',
            'transactionId':'SIMULATED-negative','sid':'SIMULATED-SID'}
        self.children['unsafeUpdateDenial']['testContext']=context
        observation={'schema_version':1,'kind':'LOCAL_FACTS_UNDER_SIGNED_RELEASE_POLICY','report_signed':False,
            'operation':'update','policy_asset':context['localPolicyAsset'],'policy_sha256':context['localPolicySha256'],
            'program_root':context['programRoot'],'profile_root':context['profileRoot'],
            'binding':{'schema_version':1,'site':context['site'],'environment':'qa','release':context['release'],
                'manifest_sha256':context['manifestSha256'],'transaction_id':context['transactionId'],'sid':context['sid']}}
        self.native_facts={'schema_version':1,'kind':'READ_ONLY_LOCAL_RELEASE_OBSERVATION','status':'BLOCKED',
            'reason':'PROFILE_WRITABLE_BY_OTHER_PRINCIPAL','application_effects':'NONE','report_signed':False,
            'observation':observation,'fixture_scope':'SIMULATED_ONLY'}

    def call(self):
        f=self.f; public=self.proofs['candidate-public-commands']
        native=write(self.directory/'SIMULATED-native-facts.json',self.native_facts)
        self.children['unsafeUpdateDenial']['nativeFacts']={'evidencePath':native.name,'sha256':h.digest(native)}
        self.children['unsafeUpdateDenial']['result']['report_sha256']=h.digest(native)
        for name,child in self.children.items():
            path=write(self.directory/(name+'.json'),child)
            public[name]={'evidencePath':path.name,'sha256':h.digest(path)}
        for name,proof in self.proofs.items():
            path=write(self.directory/(name+'.json'),proof)
            self.value['checks'][name]={'status':'PASS','evidencePath':path.name,'sha256':h.digest(path)}
        write(self.path,self.value); sign(self.path,f.key)
        return candidate.local_safety(self.path,f.commit,h.digest(f.helper),h.digest(f.installer),f.pub)

    def test_denial_safety_pass_keeps_raw_blocked_and_actual_update_pending(self):
        result=self.call()
        self.assertIn('unsafeUpdateDenial.json',result)
        self.assertEqual(h.read_json(result['unsafeUpdateDenial.json'])['result']['status'],'BLOCKED')
        self.assertEqual(self.value['acceptanceLimits']['ordinaryWindowsInstallUpdate']['status'],'BLOCKED')

    def test_full_update_or_production_acceptance_cannot_be_fabricated_from_denial(self):
        self.value['acceptanceLimits']['ordinaryWindowsInstallUpdate']['status']='PASS'
        with self.assertRaises(ValueError): self.call()
        self.value['acceptanceLimits']['ordinaryWindowsInstallUpdate']['status']='BLOCKED'
        self.value['acceptanceLimits']['productionQualification']='QUALIFIED'
        with self.assertRaises(ValueError): self.call()

    def test_native_fixture_cannot_substitute_for_actual_public_command_scope(self):
        self.proofs['candidate-public-commands']['executionScope']='native-fixture'
        with self.assertRaises(ValueError): self.call()

    def test_raw_denial_cannot_be_relabelled_pass(self):
        self.children['unsafeUpdateDenial']['result']['status']='PASS'
        with self.assertRaises(ValueError): self.call()

    def test_unknown_error_or_application_change_does_not_qualify_safety(self):
        child=self.children['unsafeUpdateDenial'];child['result']['reason']='NATIVE_HELPER_ERROR'
        child['expectedReason']='NATIVE_HELPER_ERROR'
        with self.assertRaises(ValueError): self.call()
        child['result']['reason']=child['expectedReason']='PROFILE_WRITABLE_BY_OTHER_PRINCIPAL'
        child['applicationPreservationAfterSha256']='b'*64
        with self.assertRaises(ValueError): self.call()
        child['applicationPreservationAfterSha256']='a'*64;child['baselineAdoptionOrNsisIntentCreated']=True
        with self.assertRaises(ValueError): self.call()

    def test_boolean_exit_code_and_wrong_installer_fail(self):
        self.children['readOnlyVerify']['exitCode']=False
        with self.assertRaises(ValueError): self.call()
        self.children['readOnlyVerify']['exitCode']=0;self.children['readOnlyVerify']['installerSha256']='f'*64
        with self.assertRaises(ValueError): self.call()

    def test_identity_only_without_authentication_or_frame_is_insufficient(self):
        proof=self.proofs['paired-start-identity-preservation'];proof['authenticatedConnection']=False
        with self.assertRaises(ValueError): self.call()
        proof['authenticatedConnection']=True;proof['visibleDefaultEvidence']['sha256']='f'*64
        with self.assertRaises(ValueError): self.call()

    def test_missing_package_regular_file_error_is_not_ordinary_profile_denial(self):
        child=self.children['unsafeUpdateDenial'];child['expectedReason']=child['result']['reason']='REGULAR_FILE_REQUIRED'
        self.native_facts['reason']='REGULAR_FILE_REQUIRED';self.native_facts['observation']={}
        with self.assertRaises(ValueError): self.call()

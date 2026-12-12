"""SIMULATED metadata/RSA/source fixtures, never actual R2/host qualification."""
import copy
import io
import json
from pathlib import Path
import shutil
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from deployment.package import r2_inputs as r
from deployment.package.tests.test_handoff import Fixture, write, sign, signed_tree, command
from deployment.package.tests.test_staging_candidate import plain_signed_tree

h = r.h


class R2InputBuilder(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix='SIMULATED-r2-input-builder-')
        f = cls.f = Fixture(Path(cls.temporary.name))
        for name in ('server', 'cms', 'media', 'player'):
            write(f.repo / ('darshan-' + name) / 'SIMULATED-SOURCE.txt', 'SIMULATED component source only\n')
        command(['git', 'add', '.'], f.repo)
        command(['git', '-c', 'user.name=Owned Fixture', '-c', 'user.email=fixture@example.invalid',
                 'commit', '-m', 'SIMULATED component Git trees'], f.repo)
        cls.compiled_commit = command(['git', 'rev-parse', 'HEAD'], f.repo).decode().strip()
        for name in ('render-replacement-bootstrap.py', 'render-security-identity-marker.py'):
            shutil.copyfile(h.ROOT / 'scripts/single-vm' / name, f.repo / 'scripts/single-vm' / name)
        shutil.copyfile(h.ROOT / 'scripts/bundle/install-signed-role.sh', f.repo / 'scripts/bundle/install-signed-role.sh')
        command(['git', 'add', '.'], f.repo)
        command(['git', '-c', 'user.name=Owned Fixture', '-c', 'user.email=fixture@example.invalid',
                 'commit', '-m', 'SIMULATED current canonical input helpers'], f.repo)
        cls.controller_commit = command(['git', 'rev-parse', 'HEAD'], f.repo).decode().strip()
        cls.model = {'schema_version': 1, 'site': r.SITE, 'release': r.RELEASE, 'address': '192.168.128.74',
            'environment': 'staging', 'source_commit': 'a' * 40, 'compiled_source_commit': 'b' * 40,
            'packager_commit': 'a' * 40, 'installation_scope': 'fresh-replacement',
            'volume_provisioning_mode': 'require-existing', 'from_release': r.OLD,
            'old_cms_project': 'darshan-pxe-drdo-single-cms', 'volumes': ['SIMULATED-volume-' + str(x) for x in range(6)],
            'players': '1', 'approved_staging_players': 1, 'planned_fleet_players': '10-15; NOT RUN',
            'simultaneous_live_streams': 'NOT RUN', 'capacity': 'NOT RUN', 'handoff_revision': 2,
            'resource_waiver': {'reference': 'SIMULATED existing approval', 'scope': 'Staging single-player test only',
                                'qualification': 'NOT RUN'},
            'host_requirements': {'os_id': 'ubuntu', 'os_version': '26.04', 'minimum_vcpus': 0,
                'minimum_memory_mib': 0, 'minimum_free_disk_bytes': 53687091200}}
        cls.contract = {'schema_version': 1, 'site': r.SITE, 'environment': 'staging', 'address': '192.168.128.74',
            'from_release': r.OLD, 'transaction_id': r.TRANSACTION, 'candidate_model_sha256': r.canonical_sha256(cls.model),
            'application_database': 'darshan', 'retired_database': 'darshan_retired_original',
            'failed_database': 'darshan_failed_original', 'expected_database_owner': 'postgres',
            'expected_volumes': cls.model['volumes'], 'expected_volume_sources': {name: '/SIMULATED/' + name for name in cls.model['volumes']},
            'expected_containers': [{'name': 'SIMULATED-container-' + str(x)} for x in range(24)],
            'expected_pki_checks': {'SIMULATED-certificate-' + str(x): 'c' * 64 for x in range(24)},
            'expected_ended_media': {'container_id': 'd' * 64, 'restart_allowed': False, 'status': 'exited'},
            'expected_ordinary_authority': {'SIMULATED': 'unchanged'}, 'expected_live_authority': {'SIMULATED': 'unchanged'},
            'expected_media_proof': {'SIMULATED': 'unchanged'}, 'expected_application_oid': None,
            'approved_valkey_db_index': None, 'valkey_index_binding': 'actual_protected_url_at_prepare',
            'authorization': {'reference': 'SIMULATED existing reset approval', 'application_database_reinitialization': True,
                'application_media_reset': True, 'dedicated_valkey_application_cache_reset': True,
                'delete_volume_objects': False, 'reset_pki_trust_or_windows_profiles': False,
                'production_activation': False, 'rotate_authority': False},
            'staging_approval_valid_through': '2026-12-18T23:59:59+05:30'}
        cls.original = f.root / 'SIMULATED-original-sealed'
        write(cls.original / 'SINGLE_VM.json', cls.model)
        write(cls.original / 'REPLACEMENT.json', cls.contract)
        shutil.copyfile(f.pub, write(cls.original / 'trust/release-signing.pem', 'placeholder'))
        (cls.original / 'transfer').mkdir()
        with tarfile.open(cls.original / 'transfer' / f'{r.SITE}-{r.RELEASE}-backend.tgz', 'w:gz') as archive:
            raw = b'VALKEY_NAMESPACE=owned:security-fixture\n'
            member = tarfile.TarInfo('backend/.env.production'); member.size = len(raw)
            archive.addfile(member, io.BytesIO(raw))
        plain_signed_tree(cls.original, f.key)
        cls.original_pin = h.digest(cls.original / 'checksums/PACKAGE_SHA256SUMS.txt')
        for name, directory in f.components.items():
            tree = command(['git', 'rev-parse', cls.controller_commit + ':darshan-' + name], f.repo).decode().strip()
            proof = write(directory / 'BUILD_PROVENANCE.json', {'schema_version': 1, 'assembly_source_commit': cls.controller_commit,
                'compiled_source_commit': cls.controller_commit if name == 'player' else cls.compiled_commit, 'component_tree': tree,
                'release': f.release, 'fixture_scope': 'SIMULATED_NOT_ACTUAL_BUILD'})
            manifest = h.read_json(directory / 'ARTIFACT_MANIFEST.json')
            manifest['sourceCommit'] = cls.controller_commit
            manifest['files'].append({'path': proof.name, 'sha256': h.digest(proof)})
            write(directory / 'ARTIFACT_MANIFEST.json', manifest)
        cls.original_files = h.inventory(cls.original)
        cls.prepared = f.root / 'prepared-base'
        with patch.object(r, 'ORIGINAL_MANIFEST', cls.original_pin), patch.object(r, 'RELEASE_PIN', f.pin):
            cls.base_record = r.prepare_models(**cls.arguments(cls.prepared))

    @classmethod
    def arguments(cls, destination):
        return dict(original_root=cls.original, release_key=cls.f.pub, release=cls.f.release,
            transaction_id='replacement-SIMULATED-new', assembly_source_commit=cls.controller_commit,
            components=cls.f.components, security_bounds={'max_rows_per_table': 50000, 'max_payload_bytes': 67108864,
                'statement_timeout_ms': 30000, 'lock_timeout_ms': 5000},
            retired_database='darshan_retired_simulated_new', failed_database='darshan_failed_simulated_new',
            authorization_ref='SIMULATED-only-source-tests', preserve_socket_auth_namespace='owned:security-fixture',
            security_cache_max_keys=50000, destination=destination, repo=cls.f.repo)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def setUp(self):
        self.authority = patch.object(r, 'RELEASE_PIN', self.f.pin)
        self.authority.start(); self.addCleanup(self.authority.stop)
        self.original_authority = patch.object(r, 'ORIGINAL_MANIFEST', self.original_pin)
        self.original_authority.start(); self.addCleanup(self.original_authority.stop)

    def test_preparation_retains_all_original_references_and_honest_resources(self):
        model, contract = (h.read_json(self.prepared / name) for name in ('SINGLE_VM.json', 'REPLACEMENT.json'))
        for name in ('host_requirements', 'resource_waiver', 'players', 'approved_staging_players', 'volumes', 'capacity'):
            self.assertEqual(model[name], self.model[name])
        for name in ('expected_containers', 'expected_volumes', 'expected_volume_sources', 'expected_pki_checks',
                     'expected_ordinary_authority', 'expected_live_authority', 'expected_ended_media', 'expected_media_proof'):
            self.assertEqual(contract[name], self.contract[name])
        self.assertEqual(contract['candidate_model_sha256'], r.canonical_sha256(model))
        self.assertEqual(contract['supersedes_transaction_id'], r.TRANSACTION)
        self.assertNotIn('compiled_source_commit', model)
        self.assertNotEqual(model['component_provenance']['player']['compiled_source_commit'],
                            model['component_provenance']['server']['compiled_source_commit'])
        self.assertEqual(h.inventory(self.original), self.original_files)
        self.assertEqual(self.base_record['capacity_qualification'], 'NOT RUN')
        self.assertEqual(self.base_record['canonical_builder_input']['BACKEND_SECURITY_PRESERVATION_CONTRACT'],
                         str(self.prepared / 'REPLACEMENT.json'))

    def test_old_outer_manifest_cannot_substitute_for_original_sealed_pin(self):
        with patch.object(r, 'ORIGINAL_MANIFEST', '0' * 64):
            with self.assertRaisesRegex(ValueError, 'R2_EXACT_9900_ORIGINAL_REQUIRED'):
                r.original_inputs(self.original, self.f.pub)

    def test_duplicate_database_name_and_missing_bounds_refuse_without_output(self):
        for field, value, reason in (('retired_database', 'darshan', 'R2_DISTINCT_NEW_DATABASE_NAMES_REQUIRED'),
                                    ('security_bounds', {}, 'SECURITY_EXPLICIT_APPROVED_BOUNDS_REQUIRED'),
                                    ('preserve_socket_auth_namespace', 'foreign:namespace', 'R2_EXPLICIT_ORIGINAL_SOCKET_AUTH_PRESERVATION_REQUIRED'),
                                    ('security_cache_max_keys', True, 'R2_EXPLICIT_ORIGINAL_SOCKET_AUTH_PRESERVATION_REQUIRED')):
            destination = self.f.root / ('refused-' + field)
            args = self.arguments(destination); args[field] = value
            with self.assertRaisesRegex(ValueError, reason):
                r.prepare_models(**args)
            self.assertFalse(destination.exists())

    def test_output_cannot_modify_original_signed_tree_or_exports(self):
        for directory in (self.original, self.f.components['player'], self.f.repo / 'deployment'):
            destination = directory / 'refused-new-output'
            with self.assertRaisesRegex(ValueError, 'R2_OUTPUT_MUST_NOT_MODIFY_OR_ENCLOSE_INPUTS'):
                r.prepare_models(**self.arguments(destination))
            self.assertFalse(destination.exists())

    def test_manifested_provenance_cannot_invent_compiled_component_tree(self):
        directory = self.f.components['player']
        path, manifest_path = directory / 'BUILD_PROVENANCE.json', directory / 'ARTIFACT_MANIFEST.json'
        original, original_manifest = path.read_bytes(), manifest_path.read_bytes()
        destination = self.f.root / 'refused-false-component-tree'
        try:
            proof = h.read_json(path); proof['component_tree'] = '0' * 40
            write(path, proof)
            manifest = h.read_json(manifest_path)
            for entry in manifest['files']:
                if entry['path'] == 'BUILD_PROVENANCE.json':
                    entry['sha256'] = h.digest(path)
            write(manifest_path, manifest)
            with self.assertRaisesRegex(ValueError, 'R2_COMPILED_AND_ASSEMBLY_COMPONENT_TREE_MISMATCH'):
                r.prepare_models(**self.arguments(destination))
            self.assertFalse(destination.exists())
        finally:
            path.write_bytes(original); manifest_path.write_bytes(original_manifest)

    def test_source_drift_and_existing_output_refused(self):
        path = self.f.repo / 'deployment/main.py'
        raw = path.read_bytes()
        try:
            path.write_bytes(raw + b'\n# SIMULATED drift\n')
            with self.assertRaisesRegex(ValueError, 'R2_CLEAN_COMMITTED_SOURCE_REQUIRED'):
                r.prepare_models(**self.arguments(self.f.root / 'refused-source'))
        finally:
            path.write_bytes(raw)
        with self.assertRaisesRegex(ValueError, 'R2_NEW_OUTPUT_REQUIRED'):
            r.prepare_models(**self.arguments(self.prepared))

    def bundle_for(self, root):
        bundle = root / 'bundle'
        shutil.copytree(self.f.bundle, bundle)
        configuration = h.read_json(bundle / 'CONFIGURATION_MANIFEST.json')
        configuration['siteName'] = r.SITE
        configuration['componentProvenance'] = {name: self.base_record['component_manifests'][name] for name in ('server', 'cms', 'media')}
        configuration['componentProvenance']['players'] = [self.base_record['component_manifests']['player']]
        write(bundle / 'CONFIGURATION_MANIFEST.json', configuration)
        backend = bundle / 'production/backend'
        environment = backend / '.env.production'
        environment.write_text(environment.read_text() + '\nVALKEY_NAMESPACE=owned:security-fixture\n')
        shutil.copyfile(self.prepared / 'BACKEND_SECURITY_IDENTITY_REQUIRED.json', backend / 'SECURITY_IDENTITY_REQUIRED.json')
        for name in ('security_identity_transfer.py', 'security_identity_transfer.sql', 'security-identity-guard.py'):
            shutil.copyfile(self.f.repo / 'scripts/single-vm' / name, backend / name)
        signed_tree(backend, 'ROLE_MANIFEST.sha256', 'ROLE_MANIFEST.sig', self.f.key)
        transfer = bundle / 'transfer'
        for path in transfer.glob('*.tgz'):
            path.unlink()
        for role in h.ROLES:
            with tarfile.open(transfer / f'{r.SITE}-{self.f.release}-{role}.tgz', 'w:gz') as archive:
                archive.add(bundle / 'production' / role, arcname=role)
        shutil.copyfile(self.f.repo / 'scripts/bundle/install-signed-role.sh', transfer / 'install-signed-role.sh')
        signed_tree(transfer, 'TRANSFER_MANIFEST.sha256', 'TRANSFER_MANIFEST.sig', self.f.key)
        signed_tree(bundle, 'SHA256SUMS.txt', 'BUNDLE_MANIFEST.sig', self.f.key)
        policy = h.read_json(self.f.policy); policy['siteName'] = r.SITE
        for item in policy['sensitiveInputs']:
            item['sha256'] = h.digest(bundle / item['path'])
        site_policy = write(root / 'policy.json', policy); sign(site_policy, self.f.key)
        return bundle, site_policy

    def test_signed_nested_packet_copies_archives_exact_and_excludes_recovery_role(self):
        with tempfile.TemporaryDirectory(dir=self.f.root) as directory:
            root = Path(directory)
            bundle, policy = self.bundle_for(root)
            destination = root / 'nested'
            result = r.build_nested(prepared_root=self.prepared, bundle_root=bundle, site_policy=policy,
                release_key=self.f.pub, signing_key=self.f.key, destination=destination, repo=self.f.repo)
            self.assertEqual(result['target_acceptance'], 'NOT RUN')
            self.assertEqual(len(list((destination / 'transfer').glob('*.tgz'))), 6)
            for role in r.candidate.REPLACEMENT_ROLES:
                name = f'{r.SITE}-{self.f.release}-{role}.tgz'
                self.assertEqual(h.digest(destination / 'transfer' / name), h.digest(bundle / 'transfer' / name))
            h.checksum_manifest(destination, 'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig',
                self.f.pub, {'checksums/PACKAGE_SHA256SUMS.txt', 'checksums/PACKAGE_SHA256SUMS.sig'})
            self.assertEqual(h.inventory(self.original), self.original_files)

    def test_preparation_tamper_cannot_rebase_original_references(self):
        with tempfile.TemporaryDirectory(dir=self.f.root) as directory:
            root = Path(directory)
            prepared = root / 'prepared'; shutil.copytree(self.prepared, prepared)
            model = h.read_json(prepared / 'SINGLE_VM.json'); model['host_requirements']['minimum_vcpus'] = 99
            write(prepared / 'SINGLE_VM.json', model)
            record = h.read_json(prepared / r.PREPARATION)
            record['prepared_files']['SINGLE_VM.json'] = h.digest(prepared / 'SINGLE_VM.json')
            write(prepared / r.PREPARATION, record)
            with self.assertRaisesRegex(ValueError, 'R2_PREPARED_ORIGINAL_REFERENCES_CHANGED'):
                r.build_nested(prepared_root=prepared, bundle_root=root / 'unused', site_policy=root / 'unused-policy',
                    release_key=self.f.pub, signing_key=self.f.key, destination=root / 'refused', repo=self.f.repo)
            self.assertFalse((root / 'refused').exists())

    def test_transient_copied_core_substitution_refuses_publication(self):
        with tempfile.TemporaryDirectory(dir=self.f.root) as directory:
            root = Path(directory); bundle, policy = self.bundle_for(root)
            original_copy = h.copy_file
            def changed(source, target):
                original_copy(source, target)
                if Path(target).name == 'replacement_transaction.py':
                    Path(target).write_bytes(Path(target).read_bytes() + b'\n# SIMULATED substitution\n')
            with patch.object(h, 'copy_file', side_effect=changed):
                with self.assertRaisesRegex(ValueError, 'R2_COPIED_INPUT_PIN_CHANGED'):
                    r.build_nested(prepared_root=self.prepared, bundle_root=bundle, site_policy=policy,
                        release_key=self.f.pub, signing_key=self.f.key, destination=root / 'refused', repo=self.f.repo)
            self.assertFalse((root / 'refused').exists())


if __name__ == '__main__':
    unittest.main()

from copy import deepcopy
import datetime
import unittest

from deployment.contract import canonical_sha256
from deployment.contract.tests.fixtures import descriptor, intent
from deployment.discovery import normalize_inventory, plan_operation
from deployment.discovery.inventory import COVERAGE, ROLES

NOW = datetime.datetime(2026, 12, 11, 12, 0, tzinfo=datetime.timezone.utc)


def observations(model):
    raw = {'schema_version': 1, 'utc': NOW.isoformat(), 'installed_sites': [], 'containers': [],
           'release_directories': [], 'inspection_errors': []}
    extra = {'coverage': {key: True for key in COVERAGE}, 'volumes': [], 'volume_users': [],
             'journals': [], 'paths': [], 'database': {'state': 'absent'}, 'authority': {'state': 'absent'},
             'units': {'state': 'absent'}, 'host_matches': True, 'ownership_verified': False}
    extra['installed_trust'] = {'state': 'absent'}
    return raw, extra


def managed_observations(model):
    raw, extra = observations(model)
    old = {'site': model['site'], 'environment': model['environment'], 'release': 'release-01', 'volumes': model['volumes']}
    raw['installed_sites'] = [{'files': [
        {'path': '/var/lib/darshan/single-vm/test-site/release', 'release': 'release-01', 'uid': 0, 'mode': '0o600'},
        {'path': '/opt/darshan/single-vm/test-site/SINGLE_VM.json', 'model': old, 'uid': 0, 'mode': '0o640'}]}]
    raw['containers'] = [{'id': str(index) * 64, 'project': 'darshan-test-site-' + role,
        'working_dir': '/opt/darshan/release-01/' + role,
        'config_files': '/opt/darshan/release-01/' + role + '/docker-compose.yml'} for index, role in enumerate(ROLES, 1)]
    extra['volumes'] = [{'name': name} for name in model['volumes']]
    extra['volume_users'] = [{'volume': name, 'project': 'darshan-test-site-' + role} for name, role in zip(model['volumes'], ROLES)]
    extra['database'] = {'state': 'present', 'storage_ownership_verified': True, 'ownership_verified': True, 'schema_version': 75, 'migration_ledger_verified': True}
    extra['authority'] = {'state': 'present', 'binding_verified': True}
    extra['units'] = {'state': 'present', 'binding_verified': True}
    extra['ownership_verified'] = True
    return raw, extra


def receipt(model):
    return {'status': 'PASS', 'source': 'INDEPENDENT_PIN_AND_EXTERNAL_TRUST_ANCHOR',
            'trust_anchor_sha256': 'd' * 64,
            'descriptor_sha256': canonical_sha256(model)}


class OperationAdmissionTests(unittest.TestCase):
    def test_completed_same_version_command_is_only_admitted_with_exact_signed_transaction(self):
        model=descriptor();raw,extra=managed_observations(model)
        for f in raw['installed_sites'][0]['files']:
            if 'model' in f:f['model']['release']=model['release']
            if 'release' in f:f['release']=model['release']
        for c in raw['containers']:
            c['working_dir']=c['working_dir'].replace('/release-01/','/'+model['release']+'/')
            c['config_files']=c['config_files'].replace('/release-01/','/'+model['release']+'/')
        extra['journals']=[{'transaction_id':'tx-original','site':model['site'],'phase':'EXECUTION_COMPLETE','operation':'update',
            'identity':{'site':model['site'],'from_release':'release-01','to_release':model['release'],'contract_sha256':'c'*64},
            'environment':model['environment'],'checksum_verified':True,'ownership_verified':True,
            'original_package_verified':True,'original_manifest_sha256':'e'*64}]
        inventory=normalize_inventory(raw,extra,model);inventory['execution_contract_sha256']='c'*64
        approved=receipt(model);approved['manifest_sha256']='e'*64
        plan=plan_operation(intent(model,'update'),model,inventory,approved,NOW)
        self.assertEqual(plan['status'],'PASS',plan);self.assertTrue(plan['read_only_completed_rerun'])
        resumed=plan_operation(intent(model,'resume'),model,inventory,approved,NOW)
        self.assertEqual(resumed['status'],'PASS',resumed);self.assertTrue(resumed['read_only_completed_rerun'])
        for field in ('checksum_verified','ownership_verified','original_package_verified'):
            changed=deepcopy(inventory);changed['journals'][0][field]=False
            self.assertEqual(plan_operation(intent(model,'update'),model,changed,approved,NOW)['status'],'BLOCKED')
        inventory['execution_contract_sha256']='0'*64
        self.assertEqual(plan_operation(intent(model,'update'),model,inventory,approved,NOW)['status'],'BLOCKED')
    def plan(self, action, model=None, raw=None, extra=None):
        model = model or descriptor()
        if raw is None:
            raw, extra = observations(model)
        inventory = normalize_inventory(raw, extra, model)
        return inventory, plan_operation(intent(model, action), model, inventory, receipt(model), NOW)

    def test_empty_requires_all_independent_coverage(self):
        model = descriptor()
        raw, extra = observations(model)
        inventory, plan = self.plan('fresh', model, raw, extra)
        self.assertEqual(inventory['classification'], 'EMPTY')
        self.assertEqual(plan['plan_status'], 'READY')
        self.assertEqual(plan['status'], 'PASS')
        self.assertFalse(plan['runtime_actions_enabled'])
        extra['coverage']['volumes'] = False
        inventory, plan = self.plan('fresh', model, raw, extra)
        self.assertEqual(inventory['classification'], 'UNMANAGED_INCONSISTENT')
        self.assertEqual(plan['plan_status'], 'BLOCKED')

    def test_missing_marker_does_not_hide_unmounted_volume_or_authority(self):
        model = descriptor()
        raw, extra = observations(model)
        extra['volumes'] = [{'name': model['volumes'][0]}]
        inventory, plan = self.plan('fresh', model, raw, extra)
        self.assertEqual(inventory['volumes_unmounted'], [model['volumes'][0]])
        self.assertEqual(inventory['classification'], 'UNMANAGED_INCONSISTENT')
        self.assertEqual(plan['action'], 'fresh')
        self.assertIn('ACTION_DOES_NOT_MATCH_DISCOVERED_STATE', plan['blockers'])
        self.assertNotIn('reset', plan['action'])
        extra['volumes'] = []
        extra['authority'] = {'state': 'present'}
        self.assertEqual(self.plan('fresh', model, raw, extra)[0]['classification'], 'UNMANAGED_INCONSISTENT')

    def test_copied_directory_is_not_managed_or_empty_proof(self):
        model = descriptor()
        raw, extra = observations(model)
        raw['release_directories'] = [{'directory': '/opt/darshan/release-01', 'roles': []}]
        inventory, _ = self.plan('fresh', model, raw, extra)
        self.assertEqual(inventory['classification'], 'UNMANAGED_INCONSISTENT')
        self.assertFalse(inventory['copied_directories_are_installation_proof'])

    def test_managed_requires_database_authority_unit_and_ownership_corroboration(self):
        model = descriptor()
        raw, extra = managed_observations(model)
        inventory, plan = self.plan('update', model, raw, extra)
        self.assertEqual(inventory['classification'], 'MANAGED')
        self.assertEqual(plan['plan_status'], 'READY')
        self.assertEqual(plan['status'], 'PASS')
        self.assertFalse(plan['runtime_actions_enabled'])
        for field in ('database', 'authority', 'units', 'ownership_verified'):
            changed = deepcopy(extra)
            changed[field] = False if field == 'ownership_verified' else {'state': 'unknown'}
            with self.subTest(field=field):
                self.assertEqual(self.plan('update', model, raw, changed)[0]['classification'], 'UNMANAGED_INCONSISTENT')

    def test_unowned_container_mounting_target_volume_blocks_even_coherent_markers(self):
        model = descriptor()
        raw, extra = managed_observations(model)
        extra['volume_users'].append({'volume': model['volumes'][0], 'project': 'unrelated-project'})
        inventory, plan = self.plan('update', model, raw, extra)
        self.assertIn('TARGET_VOLUME_USED_BY_UNOWNED_CONTAINER', plan['blockers'])
        self.assertEqual(inventory['classification'], 'UNMANAGED_INCONSISTENT')

    def test_schema_and_ledger_are_update_gates_and_no_failure_selects_reset(self):
        model = descriptor()
        raw, extra = managed_observations(model)
        extra['database']['schema_version'] = 100
        extra['database']['migration_ledger_verified'] = False
        _, plan = self.plan('update', model, raw, extra)
        self.assertIn('INSTALLED_DATABASE_SCHEMA_NOT_COMPATIBLE', plan['blockers'])
        self.assertIn('INSTALLED_MIGRATION_LEDGER_NOT_VERIFIED', plan['blockers'])
        self.assertEqual(plan['action'], 'update')

    def test_interrupted_original_transaction_is_explicit_and_corruption_blocks(self):
        model = descriptor()
        raw, extra = observations(model)
        journal = {'transaction_id': 'tx-original', 'site': model['site'], 'phase': 'DATABASE_REINITIALIZATION_STARTED',
                   'identity': {'site': model['site'], 'to_release': model['release']},
                   'environment': model['environment'], 'original_package_verified': True,
                   'original_manifest_sha256': 'c' * 64,
                   'checksum_verified': True, 'ownership_verified': True}
        extra['journals'] = [journal]
        inventory, plan = self.plan('recover', model, raw, extra)
        self.assertEqual(inventory['classification'], 'INTERRUPTED')
        self.assertEqual(plan['plan_status'], 'READY')
        self.assertFalse(plan['activation_allowed'])
        journal['checksum_verified'] = False
        _, plan = self.plan('recover', model, raw, extra)
        self.assertIn('EXACT_VERIFIED_ORIGINAL_TRANSACTION_REQUIRED', plan['blockers'])
        self.assertIn('UNVERIFIED_OR_FOREIGN_JOURNAL', plan['blockers'])

    def test_original_staging_transaction_cannot_be_used_as_production_approval(self):
        model = descriptor('production')
        raw, extra = observations(model)
        extra['journals'] = [{'transaction_id': 'tx-original', 'site': model['site'], 'phase': 'PREPARED',
            'identity': {'site': model['site'], 'to_release': model['release']},
            'environment': 'staging', 'checksum_verified': True, 'ownership_verified': True}]
        _, plan = self.plan('recover', model, raw, extra)
        self.assertIn('ORIGINAL_TRANSACTION_ENVIRONMENT_NOT_VERIFIED', plan['blockers'])
        self.assertIn('ORIGINAL_SIGNED_TRANSACTION_PACKAGE_NOT_VERIFIED', plan['blockers'])

    def test_malformed_inventory_identifiers_fail_closed(self):
        model = descriptor()
        raw, extra = observations(model)
        raw['containers'] = [{'project': {}}]
        extra['volume_users'] = [{'volume': {}, 'project': {}}]
        extra['journals'] = [{'transaction_id': {}, 'phase': 'PREPARED'}]
        inventory = normalize_inventory(raw, extra, model)
        self.assertEqual(inventory['classification'], 'INTERRUPTED')
        self.assertIn('INVALID_CONTAINER_OWNERSHIP', inventory['blockers'])
        self.assertIn('INVALID_TRANSACTION_IDENTITY', inventory['blockers'])

    def test_legacy_cms_needs_exact_cohort_and_remote_backend_relationship(self):
        model = descriptor()
        raw, extra = observations(model)
        raw['containers'] = [{'project': 'darshan-pxe-drdo-cms', 'service': 'cms', 'mounts': [],
                              'working_dir': '/opt/old-cms', 'config_files': '/opt/old-cms/docker-compose.yml',
                              'image_id': 'sha256:' + 'b' * 64}]
        extra['legacy_cms'] = {'cohort_verified': True, 'remote_backend_verified': True}
        self.assertEqual(self.plan('legacy-cms', model, raw, extra)[0]['classification'], 'LEGACY_CMS')
        extra['legacy_cms']['remote_backend_verified'] = False
        self.assertEqual(self.plan('legacy-cms', model, raw, extra)[0]['classification'], 'UNMANAGED_INCONSISTENT')

    def test_stale_or_wrong_descriptor_or_missing_trust_cannot_authorize(self):
        model = descriptor()
        raw, extra = observations(model)
        raw['utc'] = '2026-12-10T00:00:00Z'
        inventory, plan = self.plan('fresh', model, raw, extra)
        self.assertIn('FRESH_LIVE_DISCOVERY_REQUIRED', plan['blockers'])
        plan = plan_operation(intent(model, 'verify'), model, inventory, None, NOW)
        self.assertIn('INDEPENDENT_PACKAGE_AND_DESCRIPTOR_VERIFICATION_REQUIRED', plan['blockers'])
        inventory['descriptor_sha256'] = '0' * 64
        plan = plan_operation(intent(model, 'fresh'), model, inventory, receipt(model), NOW)
        self.assertIn('SITE_BOUND_DISCOVERY_REQUIRED', plan['blockers'])

    def test_status_reports_inconsistency_without_claiming_runtime_admission(self):
        model = descriptor()
        raw, extra = observations(model)
        extra['volumes'] = [{'name': model['volumes'][0]}]
        inventory, plan = self.plan('status', model, raw, extra)
        self.assertEqual(plan['status'], 'PASS')
        self.assertEqual(plan['classification'], 'UNMANAGED_INCONSISTENT')
        self.assertTrue(plan['discovery_blockers'])
        self.assertFalse(plan['activation_allowed'])

    def test_status_blocks_incomplete_or_unreadable_discovery(self):
        model = descriptor()
        raw, extra = observations(model)
        extra['coverage']['collector'] = False
        _, plan = self.plan('status', model, raw, extra)
        self.assertEqual(plan['status'], 'BLOCKED')
        self.assertIn('COMPLETE_DISCOVERY_READ_REQUIRED', plan['blockers'])

    def test_environment_approval_does_not_grant_effects_from_pure_admission(self):
        for environment, expected in [('qa', 'qa'), ('staging', 'production'), ('production', 'production')]:
            model = descriptor(environment)
            raw, extra = managed_observations(model)
            _, plan = self.plan('reset', model, raw, extra)
            with self.subTest(environment=environment):
                self.assertEqual(plan['runtime_environment'], expected)
                self.assertEqual(plan['status'], 'PASS')
                self.assertFalse(plan['runtime_actions_enabled'])
                self.assertFalse(plan['activation_allowed'])
                self.assertFalse(plan['target_operations_performed'])

    def test_policy_expiry_blocks_even_read_only_verification(self):
        model = descriptor()
        raw, extra = observations(model)
        inventory = normalize_inventory(raw, extra, model)
        plan = plan_operation(intent(model, 'verify'), model, inventory, receipt(model), NOW.replace(year=2028))
        self.assertIn('SITE_POLICY_NOT_CURRENT', plan['blockers'])

    def test_preprovisioned_installed_trust_must_match_external_anchor(self):
        model = descriptor()
        raw, extra = observations(model)
        extra['installed_trust'] = {'state': 'present', 'protected': True, 'fingerprint_sha256': 'd' * 64}
        inventory, plan = self.plan('verify', model, raw, extra)
        self.assertEqual(inventory['installed_trust']['fingerprint_sha256'], 'd' * 64)
        self.assertEqual(inventory['classification'], 'EMPTY')
        self.assertEqual(plan['status'], 'PASS')
        extra['installed_trust']['fingerprint_sha256'] = 'e' * 64
        for action in ('verify', 'status', 'fresh'):
            with self.subTest(action=action):
                _, plan = self.plan(action, model, raw, extra)
                self.assertIn('INSTALLED_RELEASE_TRUST_DISAGREES_WITH_EXTERNAL_ANCHOR', plan['blockers'])

    def test_unreadable_or_unprotected_installed_trust_never_looks_absent(self):
        model = descriptor()
        raw, extra = observations(model)
        for observation in [None, {'state': 'unverified'}, {'state': 'present', 'protected': False, 'fingerprint_sha256': 'd' * 64},
                            {'state': 'absent', 'fingerprint_sha256': 'd' * 64}]:
            extra['installed_trust'] = observation
            with self.subTest(observation=observation):
                inventory, plan = self.plan('status', model, raw, extra)
                self.assertEqual(inventory['classification'], 'UNMANAGED_INCONSISTENT')
                self.assertIn('INSTALLED_RELEASE_TRUST_AGREEMENT_NOT_VERIFIED', plan['blockers'])

    def test_receipt_must_carry_independently_verified_release_key_pin(self):
        model = descriptor()
        raw, extra = observations(model)
        inventory = normalize_inventory(raw, extra, model)
        trust = receipt(model)
        del trust['trust_anchor_sha256']
        plan = plan_operation(intent(model, 'verify'), model, inventory, trust, NOW)
        self.assertIn('INDEPENDENT_RELEASE_TRUST_FINGERPRINT_REQUIRED', plan['blockers'])


if __name__ == '__main__':
    unittest.main()

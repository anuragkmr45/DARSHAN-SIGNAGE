"""Pure owned model fixtures; no file/network/runtime actions in admission."""
import copy
import importlib.util
from pathlib import Path
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('replacement', HERE / 'replacement_admission.py')
replacement = importlib.util.module_from_spec(spec)
spec.loader.exec_module(replacement)


def fixtures():
    site, old = 'owned-fixture', '2026-12-02-old'
    volumes = ['owned-pg', 'owned-minio', 'owned-valkey', 'owned-prometheus', 'owned-alertmanager', 'owned-grafana']
    sources = {name: '/owned-volumes/' + name + '/_data' for name in volumes}
    containers = []
    for role, service, volume in [('data', 'postgres', volumes[0]), ('data', 'minio', volumes[1]),
        ('valkey', 'valkey', volumes[2]), ('backend', 'api', None), ('cms', 'cms', None),
        ('media', 'media', None), ('observability', 'prometheus', volumes[3]),
        ('observability', 'alertmanager', volumes[4]), ('observability', 'grafana', volumes[5])]:
        mount = {'Type': 'volume', 'Name': volume, 'Source': sources[volume], 'Destination': '/data', 'RW': True} if volume else {
            'Type': 'bind', 'Source': '/opt/darshan/' + old + '/' + role + '/certs', 'Destination': '/certs', 'RW': False}
        containers.append({'name': f'darshan-{site}-{role}-{service}-1', 'image_id': 'sha256:' + 'c' * 64,
            'status': 'exited' if role == 'media' else 'running', 'exit_code': 137 if role == 'media' else 0,
            'mounts': [mount], 'id': 'f' * 64 if role == 'media' else 'e' * 64})
    ordinary = {'version': 1, 'deployment_id': site, 'generation': '1', 'epoch': 'ordinary-epoch',
                'host_and_retained_record_agree': True, 'witness_sha256': 'a' * 64}
    live = {'epoch_id': 'live-epoch', 'sha256': 'b' * 64}
    ended = {'container_id': 'f' * 64, 'instance_id': 'managed-instance', 'image_id': 'sha256:' + 'c' * 64,
             'release': old, 'status': 'exited', 'exit_code': 137, 'restart_allowed': False}
    proof = {'status': 'PASS', 'managed_instance_id': 'managed-instance', 'node_instance_id': 'node-instance',
             'authority_epoch': 'live-epoch', 'witness_id': 'witness-id', 'proof_body_sha256': 'd' * 64,
             'observed_dead_at': '2026-12-02T00:00:00Z', 'accepting_new_runs': False,
             'pending_runs': 0, 'pending_admissions': 0, 'old_managed_instance_restart_allowed': False}
    checks = [{'path': 'fixture/public-' + str(index) + '.crt', 'target_sha256': 'a' * 64,
               'candidate_sha256': 'a' * 64, 'candidate_exists': True} for index in range(24)]
    pki = {'all_match': True, 'checks': checks}
    candidate = {'site': site, 'from_release': old, 'release': '2026-12-11-new', 'address': '192.0.2.74',
                 'environment': 'staging', 'installation_scope': 'fresh-replacement',
                 'volume_provisioning_mode': 'require-existing', 'volumes': volumes}
    authorization = {'application_database_reinitialization': True, 'application_media_reset': True,
        'dedicated_valkey_application_cache_reset': True, 'delete_volume_objects': False,
        'reset_pki_trust_or_windows_profiles': False, 'production_activation': False, 'rotate_authority': False}
    contract = {'site': site, 'from_release': old, 'address': '192.0.2.74', 'environment': 'staging',
        'candidate_model_sha256': replacement.sha256_model(candidate), 'authorization': authorization,
        'expected_volumes': volumes, 'expected_volume_sources': sources, 'expected_containers': copy.deepcopy(containers),
        'expected_ordinary_authority': ordinary, 'expected_live_authority': live, 'expected_ended_media': ended,
        'expected_media_proof': copy.deepcopy(proof), 'expected_pki_checks': {check['path']: check['target_sha256'] for check in checks},
        'application_database': 'darshan', 'expected_database_owner': 'postgres', 'expected_application_oid': 12345,
        'approved_valkey_db_index': 4}
    inventory = {'installed_model': {'site': site, 'release': old, 'address': '192.0.2.74', 'volumes': volumes},
        'release_record': old, 'containers': copy.deepcopy(containers), 'observed_named_volumes': volumes,
        'ordinary_authority': copy.deepcopy(ordinary), 'live_authority': copy.deepcopy(live),
        'ended_media': copy.deepcopy(ended), 'host_memory_gate': 'FAIL: resources to be increased',
        'postgres': {'application_database': 'darshan', 'owner': 'postgres', 'version': '15.19',
                     'strict_tls_verified': True, 'tls_version': 'TLSv1.3', 'application_oid': 12345},
        'valkey_application_db_index': 4}
    return copy.deepcopy((candidate, contract, inventory, proof, pki))


class Admission(unittest.TestCase):
    def test_pure_plan_scoped_resets_and_preservation_never_activate(self):
        values = fixtures()
        before = copy.deepcopy(values)
        result = replacement.validate_and_plan(*values)
        self.assertEqual(result['status'], 'PASS', result)
        self.assertFalse(result['activation_allowed'])
        self.assertFalse(result['apply_allowed'])
        self.assertEqual(result['reset_plan']['database'], 'logical_db_rename_and_create')
        self.assertEqual(result['reset_plan']['media_objects'], 'RETAIN')
        self.assertEqual(result['reset_plan']['valkey_db_index'], 4)
        self.assertEqual(result['target_resource_qualification'], 'NOT RUN')
        self.assertEqual(values, before)

    def test_dynamic_oid_and_index_bound_at_prepare_do_not_prevent_planning(self):
        c, contract, inventory, proof, pki = fixtures()
        contract.pop('approved_valkey_db_index')
        contract['valkey_index_binding'] = 'actual_protected_url_at_prepare'
        inventory['postgres'].pop('application_oid')
        inventory.pop('valkey_application_db_index')
        result = replacement.validate_and_plan(c, contract, inventory, proof, pki)
        self.assertEqual(result['status'], 'PASS')
        self.assertIn('ACTUAL_APPLICATION_DATABASE_OID_REQUIRED', result['apply_admission_pending'])
        self.assertIn('ACTUAL_PROTECTED_VALKEY_URL_INDEX_REQUIRED', result['apply_admission_pending'])
        self.assertIsNone(result['reset_plan']['valkey_db_index'])

    def test_malformed_inputs_are_blocked(self):
        for position, value in ((0, None), (1, []), (2, 'invalid'), (3, 1), (4, None)):
            values = list(fixtures()); values[position] = value
            self.assertEqual(replacement.validate_and_plan(*values)['status'], 'BLOCKED')
        for field, value in (('containers', [None]), ('installed_model', []), ('observed_named_volumes', [{}])):
            values = list(fixtures()); values[2][field] = value
            self.assertEqual(replacement.validate_and_plan(*values)['status'], 'BLOCKED')

    def test_wrong_mount_and_unknown_project_refused(self):
        for kind in ('mount', 'source', 'project', 'image', 'extra'):
            values = list(fixtures()); container = values[2]['containers'][0]
            if kind == 'mount': container['mounts'][0]['Destination'] = '/other'
            if kind == 'source': container['mounts'][0]['Source'] = '/unrelated/data'
            if kind == 'project': container['name'] = 'darshan-other-data-postgres-1'
            if kind == 'image': container['image_id'] = 'sha256:' + '0' * 64
            if kind == 'extra': values[2]['containers'].append({'name': 'unrelated-service-1'})
            self.assertEqual(replacement.validate_and_plan(*values)['status'], 'BLOCKED', kind)

    def test_volume_site_release_and_approval_changes_refused(self):
        for kind in ('volume', 'site', 'release', 'approval', 'authority_rotation'):
            values = list(fixtures())
            if kind == 'volume': values[0]['volumes'][0] = 'replacement-volume'
            if kind == 'site': values[0]['site'] = 'new-site'
            if kind == 'release': values[2]['release_record'] = 'other'
            if kind == 'approval': values[1]['authorization']['application_database_reinitialization'] = False
            if kind == 'authority_rotation': values[1]['authorization']['rotate_authority'] = True
            self.assertEqual(replacement.validate_and_plan(*values)['status'], 'BLOCKED', kind)

    def test_ended_instance_cannot_restart_and_exact_ack_required(self):
        for field, value in (('proof_body_sha256', '0' * 64), ('pending_runs', 1),
                             ('pending_admissions', 1), ('accepting_new_runs', True),
                             ('authority_epoch', 'other'), ('managed_instance_id', 'other')):
            values = list(fixtures()); values[3][field] = value
            self.assertEqual(replacement.validate_and_plan(*values)['status'], 'BLOCKED', field)
        values = list(fixtures()); values[2]['ended_media']['restart_allowed'] = True
        self.assertEqual(replacement.validate_and_plan(*values)['status'], 'BLOCKED')
        values = list(fixtures()); values[2]['containers'][5]['status'] = 'running'
        self.assertEqual(replacement.validate_and_plan(*values)['status'], 'BLOCKED')

    def test_pki_authority_and_database_identity_preserved(self):
        for kind in ('pki', 'ordinary', 'live', 'database', 'owner'):
            values = list(fixtures())
            if kind == 'pki': values[4]['checks'][0]['candidate_sha256'] = '0' * 64
            if kind == 'ordinary': values[2]['ordinary_authority']['generation'] = '2'
            if kind == 'live': values[2]['live_authority']['sha256'] = '0' * 64
            if kind == 'database': values[2]['postgres']['application_database'] = 'unrelated'
            if kind == 'owner': values[2]['postgres']['owner'] = 'other'
            self.assertEqual(replacement.validate_and_plan(*values)['status'], 'BLOCKED', kind)


if __name__ == '__main__':
    unittest.main()

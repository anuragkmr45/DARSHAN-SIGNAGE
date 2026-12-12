"""Narrow candidate dispatch fixtures; no real target effects or qualification."""
import copy
import unittest
from unittest.mock import patch

from deployment.contract.site import ContractError
from deployment.contract.staging_candidate import SUPERSESSION_KIND, TARGET_REVALIDATION, validate_staging_candidate
from deployment.tests.test_staging_candidate import descriptor
from deployment import staging_candidate as runtime


def inputs():
    d = descriptor()
    d['policy']['allowed_actions'] = ['verify', 'status', 'resume', 'recover']
    d['policy']['authorization_refs'] = {'resume': 'operator-chat-staging-security-reset',
                                        'recover': 'operator-chat-staging-security-reset'}
    binding = {'path': 'site/r2-supersession.json', 'sha256': 'b' * 64}
    c = {'schema_version': 2, 'kind': SUPERSESSION_KIND, 'site': 'pxe-drdo-single',
         'environment': 'staging', 'delivery_release': d['release'], 'source_commit': 'a' * 40,
         'target': {'host': d['hosts'][0]['id'], 'address': '192.168.128.74'},
         'qualification': 'NOT_QUALIFIED', 'runtime_contract': binding,
         'input_bindings': {'r2-supersession': binding}, 'operation_scopes': []}
    for operation in ('resume', 'recover'):
        c['operation_scopes'].append({'id': 'r2-new-' + operation, 'operation': operation,
            'target_release': d['release'], 'from_release': '2026-12-02-3e8604b-single-vm',
            'transaction_id': 'replacement-20261212-new', 'admission_state': TARGET_REVALIDATION,
            'required_inputs': []})
    return d, c


class StagingSupersessionCandidate(unittest.TestCase):
    def test_supported_scope_does_not_claim_target_or_production_qualification(self):
        d, c = inputs()
        self.assertEqual(validate_staging_candidate(c, descriptor=d), c)
        scope = c['operation_scopes'][0]
        result = runtime.assess_operation(c, 'resume', scope_id=scope['id'],
            transaction_id=scope['transaction_id'], from_release=scope['from_release'])
        self.assertEqual(result['status'], 'PASS')
        self.assertEqual(result['scope'], 'SIGNED_R2_SCOPE_ONLY_NOT_TARGET_ADMISSION')
        self.assertFalse(result['runtime_actions_enabled'])
        self.assertFalse(result['target_operations_performed'])
        self.assertEqual(result['qualification'], 'NOT_QUALIFIED')

    def test_generic_ready_reset_production_wrong_source_scope_are_refused(self):
        for change in (lambda c: c.update(environment='production'),
                       lambda c: c['operation_scopes'][0].update(operation='reset'),
                       lambda c: c['operation_scopes'][0].update(admission_state='READY'),
                       lambda c: c['runtime_contract'].update(path='site/execution.json'),
                       lambda c: c['operation_scopes'][0].update(transaction_id='replacement-20261211-f3ceb27-r2'),
                       lambda c: c['operation_scopes'][0].update(from_release='unknown')):
            d, c = inputs(); change(c)
            with self.subTest(candidate=c), self.assertRaises(ContractError):
                validate_staging_candidate(c, descriptor=d)

    def test_mutation_requires_explicit_transaction_origin_and_normal_action_authorization(self):
        d, c = inputs(); scope = c['operation_scopes'][0]
        for options in ({}, {'transaction_id': scope['transaction_id']}, {'from_release': scope['from_release']}):
            with self.subTest(options=options), self.assertRaises(ContractError):
                runtime.assess_operation(c, 'resume', scope_id=scope['id'], **options)
        with patch.object(runtime, 'load_candidate', return_value=(d, c, {'status': 'PASS','manifest_sha256':'a'*64})), \
             patch('deployment.r2_supersession.execute_r2_supersession') as effect, \
             patch.object(runtime, 'collect_inventory', side_effect=AssertionError('not an admission substitute')):
            with self.assertRaisesRegex(ContractError, 'ACTION_AUTHORIZATION'):
                runtime.execute_candidate('/fixture', expected_manifest_sha256='a'*64,
                    trust_anchor_path='/approved-key', trust_anchor_sha256='b'*64, operation='resume',
                    scope_id=scope['id'], transaction_id=scope['transaction_id'], from_release=scope['from_release'],
                    authorization_ref='wrong')
            effect.assert_not_called()
            effect.return_value = {'status': 'BLOCKED', 'reason': 'SIMULATED_ACTUAL_TARGET_DRIFT'}
            result = runtime.execute_candidate('/fixture', expected_manifest_sha256='a'*64,
                trust_anchor_path='/approved-key', trust_anchor_sha256='b'*64, operation='resume',
                scope_id=scope['id'], transaction_id=scope['transaction_id'], from_release=scope['from_release'],
                authorization_ref=d['policy']['authorization_refs']['resume'])
            self.assertEqual(result['reason'], 'SIMULATED_ACTUAL_TARGET_DRIFT')
            self.assertEqual(effect.call_count, 1)


if __name__ == '__main__':
    unittest.main()

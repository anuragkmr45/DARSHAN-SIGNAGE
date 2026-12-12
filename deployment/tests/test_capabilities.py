"""Implementation coverage, not runtime acceptance or adapter fixtures."""
import unittest
from unittest.mock import patch

from deployment.capabilities import (RUNTIME_ADAPTERS, assess_runtime_capabilities,
                                     get_runtime_adapter, assess_complete_lifecycle)
from deployment.contract.site import ACTIONS, ContractError


class Capabilities(unittest.TestCase):
    def test_completed_source_coverage_is_not_a_target_acceptance_receipt(self):
        self.assertEqual(assess_complete_lifecycle(),
                         {'status': 'PASS', 'unsupported_cases': []})
        # A future genuinely incomplete adapter must still fail closed. No
        # site configuration or operator assertion is involved in this decision.
        with patch('deployment.capabilities.INCOMPLETE_LIFECYCLE_CASES', ('missing-adapter',)):
            self.assertEqual(assess_complete_lifecycle(),
                             {'status': 'BLOCKED', 'unsupported_cases': ['missing-adapter']})

    def test_implemented_entrypoints_are_available_without_claiming_target_acceptance(self):
        readonly = assess_runtime_capabilities(['verify', 'status'])
        self.assertEqual(readonly['status'], 'PASS')
        for action in set(ACTIONS) - {'verify', 'status'}:
            result = assess_runtime_capabilities([action])
            self.assertEqual(result['status'], 'PASS')
            self.assertEqual(result['unsupported_operations'], [])
            self.assertTrue(callable(get_runtime_adapter(action)))

    def test_one_coherent_handoff_cannot_claim_missing_operation_coverage(self):
        result = assess_runtime_capabilities(list(ACTIONS))
        self.assertEqual(result['status'], 'PASS')
        self.assertEqual(result['unsupported_operations'], [])
        with self.assertRaises(TypeError):
            RUNTIME_ADAPTERS['fresh'] = lambda **kwargs: None

    def test_missing_unknown_or_untyped_operation_never_implies_fresh(self):
        for operations in ([], [''], ['unknown'], ['fresh', None], 'fresh', None):
            with self.subTest(operations=operations), self.assertRaises(ContractError):
                assess_runtime_capabilities(operations)


if __name__ == '__main__':
    unittest.main()

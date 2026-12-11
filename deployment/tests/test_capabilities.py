"""Implementation coverage, not runtime acceptance or adapter fixtures."""
import unittest

from deployment.capabilities import (RUNTIME_ADAPTERS, assess_runtime_capabilities,
                                     get_runtime_adapter)
from deployment.contract.site import ACTIONS, ContractError


class Capabilities(unittest.TestCase):
    def test_readonly_is_supported_and_all_mutators_are_explicitly_blocked(self):
        readonly = assess_runtime_capabilities(['verify', 'status'])
        self.assertEqual(readonly['status'], 'PASS')
        for action in set(ACTIONS) - {'verify', 'status'}:
            result = assess_runtime_capabilities([action])
            self.assertEqual(result['status'], 'BLOCKED')
            self.assertEqual(result['unsupported_operations'], [action])
            with self.assertRaises(ContractError):
                get_runtime_adapter(action)

    def test_one_coherent_handoff_cannot_claim_missing_operation_coverage(self):
        result = assess_runtime_capabilities(list(ACTIONS))
        self.assertEqual(result['status'], 'BLOCKED')
        self.assertEqual(result['unsupported_operations'],
                         ['fresh', 'legacy-cms', 'recover', 'reset', 'resume', 'update'])
        with self.assertRaises(TypeError):
            RUNTIME_ADAPTERS['fresh'] = lambda **kwargs: None

    def test_missing_unknown_or_untyped_operation_never_implies_fresh(self):
        for operations in ([], [''], ['unknown'], ['fresh', None], 'fresh', None):
            with self.subTest(operations=operations), self.assertRaises(ContractError):
                assess_runtime_capabilities(operations)


if __name__ == '__main__':
    unittest.main()

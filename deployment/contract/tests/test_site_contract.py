import datetime
import json
import unittest

from deployment.contract import (ContractError, load_json, runtime_environment,
                                 validate_operation_intent, validate_site_descriptor)
from deployment.contract.tests.fixtures import descriptor, intent


class SiteContractTests(unittest.TestCase):
    def test_valid_descriptor_is_a_copy_and_runtime_is_environment_specific(self):
        for environment, runtime in [('qa', 'qa'), ('staging', 'production'), ('production', 'production')]:
            model = descriptor(environment)
            self.assertEqual(validate_site_descriptor(model), model)
            self.assertIsNot(validate_site_descriptor(model), model)
            self.assertEqual(runtime_environment(environment), runtime)

    def test_site_cannot_choose_operation_and_unknown_schema_is_refused(self):
        for key, value in [('action', 'reset'), ('installation_scope', 'fresh'), ('schema_version', 2)]:
            model = descriptor()
            model[key] = value
            with self.subTest(key=key), self.assertRaises(ContractError):
                validate_site_descriptor(model)

    def test_endpoint_and_tls_addresses_and_ports_are_bound(self):
        for url in ['http://192.0.2.10:8443', 'https://192.0.2.11:8443', 'https://user:secret@192.0.2.10:8443', 'https://192.0.2.10:443', 'https://192.0.2.10:8443?insecure=true']:
            model = descriptor()
            model['endpoints']['api'] = url
            with self.subTest(url=url), self.assertRaises(ContractError):
                validate_site_descriptor(model)
        model = descriptor()
        model['endpoints']['live'] = 'wss://192.0.2.10:9443/live'
        model['ports']['live'] = 9443
        self.assertEqual(validate_site_descriptor(model), model)

    def test_reset_needs_local_action_confirmation_scope_and_environment_approval(self):
        model = descriptor()
        request = intent(model, 'reset')
        self.assertEqual(validate_operation_intent(request, model), request)
        for field in ['action', 'reset_confirmation', 'reset_scope_sha256', 'authorization_ref']:
            changed = dict(request)
            changed.pop(field)
            with self.subTest(field=field), self.assertRaises(ContractError):
                validate_operation_intent(changed, model)
        request['authorization_ref'] = 'production/reset-approval'
        with self.assertRaisesRegex(ContractError, 'SITE_ENVIRONMENT_ACTION_AUTHORIZATION_REQUIRED'):
            validate_operation_intent(request, model)

    def test_update_and_unknown_actions_never_fall_back_to_reset(self):
        model = descriptor()
        request = intent(model, 'update')
        request['from_release'] = model['release']
        # Same-version is only an intent. Execution still requires an exact
        # verified completed transaction and performs read-only health checks.
        self.assertEqual(validate_operation_intent(request, model),request)
        request['action'] = 'auto'
        with self.assertRaisesRegex(ContractError, 'EXPLICIT_SUPPORTED_ACTION_REQUIRED'):
            validate_operation_intent(request, model)

    def test_malformed_collections_are_refused_without_type_errors(self):
        for values in [[{}] * 6, ['same'] * 6, None]:
            model = descriptor()
            model['volumes'] = values
            with self.subTest(values=values), self.assertRaises(ContractError):
                validate_site_descriptor(model)

    def test_duplicate_json_keys_and_nonfinite_values_are_refused(self):
        for raw in ['{"action":"update","action":"reset"}', '{"schema":NaN}']:
            with self.assertRaises(ContractError):
                load_json(raw)

    def test_resume_recover_bind_explicit_transaction(self):
        model = descriptor()
        for action in ('resume', 'recover'):
            request = intent(model, action)
            request.pop('transaction_id')
            with self.subTest(action=action), self.assertRaisesRegex(ContractError, 'EXPLICIT_TRANSACTION_ID_REQUIRED'):
                validate_operation_intent(request, model)


if __name__ == '__main__':
    unittest.main()

"""Pure explicit-operation planner. A plan never dispatches runtime effects."""
import datetime

from deployment.contract.site import (ContractError, SHA256, canonical_sha256, runtime_environment,
                                      validate_operation_intent, validate_site_descriptor)
from deployment.capabilities import assess_runtime_capabilities


def plan_operation(intent, descriptor, inventory, trust_receipt=None, now=None):
    result = {'schema_version': 1, 'status': 'BLOCKED', 'plan_status': 'BLOCKED',
              'scope': 'PURE_OPERATION_ADMISSION', 'blockers': [],
              'activation_allowed': False, 'runtime_actions_enabled': False,
              'target_operations_performed': False}
    try:
        descriptor = validate_site_descriptor(descriptor)
        intent = validate_operation_intent(intent, descriptor)
    except ContractError as error:
        result['blockers'] = [str(error)]
        return result
    action = intent['action']
    result.update({'action': action, 'site': descriptor['site'], 'environment': descriptor['environment'],
                   'release': descriptor['release'], 'runtime_environment': runtime_environment(descriptor['environment'])})
    blockers = result['blockers']
    now = now or datetime.datetime.now(datetime.timezone.utc)
    try:
        start = datetime.datetime.fromisoformat(descriptor['policy']['valid_from'].replace('Z', '+00:00'))
        end = datetime.datetime.fromisoformat(descriptor['policy']['valid_until'].replace('Z', '+00:00'))
        if now.tzinfo is None or not start <= now <= end:
            blockers.append('SITE_POLICY_NOT_CURRENT')
    except (ValueError, TypeError, AttributeError):
        blockers.append('VALIDATION_CLOCK_REQUIRED')
    if not (isinstance(trust_receipt, dict) and trust_receipt.get('status') == 'PASS' and
            trust_receipt.get('source') == 'INDEPENDENT_PIN_AND_EXTERNAL_TRUST_ANCHOR' and
            trust_receipt.get('descriptor_sha256') == canonical_sha256(descriptor)):
        blockers.append('INDEPENDENT_PACKAGE_AND_DESCRIPTOR_VERIFICATION_REQUIRED')
    if not (isinstance(inventory, dict) and inventory.get('schema_version') == 1 and
            inventory.get('descriptor_sha256') == canonical_sha256(descriptor) and
            inventory.get('site') == descriptor['site'] and inventory.get('environment') == descriptor['environment']):
        blockers.append('SITE_BOUND_DISCOVERY_REQUIRED')
        return result
    result['classification'] = inventory.get('classification')
    result['discovery_blockers'] = list(inventory.get('blockers', []))
    installed_trust = inventory.get('installed_trust')
    external_pin = trust_receipt.get('trust_anchor_sha256') if isinstance(trust_receipt, dict) else None
    if not isinstance(external_pin, str) or not SHA256.fullmatch(external_pin):
        blockers.append('INDEPENDENT_RELEASE_TRUST_FINGERPRINT_REQUIRED')
    if not isinstance(installed_trust, dict) or installed_trust.get('state') not in ('absent', 'present'):
        blockers.append('INSTALLED_RELEASE_TRUST_AGREEMENT_NOT_VERIFIED')
    elif installed_trust['state'] == 'present':
        installed_pin = installed_trust.get('fingerprint_sha256')
        if (installed_trust.get('protected') is not True or not isinstance(installed_pin, str) or
                not SHA256.fullmatch(installed_pin)):
            blockers.append('INSTALLED_RELEASE_TRUST_AGREEMENT_NOT_VERIFIED')
        elif installed_pin != external_pin:
            blockers.append('INSTALLED_RELEASE_TRUST_DISAGREES_WITH_EXTERNAL_ANCHOR')
    elif installed_trust.get('fingerprint_sha256') is not None:
        blockers.append('INSTALLED_RELEASE_TRUST_AGREEMENT_NOT_VERIFIED')
    if inventory.get('coverage_complete') is not True:
        blockers.append('COMPLETE_DISCOVERY_READ_REQUIRED')
    if action != 'status':
        blockers.extend(result['discovery_blockers'])
        if inventory.get('coverage_complete') is not True or inventory.get('host_matches') is not True:
            blockers.append('COMPLETE_LOCAL_HOST_DISCOVERY_REQUIRED')
    candidates=[j for j in inventory.get('journals',[]) if isinstance(j,dict) and j.get('transaction_id')==intent.get('transaction_id')]
    terminal=(len(candidates)==1 and candidates[0].get('phase')=='EXECUTION_COMPLETE' and
              isinstance(candidates[0].get('identity'),dict) and
              (candidates[0].get('operation')==action or
               (action=='resume' and candidates[0].get('operation') in ('fresh','update','reset','legacy-cms'))) and
              candidates[0].get('checksum_verified') is True and
              candidates[0].get('ownership_verified') is True and candidates[0].get('original_package_verified') is True and
              isinstance((trust_receipt or {}).get('manifest_sha256'),str) and
              SHA256.fullmatch(trust_receipt['manifest_sha256']) and
              candidates[0].get('original_manifest_sha256')==(trust_receipt or {}).get('manifest_sha256') and
              candidates[0].get('environment')==descriptor['environment'] and
              candidates[0].get('identity',{}).get('site')==descriptor['site'] and
              candidates[0].get('identity',{}).get('to_release')==descriptor['release'] and
              isinstance(inventory.get('execution_contract_sha256'),str) and SHA256.fullmatch(inventory['execution_contract_sha256']) and
              candidates[0].get('identity',{}).get('contract_sha256')==inventory.get('execution_contract_sha256') and
              inventory.get('installed_release')==descriptor['release'])
    result['read_only_completed_rerun']=terminal
    expected = {'fresh': ('EMPTY',), 'update': ('MANAGED',), 'reset': ('MANAGED',),
                'legacy-cms': ('LEGACY_CMS',), 'resume': ('INTERRUPTED',),
                'recover': ('INTERRUPTED','MANAGED'), 'verify': ('EMPTY', 'MANAGED', 'LEGACY_CMS'),
                'status': ('EMPTY', 'MANAGED', 'LEGACY_CMS', 'INTERRUPTED', 'UNMANAGED_INCONSISTENT')}
    if inventory.get('classification') not in expected[action] and not terminal:
        blockers.append('ACTION_DOES_NOT_MATCH_DISCOVERED_STATE')
    if action in ('update', 'reset') and not terminal and inventory.get('installed_release') != intent.get('from_release'):
        blockers.append('ORIGINAL_RELEASE_BINDING_MISMATCH')
    if action in ('update', 'reset') and not terminal:
        installed = inventory.get('installed_model')
        if not isinstance(installed, dict) or installed.get('environment') != descriptor['environment']:
            blockers.append('INSTALLED_ENVIRONMENT_NOT_VERIFIED')
        database = inventory.get('database')
        if not isinstance(database, dict) or database.get('ownership_verified') is not True:
            blockers.append('INSTALLED_DATABASE_IDENTITY_OWNERSHIP_NOT_VERIFIED')
    if action == 'update' and not terminal:
        database = inventory.get('database', {})
        schema = database.get('schema_version') if isinstance(database, dict) else None
        allowed = descriptor['compatibility']['database_schema']
        if type(schema) is not int or not allowed['minimum'] <= schema <= allowed['maximum']:
            blockers.append('INSTALLED_DATABASE_SCHEMA_NOT_COMPATIBLE')
        if not isinstance(database, dict) or database.get('migration_ledger_verified') is not True:
            blockers.append('INSTALLED_MIGRATION_LEDGER_NOT_VERIFIED')
    if action in ('resume', 'recover'):
        matching = [j for j in inventory.get('journals', []) if isinstance(j, dict) and j.get('transaction_id') == intent['transaction_id']]
        if len(matching) != 1 or matching[0].get('checksum_verified') is not True or matching[0].get('ownership_verified') is not True:
            blockers.append('EXACT_VERIFIED_ORIGINAL_TRANSACTION_REQUIRED')
        else:
            identity = matching[0].get('identity', {})
            if not isinstance(identity, dict) or identity.get('site') != descriptor['site'] or identity.get('to_release') != descriptor['release']:
                blockers.append('ORIGINAL_TRANSACTION_SITE_OR_RELEASE_MISMATCH')
            if matching[0].get('environment') != descriptor['environment']:
                blockers.append('ORIGINAL_TRANSACTION_ENVIRONMENT_NOT_VERIFIED')
            original_manifest = matching[0].get('original_manifest_sha256')
            if (matching[0].get('original_package_verified') is not True or
                    not isinstance(original_manifest, str) or not SHA256.fullmatch(original_manifest)):
                blockers.append('ORIGINAL_SIGNED_TRANSACTION_PACKAGE_NOT_VERIFIED')
    if action not in ('verify', 'status'):
        try:
            observed = datetime.datetime.fromisoformat(inventory['observed_utc'].replace('Z', '+00:00'))
            if observed.tzinfo is None or not 0 <= (now - observed).total_seconds() <= 300:
                blockers.append('FRESH_LIVE_DISCOVERY_REQUIRED')
        except (ValueError, TypeError, KeyError, AttributeError):
            blockers.append('FRESH_LIVE_DISCOVERY_REQUIRED')
    result['plan_status'] = 'BLOCKED' if blockers else 'READY'
    if action not in ('verify', 'status'):
        coverage = assess_runtime_capabilities([action])
        result['implementation_capability'] = coverage
        if coverage['status'] != 'PASS':
            blockers.append('QUALIFIED_' + action.upper().replace('-', '_') + '_RUNTIME_ADAPTER_NOT_IMPLEMENTED')
        result['required_gates'] = ['preservation-v1', 'transaction-crash-v1', 'recovery-modes-v1', 'lifecycle-final-commands-v1']
    result['blockers'] = list(dict.fromkeys(blockers))
    result['status'] = 'BLOCKED' if result['blockers'] else 'PASS'
    return result

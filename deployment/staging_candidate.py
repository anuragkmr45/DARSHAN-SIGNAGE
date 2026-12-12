"""Signed staging candidate routing, separate from production qualification.

V1 remains collection-only. V2 admits only the explicitly signed R2 successor
scope through the existing locked lifecycle; current target facts are checked
there before effects. Neither successful collection nor a candidate signature
substitutes for operation authority or runtime admission.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from deployment.contract.site import (ACTIONS, ContractError, load_json, require,
                                      validate_operation_intent)
from deployment.contract.staging_candidate import (CONTRACT_PATH, KIND,
                                                   SUPERSESSION_KIND,
                                                   validate_staging_candidate)
from deployment.contract.trust import _regular_bytes, verify_inputs
from deployment.discovery.inventory import collect_inventory


def load_candidate(package_path, *, expected_manifest_sha256, trust_anchor_path,
                   trust_anchor_sha256):
    """Verify normal descriptor and complete outer closure before contract use."""
    descriptor, trust = verify_inputs(package_path, 'site/descriptor.json',
        expected_manifest_sha256, trust_anchor_path, trust_anchor_sha256)
    root = Path(package_path).absolute()
    manifest = _regular_bytes(root / 'checksums/PACKAGE_SHA256SUMS.txt',
                              maximum=4 * 1024 * 1024)
    require(hashlib.sha256(manifest).hexdigest() == trust['manifest_sha256'],
            'STAGING_CANDIDATE_MANIFEST_CHANGED')
    entries = {}
    for line in manifest.decode('utf-8').splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})  (.+)', line)
        require(match is not None and match[2] not in entries,
                'STAGING_CANDIDATE_MANIFEST_INVALID')
        entries[match[2]] = match[1]
    raw = _regular_bytes(root / CONTRACT_PATH, maximum=1024 * 1024)
    require(entries.get(CONTRACT_PATH) == hashlib.sha256(raw).hexdigest(),
            'SIGNED_STAGING_CANDIDATE_CONTRACT_REQUIRED')
    candidate = validate_staging_candidate(load_json(raw), descriptor=descriptor)
    for binding in candidate.get('input_bindings', {}).values():
        require(entries.get(binding['path']) == binding['sha256'],
                'STAGING_CANDIDATE_INPUT_NOT_MANIFESTED')
    for scope in candidate['operation_scopes']:
        for item in scope['required_inputs']:
            require(item['collection_command'][0] in entries,
                    'STAGING_CANDIDATE_COLLECTION_TOOL_NOT_MANIFESTED')
    return descriptor, candidate, trust


def assess_operation(candidate, operation, *, scope_id=None,
                     transaction_id=None, from_release=None):
    """Pure scope selection. Never infer reset, a release, or runtime authority."""
    candidate = validate_staging_candidate(candidate)
    require(operation in ACTIONS, 'STAGING_EXPLICIT_OPERATION_REQUIRED')
    scope = None
    if scope_id is not None:
        matches = [s for s in candidate['operation_scopes'] if s['id'] == scope_id]
        require(len(matches) == 1, 'STAGING_EXACT_OPERATION_SCOPE_REQUIRED')
        scope = matches[0]
    if operation not in ('status', 'verify'):
        require(scope is not None and scope['operation'] == operation,
                'STAGING_EXACT_OPERATION_SCOPE_REQUIRED')
    require(transaction_id is None or scope is not None and
            transaction_id == scope['transaction_id'], 'STAGING_TRANSACTION_SCOPE_MISMATCH')
    require(from_release is None or scope is not None and
            from_release == scope['from_release'], 'STAGING_FROM_RELEASE_SCOPE_MISMATCH')
    scopes = [scope] if scope is not None else candidate['operation_scopes']
    if candidate['kind'] == SUPERSESSION_KIND and operation not in ('status', 'verify'):
        require(transaction_id == scope['transaction_id'] and from_release == scope['from_release'],
                'STAGING_SUPERSESSION_EXPLICIT_ORIGIN_REQUIRED')
        return {'schema_version': 2, 'kind': SUPERSESSION_KIND, 'status': 'PASS',
                'scope': 'SIGNED_R2_SCOPE_ONLY_NOT_TARGET_ADMISSION', 'operation_scopes': scopes,
                'qualification': 'NOT_QUALIFIED', 'runtime_actions_enabled': False,
                'target_operations_performed': False, 'production_activation': False}
    return {'schema_version': 1, 'kind': KIND, 'status': 'BLOCKED',
            'scope': 'SIGNED_STAGING_CANDIDATE_COLLECTION_ONLY',
            'reason': 'STAGING_OPERATION_ADMISSION_RECORDS_REQUIRED',
            'site': candidate['site'], 'environment': 'staging',
            'delivery_release': candidate['delivery_release'],
            'target': candidate['target'], 'requested_operation': operation,
            'operation_scopes': scopes,
            'runtime_actions_enabled': False, 'target_operations_performed': False,
            'qualification': 'NOT_QUALIFIED', 'production_activation': False,
            'requires_new_immutable_candidate': True,
            'next_step': 'Collect the declared target records, obtain normal signed '
                         'operation admission, and issue a new immutable candidate. '
                         'Do not edit this signed package or supply unsigned overrides.'}


def execute_candidate(package_path, *, expected_manifest_sha256, trust_anchor_path,
                      trust_anchor_sha256, operation, scope_id=None,
                      transaction_id=None, from_release=None,
                      authorization_ref=None):
    descriptor, candidate, trust = load_candidate(package_path,
        expected_manifest_sha256=expected_manifest_sha256,
        trust_anchor_path=trust_anchor_path, trust_anchor_sha256=trust_anchor_sha256)
    result = assess_operation(candidate, operation, scope_id=scope_id,
                              transaction_id=transaction_id, from_release=from_release)
    result['manifest_sha256'] = trust['manifest_sha256']
    if operation not in ('status', 'verify'):
        if candidate['kind'] == SUPERSESSION_KIND:
            intent = {'schema_version': 1, 'action': operation,
                **{k: descriptor[k] for k in ('site', 'environment', 'release')},
                'transaction_id': transaction_id, 'from_release': from_release,
                'authorization_ref': authorization_ref}
            validate_operation_intent(intent, descriptor)
            from deployment.r2_supersession import execute_r2_supersession
            # This is not collection-success -> activation. The bridge performs
            # the full protected historical readmission, ownership/preservation,
            # resource/compatibility and existing engine effect guards itself.
            return execute_r2_supersession(package_path=package_path, intent=intent,
                descriptor=descriptor, inventory={}, trust_receipt=trust)
        # No collector, journal, installer, lifecycle or mutation adapter is
        # reached by collection-required scopes, even with an authorization ref.
        return result
    require(authorization_ref is None, 'STAGING_READONLY_AUTHORIZATION_UNEXPECTED')
    validate_operation_intent({'schema_version': 1, 'action': operation,
        **{k: descriptor[k] for k in ('site', 'environment', 'release')}}, descriptor)
    observed = collect_inventory(descriptor, trust_anchor_path=trust_anchor_path,
                                 trust_anchor_sha256=trust_anchor_sha256)
    result['inventory'] = observed
    result['collection_performed'] = True
    if observed.get('host_matches') is not True:
        result['reason'] = 'STAGING_TARGET_IDENTITY_NOT_VERIFIED'
    elif observed.get('coverage_complete') is not True:
        result['reason'] = 'STAGING_TARGET_COLLECTION_INCOMPLETE'
    else:
        result['status'] = 'PASS'
        result['reason'] = 'READ_ONLY_TARGET_COLLECTION_COMPLETED_NOT_OPERATION_ADMISSION'
    return result


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ContractError('STAGING_CANDIDATE_ARGUMENTS_INVALID')


def main(argv=None):
    try:
        parser = _Parser(description=__doc__, allow_abbrev=False)
        for name in ('package', 'expected-manifest-sha256', 'trust-anchor',
                     'trust-anchor-sha256', 'operation'):
            parser.add_argument('--' + name, required=True)
        for name in ('scope-id', 'transaction-id', 'from-release', 'authorization-ref'):
            parser.add_argument('--' + name)
        args = parser.parse_args(argv)
        result = execute_candidate(args.package,
            expected_manifest_sha256=args.expected_manifest_sha256,
            trust_anchor_path=args.trust_anchor,
            trust_anchor_sha256=args.trust_anchor_sha256, operation=args.operation,
            scope_id=args.scope_id, transaction_id=args.transaction_id,
            from_release=args.from_release, authorization_ref=args.authorization_ref)
        print(json.dumps(result, indent=2))
        return 0 if result['status'] == 'PASS' else 2
    except (ContractError, OSError, ValueError, KeyError, TypeError) as error:
        reason = str(error) if isinstance(error, ContractError) else type(error).__name__
        print(json.dumps({'status': 'BLOCKED', 'kind': KIND, 'reason': reason,
                          'runtime_actions_enabled': False,
                          'qualification': 'NOT_QUALIFIED'}))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())

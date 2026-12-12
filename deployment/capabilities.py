"""Runtime operation coverage shared by the public controller and handoff gates.

Only implemented adapters around the existing lifecycle may be registered here.
A site policy, signed test claim or command-line flag cannot register an adapter.
Registration is source availability, not target/production qualification. Actual
source-bound lifecycle/desktop acceptance remains a separate handoff requirement.
"""
from types import MappingProxyType

from deployment.contract.site import ACTIONS, ContractError

READ_ONLY_OPERATIONS = frozenset(('verify', 'status'))
def _linux(**context):
    # Lazy imports keep read-only bootstrap free of unneeded mutation modules.
    # The full mutation closure is nevertheless mandatory in a handoff manifest.
    from deployment.linux import execute_linux
    return execute_linux(**context)


def _continue(**context):
    from pathlib import Path
    if (Path(context['package_path'])/'site/continuation.json').is_file():
        from deployment.continuation import execute_r2_continuation
        return execute_r2_continuation(**context)
    return _linux(**context)


RUNTIME_ADAPTERS = MappingProxyType({'fresh':_linux,'update':_linux,'reset':_linux,
                                   'legacy-cms':_linux,'resume':_continue,'recover':_continue})

# Callable existence cannot qualify a deliberately incomplete recovery branch.
# This is source-owned coverage, never an operator-supplied release flag.
# Update recovery has an implemented, narrowly signed new-release forward path.
# Partial/unknown SQL and after-use incompatible profile state still refuse
# effects; neither source availability nor this list grants target acceptance.
# The paired transport adapter is implemented by NativeDoctorAcceptance and the
# public NativeActions Doctor path. It requires a fresh signed HELLO/PONG bound
# to the admitted device, certificate, endpoint, release and child receipt.
# Its actual paired-update path has been exercised; desktop/autostart and target
# qualification are separate mandatory package gates, not missing source cases.
# Keep this list for genuinely unimplemented cases: signed claims cannot clear it.
INCOMPLETE_LIFECYCLE_CASES = ()


def assess_complete_lifecycle():
    return {'status':'BLOCKED' if INCOMPLETE_LIFECYCLE_CASES else 'PASS',
            'unsupported_cases':list(INCOMPLETE_LIFECYCLE_CASES)}


def assess_runtime_capabilities(operations):
    if not isinstance(operations, (list, tuple, set, frozenset)) or not operations or any(
            not isinstance(action, str) or action not in ACTIONS for action in operations):
        raise ContractError('EXPLICIT_CAPABILITY_OPERATIONS_REQUIRED')
    if (set(RUNTIME_ADAPTERS) - (set(ACTIONS) - READ_ONLY_OPERATIONS) or
            any(not callable(adapter) for adapter in RUNTIME_ADAPTERS.values())):
        raise ContractError('INVALID_RUNTIME_ADAPTER_REGISTRY')
    supported = READ_ONLY_OPERATIONS | set(RUNTIME_ADAPTERS)
    missing = set(operations) - supported
    return {'schema_version': 1, 'status': 'BLOCKED' if missing else 'PASS',
            'supported_operations': sorted(supported),
            'unsupported_operations': sorted(missing)}


def get_runtime_adapter(action):
    assessment = assess_runtime_capabilities([action])
    if assessment['status'] != 'PASS' or action in READ_ONLY_OPERATIONS:
        raise ContractError('QUALIFIED_RUNTIME_ADAPTER_NOT_IMPLEMENTED:' + str(action))
    return RUNTIME_ADAPTERS[action]

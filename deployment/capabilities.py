"""Runtime operation coverage shared by the public controller and handoff gates.

Only qualified adapters around the existing lifecycle may be registered here.
A site policy, signed test claim or command-line flag cannot register an adapter.
The empty registry is deliberate: the generic mutating adapters are not built or
qualified yet. Read-only discovery/admission is implemented by the controller.
"""
from types import MappingProxyType

from deployment.contract.site import ACTIONS, ContractError

READ_ONLY_OPERATIONS = frozenset(('verify', 'status'))
RUNTIME_ADAPTERS = MappingProxyType({})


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

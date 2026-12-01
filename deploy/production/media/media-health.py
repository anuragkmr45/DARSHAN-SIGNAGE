#!/usr/bin/env python3
"""Strict current-instance readiness; only authenticated pinned startup is retryable."""
import argparse
import importlib.util
import json
import math
from pathlib import Path
import re
import time
import uuid

spec = importlib.util.spec_from_file_location('host_witness', Path(__file__).with_name('host-witness.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
STARTING = 75


def canonical_uuid(value):
    return isinstance(value, str) and str(uuid.UUID(value)) == value


def readiness(http_status, health, authority, pin, managed):
    if (not canonical_uuid(managed) or type(pin.get('version')) is not int or pin['version'] != 1
            or pin.get('managed_instance_id') != managed
            or not canonical_uuid(pin.get('node_instance_id')) or pin['node_instance_id'] == managed
            or type(authority.get('version')) is not int or authority['version'] != 1
            or not canonical_uuid(authority.get('epoch_id')) or pin.get('authority_epoch') != authority['epoch_id']):
        raise ValueError('MEDIA_PIN_AUTHORITY_REJECTED')
    if (not isinstance(health, dict) or health.get('authority_mode') != 'backend'
            or type(health.get('protocol_version')) is not int or health['protocol_version'] != 1
            or health.get('authority_epoch') != authority['epoch_id']
            or health.get('managed_instance_id') != managed or health.get('node_instance_id') != pin['node_instance_id']
            or health.get('isolation_complete') is not False):
        raise ValueError('MEDIA_HEALTH_IDENTITY_OR_ISOLATION_REJECTED')
    if http_status == 503 and health.get('status') == 'starting' and health.get('accepting_new_runs') is False:
        return STARTING
    if http_status == 200 and health.get('status') == 'ready' and health.get('accepting_new_runs') is True:
        return 0
    raise ValueError('MEDIA_NOT_READY')


def check(metadata, managed, deadline):
    if not canonical_uuid(managed) or not math.isfinite(deadline) or time.monotonic() >= deadline:
        raise ValueError('MEDIA_STARTUP_DEADLINE_OR_IDENTITY_REJECTED')
    root = Path(metadata['private_root'])
    secret = module.private_bytes(root / 'media' / 'control-secret', 1000).decode().strip()
    authority = json.loads(module.private_bytes(root / 'media' / 'authority.json', 1000))
    pin = json.loads(module.private_bytes(root / 'host' / (managed + '.pin')))
    ca = root / 'host' / 'site-ca.crt'
    module.private_bytes(ca)
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError('MEDIA_STARTUP_DEADLINE_EXPIRED')
    status, health = module.https_json(metadata['control_url'] + '/internal/health', secret, ca,
        allow_starting_health=True, return_status=True, total_timeout=min(1.5, remaining))
    result = readiness(status, health, authority, pin, managed)
    if time.monotonic() >= deadline:
        raise ValueError('MEDIA_STARTUP_DEADLINE_EXPIRED')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--managed-instance', required=True)
    parser.add_argument('--deadline', type=float, required=True)
    args = parser.parse_args()
    try:
        result = check(json.loads(Path('role.json').read_text()), args.managed_instance, args.deadline)
        if result == STARTING:
            print('Pinned authenticated Media startup is pending; strict readiness is not granted.')
        else:
            print('Verified HTTPS media health, pinned node/managed identity, backend authority epoch and admission headroom. This is not frame/audio/load acceptance.')
        return result
    except Exception as error:
        reason = str(error) if isinstance(error, (ValueError, module.WitnessError)) and re.fullmatch(
            r'(?:MEDIA|HTTPS|PRIVATE)_[A-Z0-9_]{1,100}', str(error)) else type(error).__name__
        print('Media health rejected: ' + reason)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())

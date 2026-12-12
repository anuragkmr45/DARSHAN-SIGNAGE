#!/usr/bin/env python3
"""Render a signed-role requirement, never a restoration or activation receipt."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import re


def render(raw, *, site, release):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('DUPLICATE_SECURITY_CONTRACT_FIELD')
            result[key] = value
        return result
    if len(raw) > 1024 * 1024:
        raise ValueError('SECURITY_CONTRACT_TOO_LARGE')
    value = json.loads(raw, object_pairs_hook=pairs)
    authorization = value.get('authorization', {})
    if not (site == value.get('site') == 'pxe-drdo-single' and
            value.get('address') == '192.168.128.74' and value.get('environment') == 'staging' and
            value.get('from_release') == '2026-12-02-3e8604b-single-vm' and
            value.get('supersedes_transaction_id') == 'replacement-20261211-f3ceb27-r2' and
            value.get('security_preservation') == 'retain-existing-security-v1' and
            authorization.get('preserve_pairing_security_records') is True and
            authorization.get('application_database_reinitialization') is True and
            authorization.get('dedicated_valkey_application_cache_reset') is True and
            all(authorization.get(k) is False for k in ('delete_volume_objects',
                'reset_pki_trust_or_windows_profiles', 'production_activation', 'rotate_authority')) and
            isinstance(release, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', release) and
            release not in ('2026-12-02-3e8604b-single-vm', '2026-12-11-f3ceb27-single-vm-replacement') and
            isinstance(value.get('transaction_id'), str) and
            re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}', value['transaction_id']) and
            value['transaction_id'] != value['supersedes_transaction_id']):
        raise ValueError('EXACT_APPROVED_SECURITY_PRESERVING_R2_CONTRACT_REQUIRED')
    end = datetime.datetime.fromisoformat(value['staging_approval_valid_through'])
    maximum = datetime.datetime.fromisoformat('2026-12-18T23:59:59+05:30')
    if end.tzinfo is None or not datetime.datetime.now(datetime.timezone.utc) <= end <= maximum:
        raise ValueError('SECURITY_STAGING_APPROVAL_EXPIRED_OR_EXCEEDED')
    return {'schema_version': 1, 'kind': 'DARSHAN_SECURITY_PRESERVATION_REQUIRED',
            'site': site, 'environment': 'staging', 'release': release,
            'from_release': value['from_release'], 'transaction_id': value['transaction_id'],
            'parent_transaction_id': value['supersedes_transaction_id'],
            'contract_sha256': hashlib.sha256(raw).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--contract', required=True)
    parser.add_argument('--role', required=True)
    parser.add_argument('--site', required=True)
    parser.add_argument('--release', required=True)
    args = parser.parse_args()
    source, role = Path(args.contract).absolute(), Path(args.role).absolute()
    if any(p.is_symlink() for p in (source, *source.parents, role, *role.parents)):
        raise ValueError('LINKED_SECURITY_RENDER_INPUT')
    value = render(source.read_bytes(), site=args.site, release=args.release)
    path = role / 'SECURITY_IDENTITY_REQUIRED.json'
    with path.open('x') as stream:
        stream.write(json.dumps(value, sort_keys=True, indent=2) + '\n')
    path.chmod(0o644)


if __name__ == '__main__':
    main()

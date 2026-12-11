#!/usr/bin/env python3
"""Offline update admission and durable transaction journal. Never activates roles.

Inventory is an observation, not authority. A successful offline plan does not
permit activation; live checks, recovery admission and actuator qualification
remain mandatory. There is deliberately no apply or rollback command.
"""
import argparse
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

PIN = '7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c'
ROLES = ('data', 'valkey', 'backend', 'cms', 'media', 'observability')
PHASES = ('PLANNED', 'STAGED', 'ADMITTED', 'QUIESCING', 'QUIESCED',
          'MIGRATION_STARTED', 'MIGRATED', 'ACTIVATING', 'HEALTHY', 'COMMITTED')
TERMINAL = ('COMMITTED', 'FAILED_PRE_MIGRATION', 'RECOVERY_REQUIRED')

class Refused(Exception):
    pass

def require(condition, reason):
    if not condition:
        raise Refused(reason)

def utc():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()

def sha_file(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            h.update(b)
    return h.hexdigest()

def regular(path):
    p = Path(path).absolute()
    for ancestor in (p, *p.parents):
        require(not ancestor.is_symlink(), 'LINKED_PATH_REFUSED')
    require(p.is_file(), 'REGULAR_FILE_REQUIRED')
    return p

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()

def verify_package(root, manifest_hash, fingerprint=PIN):
    """Verify bytes directly; never execute an untrusted package verifier."""
    root = Path(root).absolute()
    manifest = regular(root / 'checksums/PACKAGE_SHA256SUMS.txt')
    require(re.fullmatch(r'[0-9a-f]{64}', manifest_hash) is not None, 'MANIFEST_HASH_REQUIRED')
    require(sha_file(manifest) == manifest_hash, 'MANIFEST_HASH_MISMATCH')
    public = regular(root / 'trust/release-signing.pem')
    der = subprocess.run(['openssl', 'pkey', '-pubin', '-in', str(public), '-outform', 'DER'],
                         capture_output=True, check=True).stdout
    require(hashlib.sha256(der).hexdigest() == fingerprint, 'SIGNING_KEY_MISMATCH')
    signature = regular(root / 'checksums/PACKAGE_SHA256SUMS.sig')
    verified = subprocess.run(['openssl', 'dgst', '-sha256', '-verify', str(public),
                              '-signature', str(signature), str(manifest)], capture_output=True)
    require(verified.returncode == 0, 'SIGNATURE_INVALID')
    seen = set()
    for line in manifest.read_text().splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})  (.+)', line)
        require(match is not None, 'MALFORMED_MANIFEST')
        digest, name = match.groups()
        relative = Path(name)
        require(not relative.is_absolute() and '..' not in relative.parts and name not in seen,
                'UNSAFE_OR_DUPLICATE_MANIFEST_PATH')
        seen.add(name)
        require(sha_file(regular(root / relative)) == digest, 'PACKAGE_FILE_MISMATCH')
    require('SINGLE_VM.json' in seen, 'UNSIGNED_SITE_MODEL')
    return {'status': 'PASS', 'manifest_sha256': manifest_hash, 'files': len(seen)}

def analyze(candidate, inventory):
    """A bounded offline assessment; it cannot authorize runtime operations."""
    require(isinstance(candidate, dict) and isinstance(inventory, dict), 'OBJECT_MODELS_REQUIRED')
    require(isinstance(inventory.get('installed_sites', []), list) and isinstance(inventory.get('containers', []), list), 'INVALID_INVENTORY_COLLECTIONS')
    require(all(isinstance(x, dict) and isinstance(x.get('files', []), list) and all(isinstance(f, dict) for f in x.get('files', [])) for x in inventory.get('installed_sites', [])), 'INVALID_INVENTORY_SITE_RECORDS')
    require(all(isinstance(c, dict) and isinstance(c.get('mounts', []), list) and all(isinstance(m, dict) for m in c.get('mounts', [])) for c in inventory.get('containers', [])), 'INVALID_CONTAINER_INVENTORY')
    require(all((f.get('model') is None or isinstance(f['model'], dict)) and (f.get('release') is None or isinstance(f['release'], str)) for e in inventory.get('installed_sites', []) for f in e.get('files', [])), 'INVALID_INSTALLED_MODEL_OR_MARKER')
    blockers = []
    def check(condition, reason):
        if not condition:
            blockers.append(reason)
    check(candidate.get('installation_scope') == 'update', 'UPDATE_SCOPED_PACKAGE_REQUIRED')
    site, release = candidate.get('site'), candidate.get('release')
    check(isinstance(site, str) and re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', site) is not None,
          'INVALID_SITE')
    check(isinstance(release, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', release) is not None,
          'INVALID_RELEASE')
    check(candidate.get('volume_provisioning_mode') == 'require-existing', 'REQUIRE_EXISTING_VOLUMES_REQUIRED')
    markers, models = [], []
    for entry in inventory.get('installed_sites', []):
        for f in entry.get('files', []):
            if f.get('path') == f'/var/lib/darshan/single-vm/{site}/release' and f.get('release'):
                markers.append(f['release'])
            if f.get('path') == f'/opt/darshan/single-vm/{site}/SINGLE_VM.json' and f.get('model'):
                models.append(f['model'])
    check(len(markers) == 1, 'EXACT_INSTALLED_RELEASE_MARKER_REQUIRED')
    check(len(models) == 1, 'EXACT_INSTALLED_SITE_MODEL_REQUIRED')
    old = models[0] if len(models) == 1 else {}
    old_release = markers[0] if len(markers) == 1 else None
    check(bool(old_release) and old.get('release') == old_release, 'INSTALLED_RECORDS_DISAGREE')
    check(old_release != release, 'SAME_RELEASE_IS_NOT_AN_UPDATE')
    check(old.get('site') == site and old.get('address') == candidate.get('address'), 'SITE_OR_ADDRESS_CHANGED')
    old_volumes, new_volumes = old.get('volumes'), candidate.get('volumes')
    check(isinstance(old_volumes, list) and all(isinstance(v, str) for v in old_volumes) and len(old_volumes) == 6 and len(set(old_volumes)) == 6,
          'SIX_DISTINCT_INSTALLED_VOLUMES_REQUIRED')
    check(isinstance(new_volumes, list) and old_volumes == new_volumes, 'PERSISTENT_VOLUMES_CHANGED')
    containers = inventory.get('containers', [])
    mounted = {m.get('Name') for c in containers for m in c.get('mounts', []) if m.get('Type') == 'volume' and isinstance(m.get('Name'), str)}
    check(isinstance(old_volumes, list) and all(isinstance(v, str) for v in old_volumes) and bool(old_volumes) and set(old_volumes).issubset(mounted), 'INSTALLED_VOLUMES_NOT_OBSERVED_IN_MOUNTS')
    for role in ROLES:
        expected = f'/opt/darshan/{old_release}/{role}'
        matching = [c for c in containers if c.get('project') == f'darshan-{site}-{role}']
        check(bool(matching), 'ROLE_NOT_OBSERVED_' + role.upper())
        check(all(c.get('working_dir') == expected for c in matching), 'ROLE_DIRECTORY_DISAGREES_' + role.upper())
    # Even a complete inventory cannot prove this list. No empty-policy loophole
    # or synthetic evidence can turn an offline observation into activation.
    pending = ['LIVE_TARGET_REINSPECTION', 'CURRENT_RESOURCE_CAPACITY_APPROVAL', 'EXACT_ROLE_ACTIVE_MARKERS', 'CREDENTIAL_PKI_AUTHORITY_COMPATIBILITY',
               'SIGNED_RESTORE_EVIDENCE_AND_RECOVERY_POLICY', 'DATABASE_MIGRATION_PLAN_AND_LEDGER',
               'GLOBAL_MAINTENANCE_FENCE_AND_SYSTEMD_COORDINATION', 'OLD_MEDIA_ACKNOWLEDGED_TEARDOWN',
               'QUALIFIED_RELEASE_SWITCH_AND_FAILURE_RECOVERY', 'ACTUAL_WINDOWS_ACCEPTANCE']
    return {'schema_version': 1, 'utc': utc(), 'scope': 'OFFLINE_ADMISSION_ONLY',
            'status': 'BLOCKED' if blockers else 'PASS', 'activation_allowed': False,
            'site': site, 'from_release': old_release, 'to_release': release,
            'blockers': list(dict.fromkeys(blockers)), 'pending_activation_gates': pending,
            'copied_release_directories_are_installation_proof': False,
            'target_tests': 'NOT RUN'}

class Journal:
    """Append-only, locked, hash-chained local orchestration support.

    It records uncertainty BEFORE side effects. A crash/torn write fails closed.
    Hash chains detect corruption; file ownership/mode is the authority boundary.
    No journal state invokes or grants permission for runtime operations.
    """
    def __init__(self, path):
        self.path = Path(path)

    def _open(self, create=False):
        parent = self.path.absolute().parent
        for p in (parent, *parent.parents):
            require(not p.is_symlink(), 'LINKED_JOURNAL_PARENT')
        info = parent.stat()
        require(info.st_uid == os.geteuid() and not info.st_mode & 0o077, 'UNPROTECTED_JOURNAL_DIRECTORY')
        flags = os.O_RDWR | os.O_NOFOLLOW | (os.O_CREAT | os.O_EXCL if create else 0)
        fd = os.open(self.path, flags, 0o600)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and
                    info.st_nlink == 1 and not info.st_mode & 0o077, 'UNPROTECTED_JOURNAL_FILE')
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BaseException:
            os.close(fd)
            raise

    def _read(self, fd):
        os.lseek(fd, 0, os.SEEK_SET)
        with os.fdopen(os.dup(fd), 'rb') as f:
            data = f.read(4 * 1024 * 1024 + 1)
        require(len(data) <= 4 * 1024 * 1024, 'JOURNAL_TOO_LARGE')
        require(not data or data.endswith(b'\n'), 'TORN_JOURNAL_WRITE')
        events, previous = [], '0' * 64
        for line in data.splitlines():
            try:
                e = json.loads(line)
                require(isinstance(e, dict), 'CORRUPT_JOURNAL')
                checksum = e.pop('sha256')
            except (ValueError, KeyError, TypeError):
                raise Refused('CORRUPT_JOURNAL')
            require(e.get('previous') == previous and e.get('sequence') == len(events) and
                    hashlib.sha256(canonical(e)).hexdigest() == checksum, 'CORRUPT_JOURNAL_CHAIN')
            e['sha256'] = checksum
            events.append(e)
            previous = checksum
        return events

    def _append(self, fd, events, phase, identity):
        e = {'sequence': len(events), 'previous': events[-1]['sha256'] if events else '0' * 64,
             'phase': phase, 'utc': utc(), 'identity': identity}
        e['sha256'] = hashlib.sha256(canonical(e)).hexdigest()
        data = canonical(e) + b'\n'
        os.lseek(fd, 0, os.SEEK_END)
        while data:
            count = os.write(fd, data)
            require(count > 0, 'JOURNAL_WRITE_FAILED')
            data = data[count:]
        os.fsync(fd)
        return e

    def create(self, identity):
        require(set(identity) == {'site', 'from_release', 'to_release', 'manifest_sha256'}, 'JOURNAL_IDENTITY_REQUIRED')
        require(all(isinstance(v, str) and v for v in identity.values()), 'INVALID_JOURNAL_IDENTITY')
        require(re.fullmatch(r'[a-f0-9]{64}', identity['manifest_sha256']) is not None and identity['from_release'] != identity['to_release'], 'INVALID_JOURNAL_RELEASE_BINDING')
        fd = self._open(create=True)
        try:
            e = self._append(fd, [], 'PLANNED', identity)
            parent = os.open(self.path.absolute().parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(parent)
            finally:
                os.close(parent)
            return e
        finally:
            os.close(fd)

    def read(self):
        fd = self._open()
        try:
            events = self._read(fd)
            require(events, 'EMPTY_JOURNAL')
            return events
        finally:
            os.close(fd)

    def advance(self, phase, identity):
        fd = self._open()
        try:
            events = self._read(fd)
            require(events and events[0]['identity'] == identity, 'JOURNAL_IDENTITY_CHANGED')
            old = events[-1]['phase']
            require(old not in TERMINAL, 'TERMINAL_JOURNAL')
            if phase == 'FAILED':
                phase = 'RECOVERY_REQUIRED' if PHASES.index(old) >= PHASES.index('MIGRATION_STARTED') else 'FAILED_PRE_MIGRATION'
            require(phase in ('FAILED_PRE_MIGRATION', 'RECOVERY_REQUIRED') or
                    (old in PHASES and PHASES.index(old) + 1 < len(PHASES) and phase == PHASES[PHASES.index(old) + 1]),
                    'OUT_OF_ORDER_TRANSITION')
            # Failure category is derived, never selected to evade migration uncertainty.
            if phase in ('FAILED_PRE_MIGRATION', 'RECOVERY_REQUIRED'):
                expected = 'RECOVERY_REQUIRED' if PHASES.index(old) >= PHASES.index('MIGRATION_STARTED') else 'FAILED_PRE_MIGRATION'
                require(phase == expected, 'UNSAFE_FAILURE_CLASSIFICATION')
            return self._append(fd, events, phase, identity)
        finally:
            os.close(fd)

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest='command', required=True)
    p = sub.add_parser('plan')
    p.add_argument('--package', required=True)
    p.add_argument('--inventory', required=True)
    p.add_argument('--expected-manifest-sha256', required=True)
    s = sub.add_parser('status')
    s.add_argument('--journal', required=True)
    args = ap.parse_args(argv)
    try:
        if args.command == 'status':
            events = Journal(args.journal).read()
            result = {'scope': 'LOCAL_JOURNAL_ONLY', 'activation_allowed': False, 'events': events}
        else:
            package = Path(args.package)
            verification = verify_package(package, args.expected_manifest_sha256)
            result = analyze(json.loads(regular(package / 'SINGLE_VM.json').read_text()),
                             json.loads(regular(args.inventory).read_text()))
            result['package_verification'] = verification
        print(json.dumps(result, indent=2))
        return 2 if result.get('status') == 'BLOCKED' else 0
    except (Refused, OSError, ValueError, subprocess.SubprocessError) as e:
        print(json.dumps({'status': 'BLOCKED', 'activation_allowed': False,
                          'reason': str(e) if isinstance(e, Refused) else type(e).__name__}))
        return 2

if __name__ == '__main__':
    sys.exit(main())

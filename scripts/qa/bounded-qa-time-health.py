#!/usr/bin/env python3
"""Explicit, bounded SIMULATED_NOT_NTP QA health; never an OS/NTP collector.

CLI writes only an ownership-marked /run/darshan-site-time-qa-*/health.json.
Wall time cannot extend its <=600-second monotonic (CLOCK_BOOTTIME) lifetime.
"""
import argparse
import datetime
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import stat
import threading
import time
import uuid

GUARD = 'SIMULATED_NOT_NTP'
OWNER = 'bounded-qa-time-health.py'
MARKER = '.bounded-qa-time-health.owner.json'
MAX_SECONDS = 600


class QAFault(Exception):
    pass


def protected_metadata(value, uid, directory=False):
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    if not expected(value.st_mode) or value.st_uid != uid or value.st_mode & 0o022:
        raise QAFault('UNPROTECTED_QA_PATH')
    if not directory and value.st_nlink != 1:
        raise QAFault('LINKED_QA_FILE')


def protected_read(path, uid, limit=16384):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        protected_metadata(before, uid)
        if not 0 < before.st_size <= limit:
            raise QAFault('QA_FILE_SIZE_REJECTED')
        data = os.read(fd, limit + 1)
        after, named = os.fstat(fd), os.lstat(path)
        if (len(data) != before.st_size or len(data) > limit or
                (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) !=
                (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns) or
                stat.S_ISLNK(named.st_mode) or (after.st_dev, after.st_ino) != (named.st_dev, named.st_ino)):
            raise QAFault('QA_FILE_CHANGED')
        return data
    finally:
        os.close(fd)


class Fixture:
    def __init__(self, config_path, config, config_hash, uid):
        self.config_path = Path(config_path)
        self.directory = self.config_path.parent
        self.health_path = self.directory / 'health.json'
        self.config = config
        self.config_hash = config_hash
        self.uid = uid
        self.directory_identity = (self.directory.stat().st_dev, self.directory.stat().st_ino)
        self.ancestor_identities = []

    def check_directory(self):
        for path, identity in self.ancestor_identities:
            current = path.lstat()
            protected_metadata(current, 0, directory=True)
            if (current.st_dev, current.st_ino) != identity:
                raise QAFault('QA_ANCESTOR_CHANGED')
        value = self.directory.lstat()
        protected_metadata(value, self.uid, directory=True)
        if (value.st_dev, value.st_ino) != self.directory_identity:
            raise QAFault('QA_DIRECTORY_CHANGED')

    def policy_unchanged(self):
        return hashlib.sha256(protected_read(self.config_path, self.uid)).hexdigest() == self.config_hash

    def publish(self, value, allow_commit=lambda: True):
        self.check_directory()
        dirfd = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        temporary = '.bounded-qa-health-' + uuid.uuid4().hex
        fd = None
        try:
            pinned = os.fstat(dirfd)
            if (pinned.st_dev, pinned.st_ino) != self.directory_identity:
                raise QAFault('QA_DIRECTORY_CHANGED')
            try:
                existing = os.stat('health.json', dir_fd=dirfd, follow_symlinks=False)
                protected_metadata(existing, self.uid)
            except FileNotFoundError:
                pass
            fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=dirfd)
            data = (json.dumps(value, separators=(',', ':')) + '\n').encode()
            with os.fdopen(fd, 'wb') as stream:
                fd = None
                stream.write(data)
                stream.flush()
                os.fchmod(stream.fileno(), 0o644)
                os.fsync(stream.fileno())
            self.check_directory()
            if not allow_commit():
                return False
            os.replace(temporary, 'health.json', src_dir_fd=dirfd, dst_dir_fd=dirfd)
            return True
        finally:
            if fd is not None:
                os.close(fd)
            try:
                os.unlink(temporary, dir_fd=dirfd)
            except FileNotFoundError:
                pass
            os.close(dirfd)


def validate_fixture(config_path, qa_guard):
    if qa_guard != GUARD or os.geteuid() != 0:
        raise QAFault('EXPLICIT_ROOT_QA_GUARD_REQUIRED')
    path = Path(config_path)
    if (str(path) != os.path.abspath(path) or path.name != 'config.json' or
            path.parent.parent != Path('/run') or
            not re.fullmatch(r'darshan-site-time-qa-[a-z0-9][a-z0-9-]{0,63}', path.parent.name)):
        raise QAFault('EXACT_QA_NAMESPACE_REQUIRED')
    for ancestor in (path.parent, *path.parent.parents):
        protected_metadata(ancestor.lstat(), 0, directory=True)
    raw = protected_read(path, 0)
    config = json.loads(raw)
    if (config.get('schema_version') != 1 or config.get('dependencies') or
            not isinstance(config.get('revision'), str) or not config['revision'] or
            not isinstance(config.get('expected_source'), str) or not config['expected_source'] or
            config.get('health_file') != str(path.parent / 'health.json')):
        raise QAFault('QA_POLICY_REJECTED')
    for key in ['max_offset_ms', 'max_error_bound_ms', 'max_sample_age_ms']:
        value = config.get(key)
        if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
            raise QAFault('QA_POLICY_REJECTED')
    if not 3000 <= config['max_sample_age_ms'] <= 3600000:
        raise QAFault('QA_POLICY_REJECTED')
    digest = hashlib.sha256(raw).hexdigest()
    marker = json.loads(protected_read(path.parent / MARKER, 0, 4096))
    if marker != {'schema_version': 1, 'owner': OWNER, 'classification': GUARD,
                  'config_path': str(path), 'config_sha256': digest}:
        raise QAFault('QA_OWNERSHIP_MARKER_REJECTED')
    fixture = Fixture(path, config, digest, 0)
    fixture.ancestor_identities = [(p, (p.lstat().st_dev, p.lstat().st_ino))
                                   for p in (path.parent, *path.parent.parents)]
    if fixture.health_path.exists() or fixture.health_path.is_symlink():
        protected_metadata(fixture.health_path.lstat(), 0)
    return fixture


class Clocks:
    def __init__(self, wall=time.time, monotonic=None, boot=None):
        self.wall = wall
        self.monotonic = monotonic or (lambda: time.clock_gettime(time.CLOCK_BOOTTIME))
        self.boot = boot or (lambda: Path('/proc/sys/kernel/random/boot_id').read_text().strip())


def sample(fixture, clocks, healthy, reason):
    # Even a failed clock port must not prevent a terminal unavailable record.
    try:
        wall = clocks.wall()
        stamp = datetime.datetime.fromtimestamp(wall, datetime.timezone.utc).isoformat()
    except Exception:
        if healthy:
            raise QAFault('QA_WALL_CLOCK_REJECTED') from None
        stamp = '1970-01-01T00:00:00+00:00'
    try:
        up = clocks.monotonic()
        if not math.isfinite(up) or up < 0:
            raise ValueError()
    except Exception:
        if healthy:
            raise QAFault('QA_MONOTONIC_CLOCK_REJECTED') from None
        up = 0
    try:
        boot = clocks.boot()
        if not isinstance(boot, str) or not boot:
            raise ValueError()
    except Exception:
        if healthy:
            raise QAFault('QA_BOOT_ID_REJECTED') from None
        boot = 'UNAVAILABLE'
    return {'schema_version': 1, 'config_revision': fixture.config['revision'],
            'expected_source': fixture.config['expected_source'],
            'actual_source': fixture.config['expected_source'] if healthy else None,
            'offset_ms': 0 if healthy else None, 'error_bound_ms': 1 if healthy else None,
            'sampled_at_utc': stamp, 'host_boot_id': boot, 'sampled_uptime_ms': up * 1000,
            'status': 'healthy' if healthy else 'unavailable', 'reason': reason,
            'utc_accuracy': 'site-relative' if healthy else 'unknown', 'classification': GUARD}


def run(fixture, seconds, stop, clocks=None, wait=None):
    if type(seconds) not in (int, float) or not math.isfinite(seconds) or not 0 < seconds <= MAX_SECONDS:
        raise QAFault('QA_DURATION_REJECTED')
    clocks = clocks or Clocks()
    wait = wait or stop.wait
    began = clocks.monotonic()
    if not math.isfinite(began) or began < 0:
        raise QAFault('QA_MONOTONIC_CLOCK_REJECTED')
    deadline, previous = began + seconds, began
    reason = 'SIMULATED_QA_HELPER_STOPPED'
    try:
        while not stop.is_set():
            now = clocks.monotonic()
            if not math.isfinite(now) or now < previous:
                reason = 'SIMULATED_QA_MONOTONIC_INVALID'
                break
            previous = now
            if now >= deadline:
                reason = 'SIMULATED_QA_HELPER_TIMEOUT'
                break
            if not fixture.policy_unchanged():
                reason = 'SIMULATED_QA_POLICY_CHANGED'
                break
            def allowed():
                tick = clocks.monotonic()
                return not stop.is_set() and math.isfinite(tick) and previous <= tick < deadline and fixture.policy_unchanged()
            if not fixture.publish(sample(fixture, clocks, True, 'SIMULATED_QA_MEASUREMENT_NOT_NTP'), allow_commit=allowed):
                reason = ('SIMULATED_QA_HELPER_STOPPED' if stop.is_set() else
                          'SIMULATED_QA_HELPER_TIMEOUT' if clocks.monotonic() >= deadline else
                          'SIMULATED_QA_POLICY_CHANGED')
                break
            remaining = deadline - clocks.monotonic()
            if remaining > 0 and not stop.is_set():
                wait(min(10, fixture.config['max_sample_age_ms'] / 3000, remaining))
    except Exception:
        reason = 'SIMULATED_QA_HELPER_ERROR'
        raise
    finally:
        fixture.publish(sample(fixture, clocks, False, reason))
    return reason


def install_stop_handlers(stop):
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-guard', required=True, choices=[GUARD])
    parser.add_argument('--config', required=True)
    parser.add_argument('--duration-seconds', type=float, required=True)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    if not math.isfinite(args.duration_seconds) or not 0 < args.duration_seconds <= MAX_SECONDS:
        raise QAFault('QA_DURATION_REJECTED')
    stop = threading.Event()
    install_stop_handlers(stop)
    fixture = validate_fixture(args.config, args.qa_guard)
    if args.check:
        print(json.dumps({'status': 'VALIDATED_NOT_STARTED', 'classification': GUARD,
                          'duration_seconds': args.duration_seconds}))
        return
    fixture.check_directory()
    fd = os.open(fixture.directory / '.bounded-qa-time-health.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        protected_metadata(os.fstat(fd), 0)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise QAFault('QA_PRODUCER_ALREADY_RUNNING') from None
        # No stdout/file logging inside the bounded producer lifecycle: diagnostic
        # backpressure must not delay timeout/stop invalidation. Launcher records PID.
        run(fixture, args.duration_seconds, stop)
    finally:
        os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'status': 'FAILED', 'code': str(error) if isinstance(error, QAFault) else type(error).__name__}), flush=True)
        raise SystemExit(1)

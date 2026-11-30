"""Unprivileged clock/process tests; no root helper/container, services or OS time changes."""
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest import mock

HELPER = Path(__file__).with_name('bounded-qa-time-health.py')
spec = importlib.util.spec_from_file_location('boundedqa', HELPER)
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)
REPO = HELPER.parents[2]


def config(directory):
    return {'schema_version': 1, 'revision': 'owned-simulated-test-v1', 'site_id': 'owned-test',
            'expected_source': '192.0.2.10', 'health_file': str(directory / 'health.json'),
            'max_offset_ms': 500, 'max_error_bound_ms': 500, 'max_sample_age_ms': 90000}


def owned_fixture(directory):
    directory.chmod(0o700)
    c = config(directory)
    path = directory / 'config.json'
    raw = (json.dumps(c) + '\n').encode()
    path.write_bytes(raw)
    path.chmod(0o600)
    # This construction is test-only. Production CLI always calls root/namespace/marker validation.
    return qa.Fixture(path, c, hashlib.sha256(raw).hexdigest(), os.geteuid())


class FakeClocks:
    def __init__(self):
        self.mono = 0.0
        self.wall = 1800000000.0
    def ports(self):
        return qa.Clocks(wall=lambda: self.wall, monotonic=lambda: self.mono, boot=lambda: 'owned-test-boot')


class CoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='bounded-qa-time-health-test-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.fixture = owned_fixture(self.root)

    def result(self):
        return json.loads(self.fixture.health_path.read_text())

    def test_wall_jumps_cannot_extend_600_second_monotonic_deadline(self):
        clock, stop = FakeClocks(), threading.Event()
        samples = []
        publish = self.fixture.publish
        def capture(value, **options):
            committed = publish(value, **options)
            if committed:
                samples.append(value)
            return committed
        def wait(seconds):
            clock.mono += seconds
            clock.wall += 86400000 if int(clock.mono) % 20 else -86400000
        with mock.patch.object(self.fixture, 'publish', side_effect=capture):
            reason = qa.run(self.fixture, 600, stop, clock.ports(), wait)
        self.assertEqual(clock.mono, 600)
        self.assertEqual(reason, 'SIMULATED_QA_HELPER_TIMEOUT')
        self.assertTrue(all(s['sampled_uptime_ms'] < 600000 for s in samples if s['status'] == 'healthy'))
        self.assertEqual(samples[-1]['status'], 'unavailable')
        self.assertEqual(samples[-1]['classification'], 'SIMULATED_NOT_NTP')

    def test_duration_rejects_over_max_and_nonfinite_without_health_mutation(self):
        for duration in [601, 0, -1, float('nan'), float('inf'), True]:
            with self.subTest(duration=duration), self.assertRaisesRegex(qa.QAFault, 'QA_DURATION_REJECTED'):
                qa.run(self.fixture, duration, threading.Event(), FakeClocks().ports())
        self.assertFalse(self.fixture.health_path.exists())

    def test_deadline_crossed_during_flush_never_commits_healthy_sample(self):
        clock = FakeClocks()
        def slow_flush(fd):
            clock.mono = 601
        with mock.patch.object(qa.os, 'fsync', side_effect=slow_flush):
            qa.run(self.fixture, 600, threading.Event(), clock.ports())
        self.assertEqual(self.result()['status'], 'unavailable')
        self.assertEqual(self.result()['reason'], 'SIMULATED_QA_HELPER_TIMEOUT')

    def test_stop_during_flush_never_commits_healthy_sample(self):
        stop = threading.Event()
        with mock.patch.object(qa.os, 'fsync', side_effect=lambda unused: stop.set()):
            qa.run(self.fixture, 600, stop, FakeClocks().ports())
        self.assertEqual(self.result()['status'], 'unavailable')
        self.assertEqual(self.result()['reason'], 'SIMULATED_QA_HELPER_STOPPED')

    def test_policy_is_never_modified_and_change_stops_healthy_production(self):
        before = self.fixture.config_path.read_bytes()
        clock = FakeClocks()
        def wait(seconds):
            clock.mono += seconds
            self.fixture.config_path.write_bytes(before + b' ')
        qa.run(self.fixture, 600, threading.Event(), clock.ports(), wait)
        self.assertEqual(self.fixture.config_path.read_bytes(), before + b' ')
        self.assertEqual(self.result()['status'], 'unavailable')
        self.assertEqual(self.result()['reason'], 'SIMULATED_QA_POLICY_CHANGED')

    def test_symlink_or_hardlinked_health_is_not_overwritten(self):
        target = self.root / 'not-owned-source.json'
        target.write_text('preserve')
        self.fixture.health_path.symlink_to(target)
        with self.assertRaises(qa.QAFault):
            self.fixture.publish({'status': 'unavailable'})
        self.assertEqual(target.read_text(), 'preserve')
        self.fixture.health_path.unlink()
        os.link(target, self.fixture.health_path)
        with self.assertRaises(qa.QAFault):
            self.fixture.publish({'status': 'unavailable'})
        self.assertEqual(target.read_text(), 'preserve')

    def test_clock_port_error_still_leaves_valid_unavailable_json(self):
        clocks = qa.Clocks(wall=lambda: float('nan'), monotonic=lambda: 10, boot=lambda: 'owned-test-boot')
        with self.assertRaises(qa.QAFault):
            qa.run(self.fixture, 5, threading.Event(), clocks)
        self.assertEqual(self.result()['status'], 'unavailable')
        self.assertEqual(self.result()['utc_accuracy'], 'unknown')


class CliGuards(unittest.TestCase):
    def test_production_paths_and_unmarked_temp_paths_refused_before_write(self):
        for path in ['/etc/darshan/site-time.json', '/run/darshan-sites/config.json', '/run/darshan-site-time-qa-ok/../prod/config.json', '/tmp/config.json']:
            with self.subTest(path=path), mock.patch.object(qa.os, 'geteuid', return_value=0), self.assertRaisesRegex(qa.QAFault, 'EXACT_QA_NAMESPACE_REQUIRED'):
                qa.validate_fixture(path, qa.GUARD)

    def test_root_and_explicit_simulated_guard_are_required(self):
        for uid, guard in [(1000, qa.GUARD), (0, 'production')]:
            with mock.patch.object(qa.os, 'geteuid', return_value=uid), self.assertRaisesRegex(qa.QAFault, 'EXPLICIT_ROOT_QA_GUARD_REQUIRED'):
                qa.validate_fixture('/run/darshan-site-time-qa-owned/config.json', guard)

    def test_marker_must_bind_exact_config_hash_and_namespace(self):
        path = Path('/run/darshan-site-time-qa-owned/config.json')
        c = config(path.parent)
        raw = json.dumps(c).encode()
        marker = {'schema_version': 1, 'owner': qa.OWNER, 'classification': qa.GUARD,
                  'config_path': str(path), 'config_sha256': hashlib.sha256(raw).hexdigest()}
        info = SimpleNamespace(st_mode=stat.S_IFDIR | 0o755, st_uid=0, st_dev=1, st_ino=2, st_nlink=1)
        def check(value):
            with mock.patch.object(qa.os, 'geteuid', return_value=0), mock.patch.object(Path, 'lstat', return_value=info), mock.patch.object(Path, 'stat', return_value=info), mock.patch.object(Path, 'exists', return_value=False), mock.patch.object(Path, 'is_symlink', return_value=False), mock.patch.object(qa, 'protected_read', side_effect=[raw, json.dumps(value).encode()]):
                return qa.validate_fixture(path, qa.GUARD)
        self.assertEqual(check(marker).health_path, path.parent / 'health.json')
        for key, wrong in [('config_sha256', '0' * 64), ('config_path', '/run/darshan-site-time-qa-other/config.json'), ('classification', 'production')]:
            with self.subTest(key=key), self.assertRaisesRegex(qa.QAFault, 'QA_OWNERSHIP_MARKER_REJECTED'):
                check({**marker, key: wrong})

    def test_unprotected_owner_permissions_and_link_count_rejected(self):
        for uid, mode, links in [(1000, stat.S_IFREG | 0o644, 1), (0, stat.S_IFREG | 0o666, 1), (0, stat.S_IFLNK | 0o777, 1), (0, stat.S_IFREG | 0o644, 2)]:
            with self.subTest(uid=uid, mode=mode, links=links), self.assertRaises(qa.QAFault):
                qa.protected_metadata(SimpleNamespace(st_uid=uid, st_mode=mode, st_nlink=links), 0)


class ActualProcessTests(unittest.TestCase):
    def launch(self, directory, seconds):
        program = """import importlib.util,pathlib,sys,threading,json,hashlib,os
s=importlib.util.spec_from_file_location('owned_test_core',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
p=pathlib.Path(sys.argv[2]);c=json.loads(p.read_text());f=m.Fixture(p,c,hashlib.sha256(p.read_bytes()).hexdigest(),os.geteuid());stop=threading.Event();m.install_stop_handlers(stop);m.run(f,float(sys.argv[3]),stop)
"""
        # Test-only core injection, not a privileged production CLI or namespace bypass.
        return subprocess.Popen([sys.executable, '-c', program, str(HELPER), str(directory / 'config.json'), str(seconds)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def test_real_short_process_timeout_and_sigterm_atomically_invalidate(self):
        for terminate in [False, True]:
            with self.subTest(sigterm=terminate), tempfile.TemporaryDirectory(prefix='bounded-qa-time-health-test-') as tmp:
                directory = Path(tmp);fixture = owned_fixture(directory);before = fixture.config_path.read_bytes()
                child = self.launch(directory, 10 if terminate else .35)
                try:
                    until = time.monotonic() + 3
                    healthy = False
                    while time.monotonic() < until:
                        if fixture.health_path.exists():
                            data = json.loads(fixture.health_path.read_text())
                            if data['status'] == 'healthy':healthy = True;break
                        time.sleep(.01)
                    self.assertTrue(healthy, 'Short core process must actually publish healthy before invalidation')
                    if terminate:child.send_signal(signal.SIGTERM)
                    stdout, stderr = child.communicate(timeout=3)
                    self.assertEqual(child.returncode, 0, stderr.decode())
                    data = json.loads(fixture.health_path.read_text())
                    self.assertEqual(data['status'], 'unavailable')
                    self.assertEqual(data['reason'], 'SIMULATED_QA_HELPER_STOPPED' if terminate else 'SIMULATED_QA_HELPER_TIMEOUT')
                    self.assertEqual(fixture.config_path.read_bytes(), before)
                    self.assertEqual(fixture.health_path.stat().st_uid, os.geteuid())
                    self.assertEqual(stat.S_IMODE(fixture.health_path.stat().st_mode), 0o644)
                    self.assertEqual(fixture.health_path.stat().st_nlink, 1)
                    self.assertFalse(list(directory.glob('.bounded-qa-health-*')))
                    stopped = fixture.health_path.read_bytes();time.sleep(.05);self.assertEqual(fixture.health_path.read_bytes(), stopped)
                finally:
                    if child.poll() is None:child.kill();child.wait()

    @unittest.skipUnless(shutil.which('node') and (REPO / 'darshan-server/node_modules/tsx').exists(), 'Cached Node/tsx required for actual production schema test')
    def test_generated_payloads_pass_actual_production_guard_and_terminal_states_deny_health(self):
        with tempfile.TemporaryDirectory(prefix='bounded-qa-time-health-test-') as tmp:
            directory = Path(tmp);fixture = owned_fixture(directory);clock = qa.Clocks()
            states = [qa.sample(fixture, clock, True, 'SIMULATED_QA_MEASUREMENT_NOT_NTP'), qa.sample(fixture, clock, False, 'SIMULATED_QA_HELPER_TIMEOUT'), qa.sample(fixture, clock, False, 'SIMULATED_QA_HELPER_STOPPED')]
            input_file = directory / 'schema-input.json';input_file.write_text(json.dumps({'config':fixture.config,'samples':states}))
            code = """const fs=require('fs'),os=require('os');const {SiteTimeHealthGuard}=require('./src/services/site-time-health.ts');const x=JSON.parse(fs.readFileSync(process.argv[1]));const result=x.samples.map(s=>new SiteTimeHealthGuard('/owned/config.json',{read:p=>p==='/owned/config.json'?x.config:s,wall:()=>Date.now(),up:()=>os.uptime()*1000,boot:()=>fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()}).status());console.log(JSON.stringify(result.map(x=>({status:x.status,reason:x.reason}))));"""
            env={**os.environ,'NODE_ENV':'test','DATABASE_URL':'postgresql://owned:owned@127.0.0.1:1/bounded_qa_test','JWT_SECRET':'owned-unit-only-secret-0000000000000000','MINIO_ACCESS_KEY':'owned-unit','MINIO_SECRET_KEY':'owned-unit-secret'}
            result=subprocess.run([shutil.which('node'),'--import','tsx','-e',code,str(input_file)],cwd=REPO/'darshan-server',env=env,text=True,capture_output=True,timeout=15,check=True)
            values=json.loads(result.stdout.strip().splitlines()[-1]);self.assertEqual(values[0]['status'],'healthy')
            self.assertNotEqual(values[1]['status'],'healthy');self.assertEqual(values[1]['reason'],'SIMULATED_QA_HELPER_TIMEOUT')
            self.assertNotEqual(values[2]['status'],'healthy');self.assertEqual(values[2]['reason'],'SIMULATED_QA_HELPER_STOPPED')


if __name__ == '__main__':
    unittest.main()

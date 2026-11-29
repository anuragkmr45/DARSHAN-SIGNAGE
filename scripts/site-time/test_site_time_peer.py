"""Actual OpenSSL RSA protocol tests; ONLY protected-reader ownership is simulated.
No host time changes, external peers, dependency installation, or private-key output.
"""
import base64
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import site_time_peer as peer

NONCE = 'ab' * 32
WALL = 1795910400.0

class SignedPeerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='darshan-peer-protocol-test-')
        cls.root = pathlib.Path(cls.temp.name)
        for name in ('provider', 'other'):
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', str(cls.root / (name+'.key')), '-out', str(cls.root / (name+'.crt')), '-subj', '/CN=owned-test-peer', '-days', '1'], check=True, capture_output=True, timeout=15)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def setUp(self):
        def owned(path):
            p = pathlib.Path(path).resolve()
            if not p.is_relative_to(self.root.resolve()):
                raise peer.PeerFault('TEST_PATH_NOT_OWNED')
            return p
        self.protected = patch.object(peer.st, 'protected', side_effect=owned)
        self.protected.start()
        self.addCleanup(self.protected.stop)
        self.config = {'schema_version': 1, 'revision': 'r1', 'site_id': 'site-a', 'expected_source': '192.168.50.10', 'health_file': str(self.root/'aggregate.json'), 'local_health_file': str(self.root/'local.json'), 'max_offset_ms': 500, 'max_error_bound_ms': 500, 'max_sample_age_ms': 90000,
                       'health_server': {'id': 'provider-a', 'role': 'server', 'private_key_file': str(self.root/'provider.key')}}
        self.remote = {'id': 'provider-a', 'role': 'server', 'certificate_file': str(self.root/'provider.crt'), 'config_revision': 'r1', 'health_url': 'http://192.168.50.11:8123/v1/site-time/health'}
        self.health = {'schema_version': 1, 'config_revision': 'r1', 'expected_source': self.config['expected_source'], 'actual_source': self.config['expected_source'], 'offset_ms': 12, 'error_bound_ms': 3, 'sampled_at_utc': '2026-11-29T00:00:00+00:00', 'host_boot_id': 'boot-a', 'sampled_uptime_ms': 1000, 'status': 'healthy', 'reason': 'SITE_AGREEMENT_MEASURED', 'utc_accuracy': 'site-relative'}
        # Use actual UTC encoding from the fixture epoch, independent of host time.
        self.health['sampled_at_utc'] = peer.st.dt.datetime.fromtimestamp(WALL, peer.st.dt.timezone.utc).isoformat()
        (self.root/'local.json').write_text(json.dumps(self.health))

    def produce(self, nonce=NONCE, boot='boot-a', uptime=2000):
        return peer.local_report(self.config, nonce, boot=lambda: boot, up=lambda: uptime, wall=lambda: WALL+1)

    def decode(self, envelope):
        return json.loads(base64.b64decode(envelope['payload']))

    def signed(self, report):
        raw = json.dumps(report, sort_keys=True, separators=(',', ':')).encode()
        return {'schema_version': 1, 'algorithm': 'SHA256', 'payload': base64.b64encode(raw).decode(), 'signature': base64.b64encode(peer.sign(raw, self.root/'provider.key')).decode()}

    def check(self, envelope, nonce=NONCE, elapsed=.025, remote=None):
        return peer.verify_report(self.config, remote or self.remote, envelope, nonce, elapsed)

    def test_actual_rsa_roundtrip_and_relative_accuracy(self):
        result = self.check(self.produce())
        self.assertEqual(result['status'], 'healthy')
        self.assertEqual(result['sample_age_ms'], 1025)
        self.assertEqual(result['utc_accuracy'], 'site-relative')

    def test_fresh_nonce_rejects_signed_replay(self):
        self.assertRaisesRegex(peer.PeerFault, 'NONCE', self.check, self.produce(), 'cd'*32)
        self.assertRaisesRegex(peer.PeerFault, 'NONCE_INVALID', self.produce, 'not-a-nonce')

    def test_wrong_identity_site_role_and_pinned_key(self):
        for field, value in [('provider_id', 'other'), ('site_id', 'other-site'), ('role', 'media')]:
            with self.subTest(field=field):
                report = self.decode(self.produce()); report[field] = value
                self.assertRaisesRegex(peer.PeerFault, 'WRONG_PROVIDER', self.check, self.signed(report))
        wrong = {**self.remote, 'certificate_file': str(self.root/'other.crt')}
        self.assertRaisesRegex(peer.PeerFault, 'SIGNATURE', self.check, self.produce(), remote=wrong)
        tampered = self.produce(); tampered['payload'] = base64.b64encode(b'{}').decode()
        self.assertRaisesRegex(peer.PeerFault, 'SIGNATURE', self.check, tampered)

    def test_health_boot_age_revision_source_and_bounds(self):
        changes = [('host_boot_id', 'retired-boot'), ('sampled_uptime_ms', 2001), ('sampled_uptime_ms', -90000), ('config_revision', 'retired'), ('actual_source', '192.168.50.99'), ('offset_ms', 501), ('error_bound_ms', -1), ('error_bound_ms', 501), ('offset_ms', float('nan')), ('error_bound_ms', float('inf'))]
        for key, value in changes:
            with self.subTest(key=key, value=value):
                report = self.decode(self.produce()); report['time_health'][key] = value
                self.assertRaises(peer.st.TimeFault, self.check, self.signed(report))

    def test_current_reported_uptime_must_be_finite_numeric_and_elapsed_valid(self):
        for value in (float('nan'), float('inf'), True, -1, '2000'):
            with self.subTest(uptime=value):
                report = self.decode(self.produce()); report['provider_uptime_ms'] = value
                if isinstance(value, bool): report['time_health']['sampled_uptime_ms'] = 0
                self.assertRaises(peer.st.TimeFault, self.check, self.signed(report))
        for elapsed in (float('nan'), float('inf'), -0.1):
            with self.subTest(elapsed=elapsed):
                self.assertRaises(peer.st.TimeFault, self.check, self.produce(), elapsed=elapsed)

    def test_signed_report_requires_actual_nonempty_boot_identity(self):
        for value in ('', None, 12):
            with self.subTest(boot=value):
                report = self.decode(self.produce())
                report['provider_boot_id'] = value
                report['time_health']['host_boot_id'] = value
                self.assertRaises(peer.st.TimeFault, self.check, self.signed(report))

    def test_source_loss_and_return_never_reuse_old_signed_health(self):
        good = self.produce()
        (self.root/'local.json').write_text(json.dumps({**self.health, 'status': 'waiting', 'reason': 'SOURCE_UNAVAILABLE'}))
        self.assertRaisesRegex(peer.PeerFault, 'SOURCE_UNAVAILABLE', self.check, self.produce())
        self.assertRaisesRegex(peer.PeerFault, 'NONCE', self.check, good, 'cd'*32)
        (self.root/'local.json').write_text(json.dumps(self.health))
        self.assertEqual(self.check(self.produce())['status'], 'healthy')

    def test_producer_checks_actual_boot_current_uptime_and_stale_local_file(self):
        for boot, uptime in [('new-boot', 2000), ('boot-a', 100000)]:
            with self.subTest(boot=boot, uptime=uptime):
                self.assertRaises(peer.PeerFault, self.check, self.produce(boot=boot, uptime=uptime))

    def test_aggregation_rechecks_each_cycle_and_server_signs_local_only(self):
        config = {**self.config, 'dependencies': [self.remote]}
        calls = []
        available = [False]
        def fetch(c, remote):
            calls.append(remote['id'])
            return {'id': remote['id'], 'role': remote['role'], 'status': 'healthy' if available[0] else 'unavailable'}
        first = peer.aggregate(config, self.health, fetch=fetch)
        self.assertEqual(first['status'], 'waiting')
        available[0] = True
        second = peer.aggregate(config, self.health, fetch=fetch)
        self.assertEqual(second['status'], 'healthy')
        self.assertEqual(calls, ['provider-a', 'provider-a'])
        # A persisted dependency failure cannot poison signed local evidence or recurse.
        pathlib.Path(config['health_file']).write_text(json.dumps(first))
        with patch.object(peer, 'fetch_peer', side_effect=AssertionError('recursive peer fetch')):
            envelope = peer.local_report(config, NONCE, boot=lambda:'boot-a', up=lambda:2000, wall=lambda:WALL+1)
        self.assertEqual(self.check(envelope)['status'], 'healthy')
        self.assertNotIn('dependency_health', self.decode(envelope)['time_health'])
        self.assertEqual(self.health['status'], 'healthy')

if __name__ == '__main__':
    unittest.main()

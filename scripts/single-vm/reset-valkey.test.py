#!/usr/bin/env python3
"""Owned, network-none Valkey7 TLS reset tests; no target/runtime changes."""
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import unittest
import uuid
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
HELPER = HERE / 'reset-application-valkey.py'
TLS = Path('/home/hexmon/.local/share/darshan-production-packaging/single-vm-20261201-d6f3b2e/target/service-tls/valkey')
OUTPUT = ROOT / 'outputs/single-vm-replacement-20261211'
IMAGE = 'darshan-server:2026-12-11-a2e5305-staging'
RUN = 'valkey-reset-' + uuid.uuid4().hex[:16]
LABEL = 'com.darshan.owned-valkey-rehearsal'
EVENTS = []


def command(args, check=True):
    p = subprocess.run(args, capture_output=True, text=True, timeout=60)
    EVENTS.append({'command': args, 'exit': p.returncode, 'stdout': p.stdout, 'stderr': p.stderr})
    if check and p.returncode:
        raise RuntimeError('Owned fixture command failed: ' + p.stderr[:1000])
    return p


def load_helper():
    spec = importlib.util.spec_from_file_location('cache_reset', HELPER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class InputAdmission(unittest.TestCase):
    def test_invalid_inputs_refused_before_network_and_no_secret_text(self):
        helper = load_helper()
        with tempfile.TemporaryDirectory() as dirname:
            root = Path(dirname)
            ca = root / 'ca.crt'
            ca.write_bytes(b'public-certificate-placeholder')
            ca.chmod(0o600)
            contract = {'reset_approved': True, 'expected_host': 'localhost', 'expected_ip': '127.0.0.1',
                        'expected_port': 6379, 'approved_db_index': 0, 'ca_file': str(ca),
                        'ca_sha256': hashlib.sha256(ca.read_bytes()).hexdigest()}
            approved = root / 'contract.json'
            url = root / 'url'
            for address, values, mode in [
                ('rediss://default:dummy-private@localhost:6379/1', contract, 0o600),
                ('redis://default:dummy-private@localhost:6379/0', contract, 0o600),
                ('rediss://default:dummy-private@wronghost:6379/0', contract, 0o600),
                ('rediss://default:dummy-private@localhost:6379/0', {**contract, 'reset_approved': False}, 0o600),
                ('rediss://default:dummy-private@localhost:6379/0', contract, 0o644)]:
                approved.write_text(json.dumps(values)); approved.chmod(0o600)
                url.write_text(address); url.chmod(mode)
                with patch.object(helper.socket, 'create_connection', side_effect=AssertionError('network must not be touched')):
                    with self.assertRaises(helper.CacheResetRefused) as raised:
                        helper.reset_application_cache(approved, url)
                self.assertNotIn('dummy-private', str(raised.exception))


class ActualTLSReset(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.container = None
        cls.private = None
        cls.result = {'run': RUN, 'status': 'FAIL', 'scope': 'Actual owned isolated Valkey7 strict TLS; target reset NOT RUN',
                      'helper_sha256': hashlib.sha256(HELPER.read_bytes()).hexdigest()}
        try:
            base = Path('/home/hexmon/.local/share/darshan-owned-migration-rehearsals')
            base.mkdir(mode=0o700, exist_ok=True)
            if base.is_symlink() or base.stat().st_mode & 0o077:
                raise RuntimeError('Unsafe private fixture root')
            cls.private = Path(tempfile.mkdtemp(prefix=RUN + '-', dir=base))
            password = secrets.token_hex(32)
            (cls.private / 'password').write_text(password)
            (cls.private / 'password').chmod(0o600)
            (cls.private / 'url').write_text('rediss://default:' + password + '@localhost:6379/0')
            (cls.private / 'url').chmod(0o600)
            (cls.private / 'ca.crt').write_bytes((TLS / 'ca.crt').read_bytes())
            (cls.private / 'ca.crt').chmod(0o600)
            cls.approved = {'reset_approved': True, 'expected_host': 'localhost', 'expected_ip': '127.0.0.1',
                            'expected_port': 6379, 'approved_db_index': 0, 'ca_file': '/fixture/ca.crt',
                            'ca_sha256': hashlib.sha256((TLS / 'ca.crt').read_bytes()).hexdigest()}
            cls.write_contract(cls.approved)
            args = ['docker', 'run', '-d', '--name', RUN, '--label', LABEL + '=' + RUN,
                    '--user', '0:0', '--network', 'none', '--memory', '128m', '--memory-swap', '128m', '--pids-limit', '64',
                    '--tmpfs', '/run/fixture:rw,nosuid,nodev,size=32m',
                    '--mount', 'type=bind,src=' + str(cls.private / 'password') + ',dst=/input/password,readonly']
            for source, dest in [('server.crt', 'server.crt'), ('server.key', 'server.key'), ('ca.crt', 'ca.crt')]:
                if not (TLS / source).is_file() or (TLS / source).is_symlink():
                    raise RuntimeError('Missing/linked protected TLS input')
                args += ['--mount', 'type=bind,src=' + str(TLS / source) + ',dst=/input/' + dest + ',readonly']
            args += ['--entrypoint', 'sh', 'valkey/valkey:7-alpine', '-ec',
                     'cp /input/password /input/server.crt /input/server.key /input/ca.crt /run/fixture/; '
                     'printf "port 0\\ntls-port 6379\\nbind 127.0.0.1\\ntls-cert-file /run/fixture/server.crt\\ntls-key-file /run/fixture/server.key\\ntls-ca-cert-file /run/fixture/ca.crt\\ntls-auth-clients no\\nsave \\\"\\\"\\nappendonly no\\nrequirepass %s\\n" "$(cat /run/fixture/password)" > /run/fixture/valkey.conf; '
                     'chown -R valkey:valkey /run/fixture; chmod 700 /run/fixture; chmod 600 /run/fixture/password /run/fixture/server.key /run/fixture/valkey.conf; '
                     'exec su -s /bin/sh valkey -c "exec valkey-server /run/fixture/valkey.conf"']
            cls.container = command(args).stdout.strip()
            owned = cls.inspect()
            if owned['HostConfig']['NetworkMode'] != 'none' or owned['HostConfig'].get('PortBindings') or any(m['Type'] == 'volume' for m in owned['Mounts']):
                raise RuntimeError('Fixture network/storage isolation failed')
            for _ in range(30):
                if cls.cli(0, 'PING', check=False).returncode == 0:
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError('Owned fixture readiness timeout')
        except BaseException:
            cls.cleanup()
            raise

    @classmethod
    def inspect(cls):
        value = json.loads(command(['docker', 'inspect', cls.container]).stdout)[0]
        if value['Config'].get('Labels', {}).get(LABEL) != RUN:
            raise RuntimeError('Refuse cleanup: unexpected ownership')
        return value

    @classmethod
    def write_contract(cls, value):
        path = cls.private / 'contract.json'
        path.write_text(json.dumps(value))
        path.chmod(0o600)

    @classmethod
    def cli(cls, database, *args, check=True):
        return command(['docker', 'exec', cls.container, 'sh', '-ec',
            'export REDISCLI_AUTH="$(cat /run/fixture/password)"; exec valkey-cli --tls --cacert /run/fixture/ca.crt --sni localhost -h 127.0.0.1 --raw -n "$@"',
            'owned-cli', str(database), *args], check=check)

    @classmethod
    def helper(cls):
        source = "import json,runpy; m=runpy.run_path('/helper/reset.py'); print(json.dumps(m['reset_application_cache']('/fixture/contract.json','/fixture/url')))"
        return command(['docker', 'run', '--rm', '--label', LABEL + '=' + RUN,
            '--network', 'container:' + cls.container, '--user', str(os.geteuid()) + ':' + str(os.getegid()),
            '--memory', '128m', '--memory-swap', '128m', '--pids-limit', '64', '--read-only',
            '--mount', 'type=bind,src=' + str(cls.private) + ',dst=/fixture,readonly',
            '--mount', 'type=bind,src=' + str(HELPER) + ',dst=/helper/reset.py,readonly',
            '--entrypoint', 'python3', IMAGE, '-c', source], check=False)

    @classmethod
    def cleanup(cls):
        if cls.container:
            value = cls.inspect()
            command(['docker', 'rm', '-f', value['Id']])
            cls.container = None
            cls.result['exact_owned_container_cleanup'] = 'PASS'
        if cls.private:
            for name in ('password', 'url', 'ca.crt', 'contract.json'):
                (cls.private / name).unlink(missing_ok=True)
            cls.private.rmdir()
            cls.private = None

    @classmethod
    def tearDownClass(cls):
        cls.cleanup()

    def test_actual_db0_reset_preserves_other_index(self):
        self.cli(0, 'SET', 'owned-app-key', 'disposable-cache')
        self.cli(1, 'SET', 'owned-unrelated-key', 'keep-this-index')
        self.write_contract(self.approved)
        response = self.helper()
        self.assertEqual(response.returncode, 0, response.stderr)
        result = json.loads(response.stdout)
        self.assertTrue(result['strict_tls_hostname_validation'])
        self.assertEqual(result['before_keys'], 1)
        self.assertEqual(result['after_keys'], 0)
        self.assertEqual(self.cli(0, 'DBSIZE').stdout.strip(), '0')
        self.assertEqual(self.cli(1, 'GET', 'owned-unrelated-key').stdout.strip(), 'keep-this-index')
        self.result['actual_scoped_reset'] = result
        self.result['other_index_sentinel_preserved'] = 'PASS'

    def test_actual_tls_hostname_mismatch_refused_without_reset(self):
        self.cli(0, 'SET', 'owned-host-mismatch', 'keep-on-failure')
        (self.private / 'url').write_text((self.private / 'url').read_text().replace('@localhost:', '@wrong.invalid:'))
        self.write_contract({**self.approved, 'expected_host': 'wrong.invalid'})
        response = self.helper()
        self.assertNotEqual(response.returncode, 0)
        self.assertIn('STRICT_TLS_OR_CACHE_CONNECTION_FAILED', response.stderr)
        self.assertEqual(self.cli(0, 'GET', 'owned-host-mismatch').stdout.strip(), 'keep-on-failure')
        self.result['actual_tls_hostname_mismatch_rejected'] = 'PASS'


if __name__ == '__main__':
    suite = unittest.TestSuite([unittest.defaultTestLoader.loadTestsFromTestCase(InputAdmission),
                               unittest.defaultTestLoader.loadTestsFromTestCase(ActualTLSReset)])
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    ActualTLSReset.result['status'] = 'PASS' if result.wasSuccessful() else 'FAIL'
    ActualTLSReset.result['tests_run'] = result.testsRun
    ActualTLSReset.result['completed_utc'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    OUTPUT.mkdir(exist_ok=True)
    (OUTPUT / (RUN + '-commands.json')).write_text(json.dumps(EVENTS, indent=2) + '\n')
    (OUTPUT / (RUN + '-result.json')).write_text(json.dumps(ActualTLSReset.result, indent=2) + '\n')
    print(json.dumps(ActualTLSReset.result, indent=2))
    raise SystemExit(0 if result.wasSuccessful() else 1)

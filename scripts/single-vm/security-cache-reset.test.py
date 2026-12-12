#!/usr/bin/env python3
"""ONE owned network-none TLS Valkey fixture; no real target qualification."""
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
HELPER = HERE / 'reset-application-valkey.py'


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


class SecurityInputAdmission(unittest.TestCase):
    def test_explicit_namespace_bound_and_original_strict_inputs_before_network(self):
        module = load(HELPER, 'security_cache_inputs')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); root.chmod(0o700)
            ca = root / 'ca'; ca.write_bytes(b'fixture public CA'); ca.chmod(0o600)
            url = root / 'url'; url.write_text('rediss://default:fixture-secret@localhost:6379/0'); url.chmod(0o600)
            contract = {'reset_approved': True, 'expected_host': 'localhost', 'expected_ip': '127.0.0.1',
                'expected_port': 6379, 'approved_db_index': 0, 'ca_file': str(ca),
                'ca_sha256': hashlib.sha256(ca.read_bytes()).hexdigest(),
                'preserve_socket_auth_namespace': 'owned:fixture', 'security_cache_max_keys': 100}
            path = root / 'contract'; path.write_text('{}'); path.chmod(0o600)
            for field, value in [('preserve_socket_auth_namespace', None), ('preserve_socket_auth_namespace', ''),
                ('preserve_socket_auth_namespace', 'bad\nnamespace'), ('security_cache_max_keys', None),
                ('security_cache_max_keys', True), ('security_cache_max_keys', 0), ('security_cache_max_keys', -1),
                ('security_cache_max_keys', 2147483648), ('reset_approved', False), ('approved_db_index', 1)]:
                with self.subTest(field=field, value=value):
                    path.write_text(json.dumps({**contract, field: value}))
                    with patch.object(module.socket, 'create_connection', side_effect=AssertionError('NO NETWORK')):
                        with self.assertRaises(module.CacheResetRefused) as raised:
                            module.reset_application_cache_preserving_socket_auth(path, url)
                    self.assertNotIn('fixture-secret', str(raised.exception))

    def test_malformed_native_counts_never_claim_security_preservation(self):
        module = load(HELPER, 'security_cache_reply')
        inputs = ({'preserve_socket_auth_namespace': 'owned:fixture', 'security_cache_max_keys': 10},
                  'localhost', 6379, 0, None, 'private', b'CA', '127.0.0.1')
        from unittest.mock import Mock
        connection = Mock()
        connection.binary_command.return_value = [3, 2, 1, 2, 1, 0, 0]
        with patch.object(module, 'validate_inputs', return_value=inputs), patch.object(module, '_connected', return_value=connection):
            with self.assertRaisesRegex(module.CacheResetRefused, 'SECURITY_REPLAY_READBACK_FAILED'):
                module.reset_application_cache_preserving_socket_auth('fixture-only', 'fixture-only')
        connection.close.assert_called_once()


class NativeSecurityCacheReset(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tls = tempfile.TemporaryDirectory(prefix='owned-security-cache-TLS-', dir='/dev/shm')
        tls = Path(cls.tls.name); tls.chmod(0o700)
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
            '-keyout', str(tls / 'server.key'), '-out', str(tls / 'server.crt'), '-days', '1',
            '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
            '-addext', 'basicConstraints=critical,CA:TRUE'], capture_output=True, check=True)
        (tls / 'server.key').chmod(0o600); (tls / 'ca.crt').write_bytes((tls / 'server.crt').read_bytes())
        cls.harness = load(HERE / 'reset-valkey.test.py', 'owned_security_cache_fixture')
        cls.harness.TLS = tls
        original = cls.harness.command
        def cached(args, *a, **kw):
            if args[:2] == ['docker', 'run']:
                args = [*args[:2], '--pull=never', *args[2:]]
            return original(args, *a, **kw)
        cls.harness.command = cached
        cls.fixture = cls.harness.ActualTLSReset
        cls.result = {'status': 'FAIL', 'scope': 'ONE_OWNED_NATIVE_VALKEY_TLS_FIXTURE_ONLY',
            'helper_sha256': hashlib.sha256(HELPER.read_bytes()).hexdigest(),
            'test_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'target_operations': 'NOT RUN', 'qualification': 'NOT CLAIMED',
            'source_protocol': 'darshan-server/src/realtime/device-socket-replay.ts'}
        try:
            cls.fixture.setUpClass()
            cls.approved = {**cls.fixture.approved, 'preserve_socket_auth_namespace': 'owned:security-fixture',
                            'security_cache_max_keys': 64}
        except BaseException:
            cls.tls.cleanup(); raise

    @classmethod
    def tearDownClass(cls):
        try:
            cls.fixture.tearDownClass()
            cls.result['exact_owned_container_cleanup'] = 'PASS'
        finally:
            cls.tls.cleanup()

    @classmethod
    def run_code(cls, body, check=True):
        cls.fixture.write_contract(cls.approved)
        code = "import json,runpy,hashlib; m=runpy.run_path('/helper/reset.py'); " + body
        return cls.harness.command(['docker', 'run', '--rm', '--label', cls.harness.LABEL + '=' + cls.harness.RUN,
            '--network', 'container:' + cls.fixture.container, '--user', str(os.geteuid()) + ':' + str(os.getegid()),
            '--memory', '128m', '--memory-swap', '128m', '--pids-limit', '64', '--read-only',
            '--mount', 'type=bind,src=' + str(cls.fixture.private) + ',dst=/fixture,readonly',
            '--mount', 'type=bind,src=' + str(HELPER) + ',dst=/helper/reset.py,readonly',
            '--entrypoint', 'python3', cls.harness.IMAGE, '-c', code], check=check)

    def test_native_atomic_application_reset_preserves_replay_value_expiry_and_denies_malformed(self):
        body = r'''
c=m['_connected'](m['validate_inputs']('/fixture/contract.json','/fixture/url'))
prefix='owned:security-fixture:device-socket-auth-replay:v1:'
first=prefix+'a'*64;second=prefix+'b'*64
def call(*args):return c.binary_command(*args,maximum=4096)
def reset():return m['reset_application_cache_preserving_socket_auth']('/fixture/contract.json','/fixture/url')
def seed():
 call('FLUSHDB','SYNC')
 call('SET',first,'1','PX',120000);call('SET',second,'1','PX',90000)
 call('HSET','application-job','status','queued');call('RPUSH','live-job','unapproved-old-job')
 return [call('PEXPIRETIME',first),call('PEXPIRETIME',second)]
try:
 c.command('SELECT',1);call('SET','unrelated-index-sentinel','keep');c.command('SELECT',0)
 expiry=seed();receipt=reset()
 assert receipt['after_keys']==receipt['preserved_security_keys']==2
 assert receipt['after_application_keys']==0 and receipt['before_application_keys']==2
 assert [call('PEXPIRETIME',first),call('PEXPIRETIME',second)]==expiry
 assert call('GET',first)==call('GET',second)==b'1'
 assert call('SET',first,'1','NX','PX',120000) is None
 assert call('PEXPIRETIME',first)==expiry[0]
 failures=[]
 for kind in ('short-hash','upper-hash','wrong-version','wrong-namespace','wrong-type','wrong-value','missing-expiry'):
  expiry=seed()
  key=prefix+'c'*64
  if kind=='short-hash':key=prefix+'c'*63
  elif kind=='upper-hash':key=prefix+'C'*64
  elif kind=='wrong-version':key=prefix.replace(':v1:',':v2:')+'c'*64
  elif kind=='wrong-namespace':key='other:device-socket-auth-replay:v1:'+'c'*64
  if kind=='wrong-type':call('HSET',key,'field','value');call('PEXPIRE',key,120000)
  elif kind=='missing-expiry':call('SET',key,'1')
  else:call('SET',key,'0' if kind=='wrong-value' else '1','PX',120000)
  before=[call('DUMP',key),call('PEXPIRETIME',key)]
  try:reset();raise AssertionError('MALFORMED_SECURITY_KEY_ACCEPTED')
  except m['CacheResetRefused'] as error:
   assert str(error) in ('SECURITY_REPLAY_KEY_SHAPE_INVALID','SECURITY_REPLAY_VALUE_OR_TTL_INVALID')
  assert call('EXISTS','application-job','live-job')==2
  assert [call('PEXPIRETIME',first),call('PEXPIRETIME',second)]==expiry
  assert [call('DUMP',key),call('PEXPIRETIME',key)]==before
  failures.append(kind)
 seed()
 # A low signed TOTAL-key bound must refuse before deleting any app/job key.
 try:c.binary_command('EVAL',m['_PRESERVE_SOCKET_AUTH_LUA'],0,'owned:security-fixture',2,maximum=512);raise AssertionError('BOUND_ACCEPTED')
 except m['CacheResetRefused'] as error:assert str(error)=='SECURITY_CACHE_MAX_KEYS_EXCEEDED'
 assert call('EXISTS','application-job','live-job')==2
 # A completed replay-preserving reset remains read-only on the retained keys.
 expiry=[call('PEXPIRETIME',first),call('PEXPIRETIME',second)]
 again=reset();assert again['after_keys']==2
 assert [call('PEXPIRETIME',first),call('PEXPIRETIME',second)]==expiry
 c.command('SELECT',1);assert call('GET','unrelated-index-sentinel')==b'keep';c.command('SELECT',0)
 # Existing ordinary API remains a full reset on this disposable fixture only.
 ordinary=m['reset_application_cache']('/fixture/contract.json','/fixture/url')
 assert ordinary['after_keys']==0 and call('DBSIZE')==0
 print(json.dumps({'status':'PASS','atomic_security_preserving_reset':receipt,
  'malformed_security_refusals_before_delete':failures,'selected_index_bound_refused':True,
  'nonce_replay_NX_still_rejected':True,'absolute_expiries_exact':True,
  'unrelated_index_preserved':True,'ordinary_api_unchanged':True}))
finally:c.close()
'''
        result = self.run_code(body)
        value = json.loads(result.stdout)
        self.assertEqual(value['status'], 'PASS')
        self.result.update(value)
        self.result['engine_image_id'] = self.fixture.inspect()['Image']


if __name__ == '__main__':
    result = unittest.TextTestRunner(verbosity=2).run(unittest.TestSuite([
        unittest.defaultTestLoader.loadTestsFromTestCase(SecurityInputAdmission),
        unittest.defaultTestLoader.loadTestsFromTestCase(NativeSecurityCacheReset)]))
    NativeSecurityCacheReset.result['status'] = 'PASS' if result.wasSuccessful() else 'FAIL'
    NativeSecurityCacheReset.result['tests_run'] = result.testsRun
    NativeSecurityCacheReset.result['completed_utc'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    output = ROOT / 'outputs/unified-deployment-20261212-da8b0a7'
    path = output / ('SECURITY_CACHE_RESET_NATIVE-' + NativeSecurityCacheReset.harness.RUN + '.json')
    path.write_text(json.dumps(NativeSecurityCacheReset.result, indent=2) + '\n')
    print(json.dumps({'status': NativeSecurityCacheReset.result['status'], 'result': str(path),
                      'raw_keys_or_credentials_in_receipt': False}))
    raise SystemExit(0 if result.wasSuccessful() else 1)

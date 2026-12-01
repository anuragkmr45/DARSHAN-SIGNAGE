import contextlib
import http.server
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('media_health', HERE / 'media-health.py')
health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)
MANAGED = '82ade1cd-21a8-4134-9d52-50a77a95de15'
NODE = '567bec75-913f-42e1-ad7e-e2cf990b4393'
EPOCH = '6e8746b0-714d-4950-bf72-42c0576f09f5'
AUTHORITY = {'version': 1, 'epoch_id': EPOCH}
PIN = {'version': 1, 'managed_instance_id': MANAGED, 'node_instance_id': NODE, 'authority_epoch': EPOCH}


def payload(starting=False):
    return {'status': 'starting' if starting else 'ready', 'authority_mode': 'backend',
            'protocol_version': 1, 'authority_epoch': EPOCH, 'managed_instance_id': MANAGED,
            'node_instance_id': NODE, 'accepting_new_runs': not starting, 'isolation_complete': False}


class ReadinessTests(unittest.TestCase):
    def test_only_exact_authenticated_starting_is_retryable_and_ready_is_strict(self):
        self.assertEqual(health.readiness(503, payload(True), AUTHORITY, PIN, MANAGED), 75)
        self.assertEqual(health.readiness(200, payload(), AUTHORITY, PIN, MANAGED), 0)
        for code, value in [(200, payload(True)), (503, payload()), (500, payload(True)),
                            (200, {**payload(), 'accepting_new_runs': False})]:
            with self.subTest(code=code, value=value), self.assertRaises(ValueError):
                health.readiness(code, value, AUTHORITY, PIN, MANAGED)

    def test_wrong_or_missing_identity_authority_isolation_and_types_never_retry(self):
        changes = {'authority_mode': 'prototype', 'protocol_version': True, 'authority_epoch': MANAGED,
                   'managed_instance_id': NODE, 'node_instance_id': MANAGED, 'isolation_complete': True,
                   'accepting_new_runs': 0, 'status': 'isolated'}
        for key, value in changes.items():
            for missing in (False, True):
                row = payload(True)
                if missing:
                    row.pop(key)
                else:
                    row[key] = value
                with self.subTest(key=key, missing=missing), self.assertRaises(ValueError):
                    health.readiness(503, row, AUTHORITY, PIN, MANAGED)
        for pin, authority in [({**PIN, 'managed_instance_id': NODE}, AUTHORITY),
                               ({**PIN, 'node_instance_id': MANAGED}, AUTHORITY),
                               ({**PIN, 'authority_epoch': NODE}, AUTHORITY),
                               ({**PIN, 'version': True}, AUTHORITY),
                               (PIN, {**AUTHORITY, 'version': True}), (PIN, {**AUTHORITY, 'epoch_id': 'bad'})]:
            with self.subTest(pin=pin, authority=authority), self.assertRaises(ValueError):
                health.readiness(503, payload(True), authority, pin, MANAGED)

    def test_transport_timeout_can_only_shorten_the_existing_maximum(self):
        for value in [0, -1, 1.5001, float('nan'), float('inf'), True, '1']:
            with self.subTest(timeout=value), self.assertRaisesRegex(health.module.WitnessError, 'DEADLINE_REJECTED'):
                health.module.https_json('https://localhost/internal/health', 'fixture', 'unused', total_timeout=value)

    def test_deadline_rechecked_after_inputs_and_after_response(self):
        root = Path('/owned-fixture')
        files = {root/'media/control-secret': b'synthetic-control-only',
                 root/'media/authority.json': json.dumps(AUTHORITY).encode(),
                 root/'host'/(MANAGED+'.pin'): json.dumps(PIN).encode(), root/'host/site-ca.crt': b'fixture'}
        with mock.patch.object(health.module, 'private_bytes', side_effect=lambda path, *_args: files[path]), \
             mock.patch.object(health.module, 'https_json', return_value=(200, payload())) as transport:
            with mock.patch.object(health.time, 'monotonic', side_effect=[9.8, 9.8, 9.9]):
                self.assertEqual(health.check({'private_root': str(root), 'control_url': 'https://localhost'}, MANAGED, 10), 0)
                self.assertAlmostEqual(transport.call_args.kwargs['total_timeout'], .2)
            transport.reset_mock()
            with mock.patch.object(health.time, 'monotonic', side_effect=[9, 11]), self.assertRaises(ValueError):
                health.check({'private_root': str(root), 'control_url': 'https://localhost'}, MANAGED, 10)
            transport.assert_not_called()
            with mock.patch.object(health.time, 'monotonic', side_effect=[9, 9, 11]), self.assertRaises(ValueError):
                health.check({'private_root': str(root), 'control_url': 'https://localhost'}, MANAGED, 10)

    def test_cli_error_output_does_not_disclose_exception_bodies(self):
        for error, expected in [(RuntimeError('synthetic-credential-do-not-log'), 'RuntimeError'),
                                (ValueError('PRIVATE_FILE_REJECTED'), 'PRIVATE_FILE_REJECTED')]:
            output=io.StringIO()
            with mock.patch.object(sys, 'argv', ['media-health.py', '--managed-instance', MANAGED, '--deadline', '10']), \
                 mock.patch.object(Path, 'read_text', return_value='{}'), \
                 mock.patch.object(health, 'check', side_effect=error), contextlib.redirect_stdout(output):
                self.assertEqual(health.main(),1)
            self.assertIn(expected,output.getvalue())
            self.assertNotIn('synthetic-credential',output.getvalue())

    def test_shell_retries_only_75_within_attempt_bound(self):
        for statuses, expected, calls in [([75, 0], 0, 2), ([1, 0], 1, 1), ([2, 0], 2, 1), ([75], 1, None)]:
            with self.subTest(statuses=statuses), tempfile.TemporaryDirectory() as name:
                root = Path(name); (root/'bin').mkdir(); (root/'private/host').mkdir(parents=True)
                shutil.copyfile(HERE/'health-check.sh', root/'health-check.sh')
                (root/'.env.production').write_text('PRIVATE_ROOT='+str(root/'private')+'\nDARSHAN_RELEASE_ID=fixture\nSITE_NAME=fixture\nMEDIA_PRIVATE_HOST=localhost\nMETRICS_GATEWAY_HOST_PORT=9447\nMEDIA_BIND_ADDRESS=127.0.0.1\n')
                (root/'private/host/active.env').write_text('DARSHAN_ACTIVE_MEDIA_RELEASE=fixture\nDARSHAN_MEDIA_CONTAINER_ID=fixture\nDARSHAN_MEDIA_NODE_INSTANCE_ID='+MANAGED+'\n')
                def executable(name, body):
                    file=root/'bin'/name;file.write_text(body);file.chmod(0o700)
                executable('docker', '#!/bin/sh\ncase "$1" in inspect) echo true;; *) echo fixture;; esac\n')
                executable('curl', '#!/bin/sh\necho node_exporter_build_info\n')
                executable('systemctl', '#!/bin/sh\nexit 0\n')
                executable('journalctl', '#!/bin/sh\necho \'{"event": "host_witness_armed"}\'\n')
                executable('sleep', '#!/bin/sh\nexit 0\n')
                executable('python3', '#!'+sys.executable+'\nimport os,sys,pathlib,json\n'
                    'if sys.argv[1]=="-c":os.execv(sys.executable,[sys.executable]+sys.argv[1:])\n'
                    'if sys.argv[1]=="./watchdog-health.py":raise SystemExit(0)\n'
                    'p=pathlib.Path("probe-count");n=int(p.read_text()) if p.exists() else 0;p.write_text(str(n+1))\n'
                    'codes='+repr(statuses)+'\nraise SystemExit(codes[min(n,len(codes)-1)])\n')
                result=subprocess.run(['bash',str(root/'health-check.sh')],cwd=root,env={**os.environ,'PATH':str(root/'bin')+':'+os.environ['PATH']},capture_output=True,text=True,timeout=15)
                self.assertEqual(result.returncode,expected,result.stdout+result.stderr)
                actual=int((root/'probe-count').read_text())
                if calls is None:self.assertTrue(1 <= actual <= 40)
                else:self.assertEqual(actual,calls)


@unittest.skipUnless(os.geteuid()==0, 'Actual private UID0/UID1000 fixture requires root; semantic/shell tests run unprivileged')
class NativePrivateTlsTests(unittest.TestCase):
    @contextlib.contextmanager
    def fixture(self):
        with tempfile.TemporaryDirectory(prefix='darshan-health-tls-') as name:
            root=Path(name);(root/'media').mkdir();(root/'host').mkdir()
            cert,key=root/'cert.pem',root/'key.pem'
            subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',str(key),'-out',str(cert),'-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            values={'code':503,'body':json.dumps(payload(True)).encode(),'requests':0}
            secret='synthetic-control-only-'+('x'*32)
            for file,data,uid in [(root/'media/control-secret',secret.encode(),1000),(root/'media/authority.json',json.dumps(AUTHORITY).encode(),1000),(root/'host'/(MANAGED+'.pin'),json.dumps(PIN).encode(),0),(root/'host/site-ca.crt',cert.read_bytes(),0)]:
                file.write_bytes(data);file.chmod(0o600);os.chown(file,uid,-1)
            class Handler(http.server.BaseHTTPRequestHandler):
                def log_message(self,*_args):pass
                def do_GET(self):
                    values['requests']+=1
                    code=values['code'] if self.path=='/internal/health' and self.headers.get('x-darshan-media-secret')==secret else 403
                    self.send_response(code);self.end_headers();self.wfile.write(values['body'])
            server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
            context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(cert,key);server.socket=context.wrap_socket(server.socket,server_side=True)
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            try:yield root,{'private_root':str(root),'control_url':'https://localhost:'+str(server.server_port)},values
            finally:server.shutdown();server.server_close();thread.join()

    def test_actual_tls_private_inputs_and_starting_then_ready(self):
        with self.fixture() as (_root,metadata,values):
            self.assertEqual(health.check(metadata,MANAGED,time.monotonic()+3),75)
            values.update(code=200,body=json.dumps(payload()).encode())
            self.assertEqual(health.check(metadata,MANAGED,time.monotonic()+3),0)
            self.assertEqual(values['requests'],2)

    def test_actual_tls_bad_hostname_http_error_malformed_oversized_and_pin_fail_closed(self):
        with self.fixture() as (root,metadata,values):
            bad={**metadata,'control_url':metadata['control_url'].replace('localhost','127.0.0.1')}
            with self.assertRaises(ssl.SSLCertVerificationError):health.check(bad,MANAGED,time.monotonic()+3)
            for code,body in [(500,json.dumps(payload(True)).encode()),(503,b'not-json'),(503,b' '*8200),(503,json.dumps({**payload(True),'managed_instance_id':NODE}).encode()),(503,json.dumps({**payload(True),'isolation_complete':True}).encode())]:
                values.update(code=code,body=body)
                with self.subTest(code=code,body=body[:40]), self.assertRaises(Exception):health.check(metadata,MANAGED,time.monotonic()+3)
            pin=root/'host'/(MANAGED+'.pin');pin.chmod(0o644);count=values['requests']
            with self.assertRaisesRegex(health.module.WitnessError,'PRIVATE_FILE_REJECTED'):health.check(metadata,MANAGED,time.monotonic()+3)
            self.assertEqual(values['requests'],count)


if __name__=='__main__':unittest.main()

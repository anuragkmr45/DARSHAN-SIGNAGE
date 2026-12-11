#!/usr/bin/env python3
"""Actual cached network-none Valkey fixture; no target/recovery qualification."""
import base64
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from unittest.mock import patch

HERE=Path(__file__).resolve().parent;ROOT=HERE.parent.parent
OUTPUT=ROOT/'outputs/unified-deployment-20261211/recovery-native'
HELPER=HERE/'reset-application-valkey.py'


def load(path,name):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module);return module


class InputAdmission(unittest.TestCase):
    def test_bounds_approval_scope_hash_and_duplicate_json_refused_before_restore_network(self):
        module=load(HELPER,'cache_snapshot_inputs')
        with tempfile.TemporaryDirectory() as dirname:
            root=Path(dirname);root.chmod(0o700)
            ca=root/'ca';ca.write_bytes(b'public fixture CA');ca.chmod(0o600)
            url=root/'url';url.write_text('rediss://default:fixture-secret@localhost:6379/0');url.chmod(0o600)
            contract={'reset_approved':True,'restore_approved':True,'expected_host':'localhost','expected_ip':'127.0.0.1',
                'expected_port':6379,'approved_db_index':0,'ca_file':str(ca),'ca_sha256':hashlib.sha256(ca.read_bytes()).hexdigest(),
                'site':'owned-cache-fixture','engine_image_id':'sha256:'+'a'*64,'max_keys':64,'max_payload_bytes':1048576}
            path=root/'contract';snapshot=root/'snapshot';snapshot.write_bytes(b'{}');snapshot.chmod(0o600)
            for field,value in [('max_keys',None),('max_payload_bytes',None),('max_keys',True),('site',''),('engine_image_id','unapproved')]:
                changed={**contract,field:value};path.write_text(json.dumps(changed));path.chmod(0o600)
                with patch.object(module.socket,'create_connection',side_effect=AssertionError('no network before admission')):
                    with self.assertRaises(module.CacheResetRefused):module.snapshot_application_cache(path,url,root/'new')
            path.write_text(json.dumps(contract));path.chmod(0o600)
            with patch.object(module.socket,'create_connection',side_effect=AssertionError('no network before digest admission')):
                with self.assertRaisesRegex(module.CacheResetRefused,'SHA256_MISMATCH'):
                    module.restore_application_cache(path,url,snapshot,'0'*64)
                snapshot.write_bytes(b'{"snapshot_version":1,"snapshot_version":1}')
                with self.assertRaisesRegex(module.CacheResetRefused,'DUPLICATE'):
                    module.restore_application_cache(path,url,snapshot,hashlib.sha256(snapshot.read_bytes()).hexdigest())
                path.write_text(json.dumps({**contract,'restore_approved':False}))
                with self.assertRaisesRegex(module.CacheResetRefused,'EXPLICIT_CACHE_RESTORE_APPROVAL'):
                    module.restore_application_cache(path,url,snapshot,'0'*64)


class ActualSnapshotRestore(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tls=tempfile.TemporaryDirectory(prefix='cache-snapshot-EPHEMERAL-TLS-',dir='/dev/shm')
        tls=Path(cls.tls.name);tls.chmod(0o700)
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(tls/'server.key'),
            '-out',str(tls/'server.crt'),'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost',
            '-addext','basicConstraints=critical,CA:TRUE'],capture_output=True,check=True)
        (tls/'server.key').chmod(0o600);(tls/'ca.crt').write_bytes((tls/'server.crt').read_bytes())
        cls.module=load(HERE/'reset-valkey.test.py','owned_cache_snapshot_fixture');cls.module.TLS=tls;cls.module.OUTPUT=OUTPUT
        # Prevent implicit downloads even if an expected cached image disappears.
        original=cls.module.command
        def cached(args,*a,**kw):
            if args[:2]==['docker','run']:args=[*args[:2],'--pull=never',*args[2:]]
            return original(args,*a,**kw)
        cls.module.command=cached;cls.fixture=cls.module.ActualTLSReset
        cls.result={'status':'FAIL','run':cls.module.RUN,'scope':'Actual scoped native Valkey snapshot/restore fixture only',
            'helper_sha256':hashlib.sha256(HELPER.read_bytes()).hexdigest(),'target_actions':'NOT RUN',
            'approved_recovery_qualification':'NOT CLAIMED'}
        try:
            cls.fixture.setUpClass();observed=cls.fixture.inspect()
            cls.approved={**cls.fixture.approved,'restore_approved':True,'site':'owned-cache-fixture',
                'engine_image_id':observed['Image'],'max_keys':64,'max_payload_bytes':1048576}
            cls.fixture.cli(1,'SET','owned-unrelated-snapshot-sentinel','unrelated-index-retained')
        except BaseException:
            cls.tls.cleanup();raise

    @classmethod
    def tearDownClass(cls):
        try:
            assert cls.fixture.cli(1,'GET','owned-unrelated-snapshot-sentinel').stdout.strip()=='unrelated-index-retained'
            cls.result['unrelated_database_index_sentinel_preserved']='PASS'
        finally:
            # Only files generated under this exact fixture's private directory.
            if cls.fixture.private:
                for p in cls.fixture.private.glob('*.snapshot.json'):p.unlink()
            cls.fixture.tearDownClass();cls.tls.cleanup()
            cls.result['exact_owned_container_cleanup']='PASS'

    @classmethod
    def run_code(cls,source,check=True):
        cls.fixture.write_contract(cls.approved)
        code="import json,runpy; m=runpy.run_path('/helper/reset.py'); "+source
        return cls.module.command(['docker','run','--rm','--label',cls.module.LABEL+'='+cls.module.RUN,
            '--network','container:'+cls.fixture.container,'--user',str(os.geteuid())+':'+str(os.getegid()),
            '--memory','128m','--memory-swap','128m','--pids-limit','64','--read-only',
            '--mount','type=bind,src='+str(cls.fixture.private)+',dst=/fixture',
            '--mount','type=bind,src='+str(HELPER)+',dst=/helper/reset.py,readonly',
            '--entrypoint','python3',cls.module.IMAGE,'-c',code],check=check)

    @classmethod
    def call(cls,name,filename=None,digest=None,check=True):
        arguments=["'/fixture/contract.json'","'/fixture/url'"]
        if filename is not None:arguments.append(repr('/fixture/'+filename))
        if digest is not None:arguments.append(repr(digest))
        result=cls.run_code('print(json.dumps(m['+repr(name)+']('+','.join(arguments)+')))',check=check)
        return json.loads(result.stdout) if result.returncode==0 else result

    def setUp(self):
        self.call('reset_application_cache')
        self.prefix=uuid.uuid4().hex

    def seed(self):
        source=r'''c=m['_connected'](m['validate_inputs']('/fixture/contract.json','/fixture/url'))
try:
 c.binary_command('SET',b'binary:\x00\xff',b'value:\x00\xff',maximum=128)
 c.binary_command('HSET','hash','field-z','v-z','field-a','v-a',maximum=128)
 c.binary_command('SADD','set','z','a','m',maximum=128)
 c.binary_command('RPUSH','list','first','second',maximum=128)
 c.binary_command('ZADD','zset','1.25','low','2.5','high',maximum=128)
 c.binary_command('XADD','stream','1-0','field','value',maximum=128)
 c.binary_command('XGROUP','CREATE','stream','owned-group','0',maximum=128)
 c.binary_command('XREADGROUP','GROUP','owned-group','owned-consumer','STREAMS','stream','>',maximum=1024)
 c.binary_command('SET','live-ttl','keep-absolute-expiry','PX',60000,maximum=128)
 c.binary_command('SET','short-ttl','naturally-expires','PX',2500,maximum=128)
 print(json.dumps(m['snapshot_application_cache']('/fixture/contract.json','/fixture/url',SNAPSHOT)))
finally:c.close()
'''.replace('SNAPSHOT',repr('/fixture/'+self.prefix+'.before.snapshot.json'))
        return json.loads(self.run_code(source).stdout)

    def test_native_snapshot_failed_current_retention_restore_all_types_expiry_and_exact_partial_retry(self):
        original=self.seed();before=self.prefix+'.before.snapshot.json'
        self.assertEqual(original['key_count'],8)
        raw=(self.fixture.private/before).read_bytes();self.assertEqual(hashlib.sha256(raw).hexdigest(),original['snapshot_sha256'])
        self.assertEqual((self.fixture.private/before).stat().st_mode&0o777,0o600)
        self.call('reset_application_cache');self.fixture.cli(0,'SET','failed-current-key','retained-failed-current')
        failed=self.call('snapshot_application_cache',self.prefix+'.failed.snapshot.json')
        self.assertEqual(failed['key_count'],1)
        self.call('reset_application_cache');time.sleep(3)
        restored=self.call('restore_application_cache',before,original['snapshot_sha256'])
        self.assertTrue(restored['logical_contents_verified']);self.assertTrue(restored['absolute_expiry_verified'])
        self.assertEqual(restored['expired_omitted'],1);self.assertEqual(restored['verified_active_keys'],7)
        self.assertEqual(self.fixture.cli(0,'EXISTS','short-ttl').stdout.strip(),'0')
        again=self.call('restore_application_cache',before,original['snapshot_sha256'])
        self.assertEqual(again['restored_keys'],0)
        # Current DUMP serialization may vary for unordered structures. Native
        # logical binary values and absolute expiries must still be identical.
        after_name=self.prefix+'.restored.snapshot.json';self.call('snapshot_application_cache',after_name)
        after=json.loads((self.fixture.private/after_name).read_bytes());old=json.loads(raw)
        normalize=lambda rows:{v['key_b64']:{k:x for k,x in v.items() if k!='dump_b64'} for v in rows}
        expected=[row for row in old['entries'] if base64.b64decode(row['key_b64'])!=b'short-ttl']
        self.assertEqual(normalize(expected),normalize(after['entries']))
        # Retain one exact native partial key and prove interrupted restore can
        # complete without replacing it or altering the unrelated index.
        self.call('reset_application_cache')
        code="import base64; s=json.load(open('/fixture/"+before+"')); r=next(x for x in s['entries'] if x['expires_at_ms']==-1); c=m['_connected'](m['validate_inputs']('/fixture/contract.json','/fixture/url')); c.binary_command('RESTORE',base64.b64decode(r['key_b64']),0,base64.b64decode(r['dump_b64']),'ABSTTL',maximum=128); c.close(); print('{}')"
        self.run_code(code)
        partial=self.call('restore_application_cache',before,original['snapshot_sha256'])
        self.assertEqual(partial['restored_keys'],6)
        self.result.update(native_binary_and_six_types='PASS',stream_consumer_group_pending_state='PASS',
            absolute_expiries_and_expired_omission='PASS',failed_current_index_snapshot_retained='PASS',
            exact_partial_and_complete_idempotence='PASS')

    def test_conflicting_unexpected_keys_wrong_scope_tamper_bounds_and_output_reuse_refused(self):
        self.fixture.cli(0,'SET','owned-a','original-a');self.fixture.cli(0,'SET','owned-b','original-b')
        name=self.prefix+'.before.snapshot.json';receipt=self.call('snapshot_application_cache',name)
        duplicate=self.call('snapshot_application_cache',name,check=False)
        self.assertNotEqual(duplicate.returncode,0);self.assertIn('CACHE_SNAPSHOT_OUTPUT_ALREADY_EXISTS',duplicate.stderr)
        self.call('reset_application_cache');self.fixture.cli(0,'SET','unexpected-key','must-survive-refusal')
        rejected=self.call('restore_application_cache',name,receipt['snapshot_sha256'],check=False)
        self.assertIn('CACHE_TARGET_UNEXPECTED_KEY',rejected.stderr)
        self.assertEqual(self.fixture.cli(0,'GET','unexpected-key').stdout.strip(),'must-survive-refusal')
        self.assertEqual(self.fixture.cli(0,'DBSIZE').stdout.strip(),'1')
        self.call('reset_application_cache');self.fixture.cli(0,'SET','owned-a','conflicting-value')
        rejected=self.call('restore_application_cache',name,receipt['snapshot_sha256'],check=False)
        self.assertIn('CACHE_TARGET_CONFLICT',rejected.stderr)
        self.assertEqual(self.fixture.cli(0,'GET','owned-a').stdout.strip(),'conflicting-value')
        self.assertEqual(self.fixture.cli(0,'EXISTS','owned-b').stdout.strip(),'0')
        self.call('reset_application_cache');self.fixture.cli(0,'SET','owned-a','original-a','PX','60000')
        rejected=self.call('restore_application_cache',name,receipt['snapshot_sha256'],check=False)
        self.assertIn('CACHE_TARGET_CONFLICT',rejected.stderr)
        self.assertEqual(self.fixture.cli(0,'DBSIZE').stdout.strip(),'1')
        digest_rejected=self.call('restore_application_cache',name,'0'*64,check=False)
        self.assertIn('CACHE_SNAPSHOT_SHA256_MISMATCH',digest_rejected.stderr)
        # Bounds are explicitly synthetic fixture approval, never site defaults.
        original=self.approved
        try:
            type(self).approved={**original,'max_keys':1};self.fixture.cli(0,'SET','owned-b','second-key')
            rejected=self.call('snapshot_application_cache',self.prefix+'.maxkeys.snapshot.json',check=False)
            self.assertIn('CACHE_SNAPSHOT_MAX_KEYS_EXCEEDED',rejected.stderr)
            type(self).approved={**original,'max_payload_bytes':1}
            rejected=self.call('snapshot_application_cache',self.prefix+'.maxbytes.snapshot.json',check=False)
            self.assertIn('CACHE_SNAPSHOT_MAX_PAYLOAD_EXCEEDED',rejected.stderr)
            type(self).approved={**original,'site':'other-site'}
            rejected=self.call('restore_application_cache',name,receipt['snapshot_sha256'],check=False)
            self.assertIn('CACHE_SNAPSHOT_SITE_ENGINE_OR_SCOPE_MISMATCH',rejected.stderr)
        finally:type(self).approved=original
        self.result.update(conflicting_and_unexpected_keys_zero_write_refusal='PASS',
            absolute_expiry_conflict_refused='PASS',pinned_digest_scope_bounds_and_no_overwrite='PASS')


if __name__=='__main__':
    sys.dont_write_bytecode=True;OUTPUT.mkdir(parents=True,exist_ok=True)
    result=unittest.TextTestRunner(verbosity=2).run(unittest.TestSuite([
        unittest.defaultTestLoader.loadTestsFromTestCase(InputAdmission),
        unittest.defaultTestLoader.loadTestsFromTestCase(ActualSnapshotRestore)]))
    value=getattr(ActualSnapshotRestore,'result',{'status':'FAIL'})
    value.update(status='PASS' if result.wasSuccessful() else 'FAIL',tests_run=result.testsRun,
        completed_utc=datetime.datetime.now(datetime.timezone.utc).isoformat())
    run=value.get('run','native-cache-snapshot-'+uuid.uuid4().hex)
    (OUTPUT/(run+'-snapshot-result.json')).write_text(json.dumps(value,indent=2)+'\n')
    if hasattr(ActualSnapshotRestore,'module'):
        (OUTPUT/(run+'-snapshot-commands.json')).write_text(json.dumps(ActualSnapshotRestore.module.EVENTS,indent=2)+'\n')
    print(json.dumps(value,indent=2));raise SystemExit(0 if result.wasSuccessful() else 1)

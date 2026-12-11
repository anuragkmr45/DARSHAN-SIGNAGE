"""Ephemeral-key protocol fixtures only; no actual restore/production approval."""
from copy import deepcopy
import base64
import contextlib
import datetime
import hashlib
import json
import io
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from deployment.discovery.tests.test_database_fingerprint import sample
from deployment.recovery.crypto import canonical_hash, signing_bytes, parse, EvidenceRefused
from deployment.recovery.evidence import prepare_unsigned_evidence, verify_evidence, STEPS, BUCKETS

NOW=datetime.datetime(2026,12,11,12,tzinfo=datetime.timezone.utc)


def encoded(value):
    return json.dumps(value,separators=(',',':')).encode()


@unittest.skipUnless(shutil.which('openssl'),'openssl is an offline prerequisite')
class SidecarEvidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keys=tempfile.TemporaryDirectory(prefix='sidecar-EPHEMERAL-PROTOCOL-keys-')
        cls.pairs=[]
        for name in ('release','recovery','optional-observer'):
            private=Path(cls.keys.name)/(name+'.private.pem'); public=Path(cls.keys.name)/(name+'.public.pem')
            subprocess.run(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',str(private)],check=True,capture_output=True)
            subprocess.run(['openssl','pkey','-in',str(private),'-pubout','-out',str(public)],check=True,capture_output=True)
            private.chmod(0o600); public.chmod(0o644)
            der=subprocess.run(['openssl','pkey','-pubin','-in',str(public),'-outform','DER'],check=True,capture_output=True).stdout
            cls.pairs.append((private,public,hashlib.sha256(der).hexdigest()))

    @classmethod
    def tearDownClass(cls): cls.keys.cleanup()

    def sign(self,value,key=1):
        raw=subprocess.run(['openssl','dgst','-sha256','-sign',str(self.pairs[key][0])],input=signing_bytes(value),check=True,capture_output=True).stdout
        return {**deepcopy(value),'attestation_algorithm':'RSA-SHA256','attestation_signature':base64.b64encode(raw).decode()}

    def write(self,path,data):
        path.parent.mkdir(parents=True,exist_ok=True); path.write_bytes(data); path.chmod(0o600)

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='sidecar-PROTOCOL-FIXTURE-NOT-RESTORED-'); self.addCleanup(self.temp.cleanup)
        root=Path(self.temp.name); self.artifact=root/'artifacts'; self.backup=root/'backup';self.artifact.mkdir();self.backup.mkdir()
        self.context={'site':'site-a','environment':'qa','operation':'update','data_mode':'keep-data','release':'release-02','descriptor_sha256':'d'*64}
        self.policy={'policy_version':1,'backup_mode':'EXTERNAL_SIDECAR',**self.context,
            'valid_from':'2026-01-01T00:00:00Z','valid_until':'2027-01-01T00:00:00Z',
            'interval_hours':24,'retention_days':30,'max_evidence_age_seconds':86400,'max_rpo_seconds':86400,'max_rto_seconds':300,
            'off_host_required':False,'source':{'kind':'LOCAL_SIDECAR','location':'/var/lib/darshan/backups/site-a','host_id':'1'*64,
                'database':{'name':'darshan','owner':'postgres','oid':123}},
            'recovery_authority_sha256':self.pairs[1][2],'approved_collector_sha256':'a'*64,
            'approved_targets':[{'id':'isolated-fixture-01','host_id':'2'*64,'postgres_image_id':'sha256:'+'7'*64,'object_image_id':'sha256:'+'8'*64}],
            'production_container_ids':['6'*64],'cache_jobs_required':False}
        metadata=('BACKUP_FORMAT=DARSHAN_SIMPLE_BACKUP_V1\nBACKUP_DATE=2026-12-11\nCREATED_AT_UTC=2026-12-11T10:00:00Z\n'
                  'POSTGRES_DATABASE=darshan\nPOSTGRES_HOST=postgres\nMINIO_ENDPOINT=http://minio:9000\nRETENTION_DAYS=30\n'
                  'BACKUP_SCHEDULE_TIME=00:00\nBACKUP_SCHEDULE_TIMEZONE=Asia/Kolkata\n')
        # Synthetic bytes deliberately are NOT a claim that a real dump restored.
        files={'postgres.dump':b'PGDMP protocol-fixture-only','metadata.env':metadata.encode(),'minio-buckets.txt':('\n'.join(sorted(BUCKETS))+'\n').encode(),
               'minio/media-source/asset.dat':b'owned protocol fixture content'}
        for name,raw in files.items():self.write(self.backup/name,raw)
        for bucket in BUCKETS:(self.backup/'minio'/bucket).mkdir(exist_ok=True)
        self.manifest=''.join(hashlib.sha256(raw).hexdigest()+'  '+name+'\n' for name,raw in sorted(files.items())).encode()
        self.write(self.backup/'SHA256SUMS',self.manifest)
        source=sample(); restored=sample();restored['database'].update(name='recovery_test',oid=456)
        objects=[{'bucket':'media-source','key':'asset.dat','bytes':len(files['minio/media-source/asset.dat']),
                  'sha256':hashlib.sha256(files['minio/media-source/asset.dat']).hexdigest()}]
        self.observations={'source_database':source,'restored_database':restored,
            'source_objects':{'buckets':sorted(BUCKETS),'objects':objects},
            'restored_objects':{'buckets':sorted(BUCKETS),'objects':deepcopy(objects)},
            'target_before':{'database_user_tables':0,'object_count':0},
            'target_runtime':[{'role':role,'host_id':'2'*64,'id':identifier*64,'image_id':'sha256:'+image*64,'network_mode':'none','published_ports':[],
                               'mounts':[{'Type':'tmpfs','Destination':'/data','RW':True}],'owned_run_id':'fixture-run-01'}
                              for role,identifier,image in [('postgres','5','7'),('object','4','8')]],
            'command_receipts':[{'step':step,'exit_code':0,'started_at':f'2026-12-11T11:00:{index:02}Z','completed_at':f'2026-12-11T11:00:{index+1:02}Z',
                'tool_sha256':'a'*64,'stdout_sha256':'b'*64,'stderr_sha256':'c'*64} for index,step in enumerate(STEPS)],
            'application_checks':{'unfinished_backups':0,'unfinished_uploads':0,'object_database_consistent':True}}
        self.receipt={'receipt_version':1,'receipt_type':'ACTUAL_ISOLATED_RESTORE','execution_class':'NATIVE','collector_sha256':'a'*64,
            'policy_sha256':'','run_id':'fixture-run-01','backup_set_id':'backup-2026-12-11','source_location':self.policy['source']['location'],
            'target_id':'isolated-fixture-01','started_at':'2026-12-11T11:00:00Z','completed_at':'2026-12-11T11:01:00Z',
            'recovery_point_at':'2026-12-11T10:00:00Z','elapsed_milliseconds':60000,
            'restored_database':{'name':'recovery_test','owner':'postgres','oid':456},'artifacts':[]}
        self.seal()

    def seal(self,observer=1):
        self.policy_hash=canonical_hash(self.policy); self.signed_policy=self.sign(self.policy,0)
        self.receipt['policy_sha256']=self.policy_hash; self.receipt['artifacts']=[]
        outputs={'VERIFY_SOURCE_MANIFEST':self.manifest,'VERIFY_TARGET_ISOLATION':encoded(self.observations['target_runtime']),
            'OBSERVE_DATABASE':encoded(self.observations['restored_database']),'OBSERVE_OBJECTS':encoded(self.observations['restored_objects']),
            'CHECK_APPLICATION':encoded(self.observations['application_checks'])}
        if 'cache_jobs' in self.observations:outputs['RESTORE_OR_RECONSTRUCT_CACHE_JOBS']=encoded(self.observations['cache_jobs'])
        for command in self.observations['command_receipts']:
            if command['step'] in outputs:command['stdout_sha256']=hashlib.sha256(outputs[command['step']]).hexdigest()
        for role,data in [('backup_manifest',self.manifest),*[(role,encoded(value)) for role,value in self.observations.items()]]:
            name=role+'.json' if role!='backup_manifest' else 'backup-SHA256SUMS'
            self.write(self.artifact/name,data)
            self.receipt['artifacts'].append({'role':role,'path':name,'sha256':hashlib.sha256(data).hexdigest(),'bytes':len(data)})
        self.write(self.artifact/'restore-receipt.json',encoded(self.sign(self.receipt,observer)))
        self.arguments={'policy_document':self.signed_policy,'artifact_root':self.artifact,'backup_root':self.backup,
            'release_key':self.pairs[0][1],'release_pin':self.pairs[0][2],'expected_policy_sha256':self.policy_hash,
            'recovery_key':self.pairs[1][1],'now':NOW,'expected_context':deepcopy(self.context)}
        if observer!=1:self.arguments['observer_key']=self.pairs[observer][1]

    def prepare(self): return prepare_unsigned_evidence(**self.arguments)
    def verify(self,unsigned): return verify_evidence(self.sign(unsigned),**self.arguments)

    def test_protocol_fixture_recomputes_raw_inputs_and_default_existing_recovery_authority(self):
        result=self.prepare();self.assertEqual(result['status'],'READY_FOR_INDEPENDENT_SIGNATURE',result)
        unsigned=result['unsigned_evidence'];self.assertEqual(unsigned['source_protection'],'LOCAL_SIDECAR')
        self.assertNotIn('off_host_uri',unsigned)
        self.assertEqual(self.verify(unsigned)['status'],'PASS')
        self.assertFalse(self.verify(unsigned)['runtime_actions_enabled'])

    def test_typed_signed_pass_summary_is_not_restore_evidence(self):
        summary={'evidence_version':3,'restore_verified':True,'status':'PASS','site_name':'site-a'}
        result=verify_evidence(self.sign(summary),**self.arguments)
        self.assertEqual(result['status'],'BLOCKED')
        self.assertIn('DOES_NOT_MATCH_ACTUAL_RECEIPTS',result['reason'])
        (self.artifact/'restore-receipt.json').unlink()
        self.assertEqual(self.prepare()['status'],'BLOCKED')

    def test_policy_and_recovery_signature_tamper_unknown_authority_and_missing_approval_block(self):
        valid=self.prepare()['unsigned_evidence']
        altered=self.sign(valid);altered['site_name']='another-site'
        self.assertEqual(verify_evidence(altered,**self.arguments)['status'],'BLOCKED')
        self.assertEqual(verify_evidence(self.sign(valid,0),**self.arguments)['status'],'BLOCKED')
        for change in [{'release_pin':'0'*64},{'recovery_key':None},{'expected_policy_sha256':'0'*64}]:
            self.assertEqual(prepare_unsigned_evidence(**{**self.arguments,**change})['status'],'BLOCKED')
        bad=deepcopy(self.signed_policy);bad['environment']='production'
        self.assertEqual(prepare_unsigned_evidence(**{**self.arguments,'policy_document':bad})['status'],'BLOCKED')

    def test_site_environment_operation_data_mode_and_descriptor_are_external_bindings(self):
        for field,value in [('site','site-b'),('environment','production'),('operation','reset'),('data_mode','full-recovery'),('descriptor_sha256','e'*64)]:
            context=deepcopy(self.context);context[field]=value
            with self.subTest(field=field):
                result=prepare_unsigned_evidence(**{**self.arguments,'expected_context':context})
                self.assertEqual(result['reason'],'RECOVERY_SITE_ENVIRONMENT_OPERATION_CONTEXT_MISMATCH')

    def test_local_backup_never_satisfies_off_host_policy(self):
        self.policy['off_host_required']=True;self.seal()
        result=self.prepare();self.assertEqual(result['status'],'BLOCKED')
        self.assertEqual(result['reason'],'LOCAL_BACKUP_IS_NOT_OFF_HOST_PROTECTION')

    def test_backup_tamper_and_omitted_source_objects_block_even_with_signed_receipts(self):
        self.write(self.backup/'postgres.dump',b'tampered')
        self.assertEqual(self.prepare()['reason'],'SIDECAR_BACKUP_PAYLOAD_TAMPERED')
        self.write(self.backup/'postgres.dump',b'PGDMP protocol-fixture-only')
        self.observations['source_objects']['objects']=[];self.observations['restored_objects']['objects']=[];self.seal()
        self.assertEqual(self.prepare()['reason'],'SOURCE_OBJECT_INVENTORY_INCOMPLETE')

    def test_schema_ledger_and_object_content_mismatch_block(self):
        cases=[('restored_database',lambda v:v['schema'][0]['definition'].update(kind='changed')),
               ('restored_database',lambda v:v['ledger'][0].update(checksum_sha256='e'*64)),
               ('restored_objects',lambda v:v['objects'][0].update(sha256='e'*64))]
        for role,mutation in cases:
            original=deepcopy(self.observations[role]);mutation(self.observations[role]);self.seal()
            with self.subTest(role=role):self.assertEqual(self.prepare()['status'],'BLOCKED')
            self.observations[role]=original

    def test_stale_receipt_actual_elapsed_time_and_rpo_limits_block(self):
        self.assertEqual(prepare_unsigned_evidence(**{**self.arguments,'now':NOW+datetime.timedelta(days=2)})['status'],'BLOCKED')
        self.receipt['elapsed_milliseconds']=1;self.seal()
        self.assertEqual(self.prepare()['reason'],'ACTUAL_RESTORE_RPO_RTO_NOT_SATISFIED')
        self.receipt['elapsed_milliseconds']=60000;self.policy['max_rpo_seconds']=1;self.seal()
        self.assertEqual(self.prepare()['reason'],'ACTUAL_RESTORE_RPO_RTO_NOT_SATISFIED')

    def test_nonempty_unowned_or_persistent_target_is_never_isolated(self):
        self.observations['target_before']['database_user_tables']=1;self.seal()
        self.assertEqual(self.prepare()['reason'],'RESTORE_TARGET_WAS_NOT_EMPTY')
        self.observations['target_before']['database_user_tables']=0
        self.observations['target_runtime'][0]['mounts']=[{'Type':'volume','Name':'production-data','Destination':'/data','RW':True}];self.seal()
        self.assertEqual(self.prepare()['reason'],'TARGET_PERSISTENT_OR_PRODUCTION_STORAGE_REFUSED')

    def test_full_recovery_requires_mode_specific_cache_job_receipts(self):
        self.context.update(operation='recover',data_mode='full-recovery');self.policy.update(self.context)
        self.policy['cache_jobs_required']=True;self.seal()
        self.assertEqual(self.prepare()['reason'],'COMPLETE_MODE_SPECIFIC_RESTORE_ARTIFACTS_REQUIRED')
        self.observations['cache_jobs']={'method':'QUALIFIED_RECONSTRUCTION','native_verifier_sha256':'a'*64,
            'pending_jobs_reconciled':True,'cache_restored_or_reconstructed':True,'fresh_guarded_media_required':True}
        self.observations['command_receipts'].append({**self.observations['command_receipts'][0],'step':'RESTORE_OR_RECONSTRUCT_CACHE_JOBS',
            'started_at':'2026-12-11T11:00:07Z','completed_at':'2026-12-11T11:00:08Z'})
        self.seal();self.assertEqual(self.prepare()['status'],'READY_FOR_INDEPENDENT_SIGNATURE')

    def test_distinct_observer_is_required_only_by_explicit_signed_policy(self):
        self.policy['independent_observer_required']=True;self.seal()
        self.assertEqual(self.prepare()['reason'],'SIGNED_POLICY_REQUIRES_DISTINCT_RESTORE_OBSERVER')
        self.policy['observer_authority_sha256']=self.pairs[2][2];self.seal(observer=2)
        self.assertEqual(self.prepare()['status'],'READY_FOR_INDEPENDENT_SIGNATURE')

    def test_release_signer_cannot_approve_its_own_restore_or_traversing_target_mount(self):
        self.policy['recovery_authority_sha256']=self.pairs[0][2];self.seal(observer=0)
        self.assertEqual(self.prepare()['reason'],'RECOVERY_AUTHORITY_MUST_BE_INDEPENDENT_OF_RELEASE')
        self.policy['recovery_authority_sha256']=self.pairs[1][2]
        self.observations['target_runtime'][0]['mounts']=[{'Type':'bind','Destination':'/input/../../production','RW':False}]
        self.seal()
        self.assertEqual(self.prepare()['reason'],'CANONICAL_TARGET_MOUNT_DESTINATION_REQUIRED')

    def test_observed_target_host_and_restored_database_compatibility_are_bound(self):
        self.observations['target_runtime'][0]['host_id']='1'*64;self.seal()
        self.assertEqual(self.prepare()['reason'],'TARGET_IS_NOT_APPROVED_ISOLATED_RUNTIME')
        self.observations['target_runtime'][0]['host_id']='2'*64
        for field,value in [('encoding','LATIN1'),('collation','POSIX'),('ctype','POSIX'),('locale_provider','i'),
                            ('server_version_num',150016),('server_version','15.16')]:
            original=self.observations['restored_database']['database'][field]
            self.observations['restored_database']['database'][field]=value;self.seal()
            with self.subTest(field=field):
                self.assertEqual(self.prepare()['reason'],'RESTORED_DATABASE_OWNER_LOCALE_OR_ENGINE_INCOMPATIBLE')
            self.observations['restored_database']['database'][field]=original

    def test_unsigned_extra_artifacts_duplicate_json_and_unapproved_typed_native_status_block(self):
        self.write(self.artifact/'extra.json',b'{}');self.assertEqual(self.prepare()['reason'],'RECOVERY_ARTIFACT_CLOSURE_MISMATCH')
        (self.artifact/'extra.json').unlink()
        self.receipt['execution_class']='SIMULATED';self.seal()
        self.assertEqual(self.prepare()['reason'],'APPROVED_NATIVE_RESTORE_OBSERVER_REQUIRED')
        with self.assertRaises(EvidenceRefused):parse(b'{"restore_verified":false,"restore_verified":true}')

    def test_durable_empty_buckets_cannot_disappear_from_restored_observation(self):
        self.observations['restored_objects']['buckets'].remove('logs-audit');self.seal()
        self.assertEqual(self.prepare()['reason'],'COMPLETE_DURABLE_RESTORED_BUCKET_SET_REQUIRED')

    def test_loopback_offhost_aliases_and_unqualified_remote_copy_stay_blocked(self):
        self.policy['source']['kind']='OFF_HOST_COPY';self.policy['off_host_required']=True
        for location in ('https://127.0.0.2/backups/site-a','https://[::ffff:127.0.0.1]/site-a',
                         'https://0.0.0.0/site-a','https://localhost./site-a','https://127.1/site-a'):
            self.policy['source']['location']=location;self.receipt['source_location']=location;self.seal()
            with self.subTest(location=location):self.assertEqual(self.prepare()['reason'],'INDEPENDENT_OFF_HOST_LOCATION_REQUIRED')
        self.policy['source']['location']='https://recovery.example.test/site-a';self.seal()
        self.assertEqual(self.prepare()['reason'],'SIDECAR_OFF_HOST_RETRIEVAL_ADAPTER_NOT_QUALIFIED')

    def test_causal_order_and_observation_stdout_artifact_binding(self):
        self.observations['command_receipts'][4]['started_at']='2026-12-11T11:00:00Z';self.seal()
        self.assertEqual(self.prepare()['reason'],'RESTORE_STEP_NOT_ACTUALLY_SUCCESSFUL')
        self.observations['command_receipts'][4]['started_at']='2026-12-11T11:00:04Z'
        self.seal()
        # Re-sign a native receipt with a wrong stdout binding; no helper can
        # manufacture a new observation digest from a typed success summary.
        self.observations['command_receipts'][4]['stdout_sha256']='e'*64
        raw=encoded(self.observations['command_receipts']);self.write(self.artifact/'command_receipts.json',raw)
        artifact=next(row for row in self.receipt['artifacts'] if row['role']=='command_receipts')
        artifact.update(bytes=len(raw),sha256=hashlib.sha256(raw).hexdigest())
        self.write(self.artifact/'restore-receipt.json',encoded(self.sign(self.receipt)))
        self.assertEqual(self.prepare()['reason'],'RESTORE_OBSERVATION_OUTPUT_NOT_BOUND_TO_ARTIFACT')

    def test_concrete_unsigned_producer_cli_uses_existing_authorities_and_never_overwrites(self):
        from deployment.recovery import producer
        root=Path(self.temp.name);policy_file=root/'policy.json';context_file=root/'context.json';output=root/'unsigned.json'
        self.write(policy_file,encoded(self.signed_policy));self.write(context_file,encoded(self.context))
        argv=['producer.py','--policy',str(policy_file),'--context',str(context_file),'--artifact-root',str(self.artifact),
            '--backup-root',str(self.backup),'--release-key',str(self.pairs[0][1]),'--release-pin',self.pairs[0][2],
            '--policy-sha256',self.policy_hash,'--recovery-key',str(self.pairs[1][1]),'--output',str(output)]
        def with_fixture_clock(*args,**kwargs):
            return prepare_unsigned_evidence(*args,**kwargs,now=NOW)
        messages=io.StringIO()
        with patch('sys.argv',argv),patch.object(producer,'prepare_unsigned_evidence',side_effect=with_fixture_clock),contextlib.redirect_stdout(messages):
            self.assertEqual(producer.main(),0)
            original=output.read_bytes()
            self.assertEqual(producer.main(),2)
        self.assertEqual(output.read_bytes(),original)
        self.assertEqual(output.stat().st_mode&0o777,0o600)
        unsigned=parse(original);self.assertNotIn('attestation_signature',unsigned)
        self.assertEqual(self.verify(unsigned)['status'],'PASS')
        self.assertIn('READY_FOR_INDEPENDENT_SIGNATURE',messages.getvalue())

    def test_concrete_producer_blocks_when_signed_policy_or_context_is_absent(self):
        from deployment.recovery import producer
        argv=['producer.py','--policy',str(Path(self.temp.name)/'missing-policy'),'--context',str(Path(self.temp.name)/'missing-context'),
            '--artifact-root',str(self.artifact),'--backup-root',str(self.backup),'--release-key',str(self.pairs[0][1]),
            '--release-pin',self.pairs[0][2],'--policy-sha256',self.policy_hash,'--recovery-key',str(self.pairs[1][1]),
            '--output',str(Path(self.temp.name)/'unsigned.json')]
        messages=io.StringIO()
        with patch('sys.argv',argv),contextlib.redirect_stdout(messages):self.assertEqual(producer.main(),2)
        self.assertIn('BLOCKED',messages.getvalue());self.assertFalse((Path(self.temp.name)/'unsigned.json').exists())


if __name__=='__main__':unittest.main()

"""Forward recovery admission and durable host effects; target effects injected."""
import copy
from contextlib import contextmanager
import json
import os
from pathlib import Path
import tempfile
import unittest
import types
import sys
import time
from unittest.mock import patch

from deployment.contract.site import ContractError, canonical_sha256
from deployment.recovery.forward import validate_strategy, validate_observation, validate_complete_fingerprint, require_objects_preserved
import deployment.linux as linux


class ForwardAdmission(unittest.TestCase):
    def setUp(self):
        self.descriptor={'site':'owned-fixture','environment':'qa','release':'new'}
        self.strategy={'schema_version':1,'strategy':'COMPLETE_VERIFIED_NEW_RELEASE','site':'owned-fixture','environment':'qa',
            'transaction_id':'owned-update','from_release':'old','to_release':'new','descriptor_sha256':canonical_sha256(self.descriptor),
            'execution_sha256':'1'*64,'migration_manifest_sha256':'2'*64,'schema_fingerprint_sha256':'3'*64,'complete_schema_sha256':'6'*64,
            'object_bounds':{'max_buckets':3,'max_objects':10,'max_payload_bytes':1024},'probe_deadline_ms':10000}
        self.database={'name':'application','oid':123,'owner':'app_owner'}
        self.observed={'status':'PASS','transaction_read_only':True,'postgres_tls':True,'migration_lock_acquired':True,
            'other_active_sessions':0,'database':self.database,'ledger_execution_states_verified':True,
            'deployment_run':{'release_id':'new','site_name':'owned-fixture','mode':'UPGRADE','status':'RUNNING','last_step':'MAINTENANCE_STARTED'},
            'migration_plan':{'ledgerPresent':True,'adoptionRequired':False,'pending':[],'unmanagedObjects':[],
                'applied':[{'migration_id':'0001.sql','checksum_sha256':'4'*64}],
                'manifestFingerprint':'2'*64,'databaseFingerprint':'3'*64},
            'objects':{'buckets':['empty','existing'],'objects':[{'bucket':'existing','key':'kept','bytes':1,'sha256':'5'*64}]}}
    def validate(self,value=None):
        return validate_strategy(value or self.strategy,descriptor=self.descriptor,transaction_id='owned-update',from_release='old',execution_sha256='1'*64)
    def test_exact_signed_context_and_positive_bounds(self):
        self.assertEqual(self.validate(),self.strategy)
        self.assertEqual(validate_observation(self.observed,self.strategy,self.database),self.observed)
    def test_wrong_binding_and_implicit_strategy_refused(self):
        for key in ('transaction_id','environment','to_release','from_release','descriptor_sha256','execution_sha256'):
            value=copy.deepcopy(self.strategy);value[key]='wrong'
            with self.subTest(key=key),self.assertRaises(ContractError):self.validate(value)
        for value in (dict(self.strategy,extra=True),dict(self.strategy,strategy='ROLLBACK_OLD_CODE'),dict(self.strategy,schema_version=True)):
            with self.assertRaises(ContractError):self.validate(value)
    def test_no_default_or_unbounded_object_budget(self):
        for bounds in ({},{'max_buckets':1,'max_objects':0,'max_payload_bytes':1},{'max_buckets':1,'max_objects':True,'max_payload_bytes':1}):
            with self.assertRaises(ContractError):self.validate(dict(self.strategy,object_bounds=bounds))
        for deadline in (None,0,True,2147483648):
            with self.assertRaises(ContractError):self.validate(dict(self.strategy,probe_deadline_ms=deadline))
    def test_pending_or_rewritten_or_unmanaged_ledger_is_not_forward_proof(self):
        for changes in ({'pending':['later.sql']},{'manifestFingerprint':'0'*64},{'databaseFingerprint':'0'*64},
                        {'ledgerPresent':False},{'adoptionRequired':True},{'unmanagedObjects':['foreign']},{'applied':[]}):
            value=copy.deepcopy(self.observed);value['migration_plan'].update(changes)
            with self.subTest(changes=changes),self.assertRaisesRegex(ContractError,'NOT_PROVEN_COMPLETE'):
                validate_observation(value,self.strategy,self.database)
    def test_live_sql_or_plaintext_or_changed_database_refused(self):
        for changes in ({'transaction_read_only':False},{'postgres_tls':False},{'migration_lock_acquired':False},
                        {'other_active_sessions':1},{'database':dict(self.database,oid=999)},
                        {'ledger_execution_states_verified':False}):
            with self.subTest(changes=changes),self.assertRaises(ContractError):
                validate_observation(dict(self.observed,**changes),self.strategy,self.database)
    def test_noncanonical_run_cannot_be_marked_complete(self):
        for changes in ({'mode':'INSTALL'},{'last_step':'BEGIN'},{'status':'FAILED'},{'release_id':'old'}):
            value=copy.deepcopy(self.observed);value['deployment_run'].update(changes)
            with self.assertRaisesRegex(ContractError,'NOT_FORWARD_RECOVERABLE'):validate_observation(value,self.strategy,self.database)
    def test_all_existing_objects_and_empty_buckets_preserved_new_keys_allowed(self):
        before=self.observed['objects'];after=copy.deepcopy(before)
        after['objects'].append({'bucket':'existing','key':'new','bytes':2,'sha256':'6'*64})
        require_objects_preserved(before,after)
        for changed in ({'buckets':['existing'],'objects':before['objects']},dict(before,objects=[]),
                        dict(before,objects=[dict(before['objects'][0],sha256='0'*64)])):
            with self.assertRaises(ContractError):require_objects_preserved(before,changed)
    def test_complete_catalog_pin_and_historical_ledger_rows_are_independent_guards(self):
        old={'migration_id':'old.sql','checksum_sha256':'4'*64,'release_id':'old','applied_method':'APPLIED',
            'execution_state':'SUCCEEDED','duration_ms':5,'applied_at':'2026-01-01','approval_ticket':None}
        new=dict(old,migration_id='new.sql',release_id='new')
        baseline={'database':self.database,'ledger':[old]}
        current={'status':'PASS','database':self.database,'schema_sha256':'6'*64,'ledger':[old,new]}
        plan={'applied':[old,new]}
        self.assertEqual(validate_complete_fingerprint(current,self.strategy,baseline,plan),current)
        for value in (dict(current,schema_sha256='0'*64),dict(current,ledger=[dict(old,duration_ms=6),new]),
                      dict(current,ledger=[old,dict(new,release_id='unapproved')])):
            with self.assertRaises(ContractError):validate_complete_fingerprint(value,self.strategy,baseline,plan)


class ForwardHost(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='darshan-forward-SIMULATED-');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);h=self.host=linux.LinuxExecutionHost.__new__(linux.LinuxExecutionHost)
        h.state=self.root/'state';h.state.mkdir();(h.state/'commands').mkdir();(h.state/'steps').mkdir()
        h.new=self.root/'new';h.new.mkdir();h.old=self.root/'old';h.old.mkdir();h.package=self.root/'package';h.package.mkdir()
        h.site='fixture';h.held=True;h.intent={'transaction_id':'owned-update'}
        h.descriptor={'site':'fixture','environment':'staging','release':'new'}
        h.write=lambda p,raw:Path(p).write_bytes(raw)
        h._preserve=lambda:True;h._owned=lambda rows:rows;h._docker=lambda:[];h._authority_snapshot=lambda:{};h._outbox_snapshot=lambda:{}
        h._preserve_outbox=lambda rows:None;h._baseline=lambda:{'media_binding':{'managed_instance_id':'old-ended'},'database':{'database':{}}}
        h._forward_strategy=lambda:{'explicit':'signed'};h._verify_upgrade_terminal=lambda:{'post_owned_containers':[],
            'post_owned_authority':{},'post_authority_outbox':{}}
        self.read_patch=patch.object(linux,'read',side_effect=lambda path,*a,**kw:Path(path).read_bytes());self.read_patch.start();self.addCleanup(self.read_patch.stop)
        steps=linux.ReplacementTransaction.EXECUTION_STEPS['update']
        self.record={'operation':'update','database_mutation_started':True,'baseline_sha256':'b'*64,
            'completed_steps':list(steps[:steps.index('UPGRADE_BACKEND')]),'effect_receipts':{},
            'recovery_origin_last_effect':'EXEC_UPGRADE_BACKEND'}
        for step in self.record['completed_steps']:
            receipt={'status':'PASS','step':step,'transaction_id':'owned-update'};receipt['sha256']=canonical_sha256(receipt)
            (h.state/'steps'/(step+'.json')).write_text(json.dumps(receipt));self.record['effect_receipts']['EXEC_'+step]=receipt
        self.observation={'objects':{'buckets':['kept-empty'],'objects':[]},'deployment_run':{'last_step':'MAINTENANCE_STARTED','status':'RUNNING'}}
        h._update_object_baseline=lambda record:{'objects':self.observation['objects']}
        h._forward_observe=lambda strategy:copy.deepcopy(self.observation)
        h._role=lambda *a:json.dumps({'services':{'api':{},'worker':{}}}) if 'config' in a else None
        h.execute_step=lambda *a:None;h._recovery=lambda *a:None
        h._preflight_image_references=lambda:{}
        h.publisher=types.SimpleNamespace(status=lambda site:{'phase':'PREPARED','fenced':True})
        h._health=lambda:{'status':'PASS','database_fingerprint':{'current':'verified'}}
        h._media_binding=lambda:{'release':'new','managed_instance_id':'fresh-new'}
        (h.state/'update-upgrade-terminal.json').write_text('{}')
    def test_known_terminal_post_sql_can_finish_new_cohort_without_upgrade_or_inverse(self):
        h=self.host;calls=[]
        def role(*args):
            calls.append(args)
            return json.dumps({'services':{'api':{},'worker':{}}}) if 'config' in args else None
        h._role=role
        h.execute_step=lambda step,record:calls.append(('existing-typed-step',step))
        result=h.recover_execution(self.record)
        self.assertEqual(result['scope'],'APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION')
        self.assertFalse(result['migration_replayed']);self.assertFalse(result['database_restored'])
        self.assertTrue(any('MIGRATIONS_APPLIED' in call for call in calls));self.assertTrue(any('BACKEND_READY' in call for call in calls))
        self.assertFalse(any('upgrade.sh' in str(call) or 'restore' in str(call) or 'reset' in str(call) for call in calls))
        before=len(calls);h.recover_execution(self.record);self.assertEqual(len(calls),before)
    def test_unknown_upgrade_origin_cannot_be_reconstructed_from_schema(self):
        h=self.host;h._forward_observe=lambda *a:(_ for _ in ()).throw(AssertionError('No probe can authorize missing origin'))
        for origin in (None,'EXEC_RECOVERY','EXEC_START_CMS'):
            record=dict(self.record,recovery_origin_last_effect=origin)
            with self.assertRaises(ContractError):h.recover_execution(record)
    def test_durable_intent_without_terminal_receipt_never_replays_start(self):
        h=self.host;h.recover_execution(self.record)
        (h.state/'forward-BACKEND_START.receipt.json').unlink()
        h._role=lambda *a:(_ for _ in ()).throw(AssertionError('Uncertain old attempt must not replay'))
        with self.assertRaisesRegex(ContractError,'UNCERTAIN_FORWARD_EFFECT_NO_REPLAY'):h.recover_execution(self.record)
        self.assertIsNone(h._forward_recovery_progress(self.record))
    def test_changed_existing_object_blocks_before_next_effect(self):
        h=self.host;calls=[]
        initial={'objects':{'buckets':['original'],'objects':[{'bucket':'original','key':'old','bytes':1,'sha256':'1'*64}]},
            'deployment_run':{'last_step':'MAINTENANCE_STARTED','status':'RUNNING'}}
        changed=copy.deepcopy(initial);changed['objects']['objects'][0]['sha256']='2'*64
        h._update_object_baseline=lambda record:{'objects':initial['objects']}
        values=iter([initial,changed]);h._forward_observe=lambda *a:next(values)
        h._role=lambda *a:calls.append(a)
        with self.assertRaisesRegex(ContractError,'EXISTING_OBJECT_CHANGED'):h.recover_execution(self.record)
        self.assertEqual(calls,[])
    def test_ended_old_media_identity_cannot_be_accepted_as_new(self):
        h=self.host;h._media_binding=lambda:{'release':'new','managed_instance_id':'old-ended'}
        with self.assertRaisesRegex(ContractError,'FRESH_NEW_RELEASE_MEDIA_REQUIRED'):h.recover_execution(self.record)
    def test_missing_worker_requires_canonical_new_backend_start(self):
        h=self.host;calls=[]
        h._docker=lambda:[{'role':'backend','service':'api','working_dir':str(h.new/'backend'),'status':'running'}]
        h._verify_upgrade_terminal=lambda:{'post_owned_containers':h._docker(),'post_owned_authority':{},'post_authority_outbox':{}}
        def role(*args):
            calls.append(args)
            return json.dumps({'services':{'api':{},'worker':{}}}) if 'config' in args else None
        h._role=role;h.recover_execution(self.record)
        self.assertIn((h.new,'backend','./start.sh'),calls)
    def test_independent_recovery_evidence_failure_prevents_first_forward_effect(self):
        h=self.host;calls=[]
        h._recovery=lambda *a:(_ for _ in ()).throw(ContractError('EXPIRED_INDEPENDENT_RECOVERY_POLICY'))
        h._role=lambda *a:calls.append(a)
        with self.assertRaisesRegex(ContractError,'EXPIRED_INDEPENDENT'):h.recover_execution(self.record)
        self.assertEqual(calls,[]);self.assertFalse((h.state/'forward-CONFIRM_MIGRATIONS.intent.json').exists())
    def test_native_command_deadline_reaps_only_its_owned_process_and_records_failure(self):
        h=self.host;h._mkdir=lambda path:Path(path).mkdir(parents=True,exist_ok=True)
        start=time.monotonic()
        with self.assertRaisesRegex(ContractError,'COMMAND_TIMED_OUT'):
            h.command([sys.executable,'-c','import time;time.sleep(10)'],timeout_seconds=0.05)
        self.assertLess(time.monotonic()-start,5)
        terminal=json.loads(Path(h.last_command_receipt['path']).read_bytes())
        self.assertTrue(terminal['timed_out']);self.assertNotEqual(terminal['exit'],0)
    def test_actual_terminal_failed_child_is_distinct_from_changed_output_or_live_session(self):
        h=self.host;h._mkdir=lambda path:Path(path).mkdir(parents=True,exist_ok=True)
        (h.new/'backend').mkdir();(h.package/'site').mkdir()
        (h.package/'site/execution.json').write_bytes(b'owned execution fixture')
        script=h.new/'backend/upgrade.sh';script.write_text('#!/bin/sh\nprintf terminal-post-sql-fixture\nexit 17\n');script.chmod(0o700)
        argv=['bash','-c','cd "$1"; shift; exec "$@"','deployment-role',str(h.new/'backend'),'./upgrade.sh']
        with self.assertRaisesRegex(ContractError,'CANONICAL_COMMAND_FAILED'):h.command(argv)
        value={'schema_version':1,'transaction_id':'owned-update','execution_sha256':linux.sha((h.package/'site/execution.json').read_bytes()),
            'upgrade_sha256':linux.sha(script.read_bytes()),'command_receipt':h.last_command_receipt}
        (h.state/'update-upgrade-terminal.json').write_text(json.dumps(value))
        verify=lambda:linux.LinuxExecutionHost._verify_upgrade_terminal(h)
        with patch.object(linux,'file_sha',side_effect=lambda path,owner:linux.sha(Path(path).read_bytes())):
            self.assertEqual(verify(),value)
            directory=Path(h.last_command_receipt['path']).parent
            before=(directory/'stdout').read_bytes();(directory/'stdout').write_bytes(b'changed')
            with self.assertRaisesRegex(ContractError,'TERMINATION_NOT_PROVEN'):verify()
            (directory/'stdout').write_bytes(before)
            (directory/'process.json').write_text(json.dumps({'pid':os.getsid(0)}))
            with self.assertRaisesRegex(ContractError,'PROCESS_SESSION_STILL_ALIVE'):verify()
    def test_read_only_admission_refusal_can_retry_without_authorizing_an_effect(self):
        h=self.host;h._forward_observe=lambda *a:(_ for _ in ()).throw(ContractError('ACTIVE_MIGRATION'))
        with self.assertRaisesRegex(ContractError,'ACTIVE_MIGRATION'):h.recover_execution(self.record)
        progress=h._forward_recovery_progress(self.record)
        self.assertEqual(progress['kind'],'FORWARD_READ_ONLY_ADMISSION_RETRY');self.assertTrue(h.verify_recovery_progress(progress,self.record))
        self.assertFalse((h.state/'forward-CONFIRM_MIGRATIONS.intent.json').exists())
    def test_pre_sql_object_baseline_is_immutable_and_cannot_be_backfilled_or_skipped(self):
        h=self.host;fp={'database':{'name':'owned'},'ledger':['old']};baseline={'database':fp,'files':{},'containers':[]}
        h._baseline=lambda:baseline;h._database=lambda:fp
        h._forward_strategy=lambda:{'object_bounds':{'max_buckets':5,'max_objects':5,'max_payload_bytes':100}}
        h._object_observe=lambda strategy:({'buckets':['original-empty'],'objects':[]},{'path':'owned-probe-terminal','sha256':'a'*64})
        h._verify_command_receipt=lambda receipt:True
        record={'operation':'update','database_mutation_started':False,'baseline_sha256':linux.complete_digest(baseline),'completed_steps':[],'effect_receipts':{}}
        observe=lambda:linux.LinuxExecutionHost._observe_update_objects(h,record)
        detail=observe();path=h.state/'update-objects-before-sql.json';first=path.read_bytes()
        h._object_observe=lambda strategy:({'buckets':['additional','original-empty'],'objects':[]},{'path':'later-probe','sha256':'b'*64})
        self.assertEqual(observe(),detail);self.assertEqual(path.read_bytes(),first)
        record['database_mutation_started']=True
        with self.assertRaisesRegex(ContractError,'CANNOT_BE_BACKFILLED'):observe()
        receipt={'status':'PASS','step':'OBSERVE_OBJECTS','transaction_id':'owned-update','detail':detail};receipt['sha256']=canonical_sha256(receipt)
        (h.state/'steps/OBSERVE_OBJECTS.json').write_text(json.dumps(receipt));record['completed_steps']=['OBSERVE_OBJECTS'];record['effect_receipts']['EXEC_OBSERVE_OBJECTS']=receipt
        load=lambda record:linux.LinuxExecutionHost._update_object_baseline(h,record)
        self.assertEqual(load(record)['objects'],{'buckets':['original-empty'],'objects':[]})
        path.unlink();h._update_object_baseline=load;calls=[];h._role=lambda *a:calls.append(a)
        with self.assertRaisesRegex(ContractError,'REQUIRED_NO_BACKFILL'):linux.LinuxExecutionHost.execute_step(h,'UPGRADE_BACKEND',record)
        self.assertEqual(calls,[])
    def test_object_inventory_requires_original_endpoint_credentials_engine_and_volume(self):
        h=self.host;h.descriptor.update(hosts=[{'platform':'linux','addresses':['10.0.0.7']}],volumes=['original-v'])
        common={'DATA_PRIVATE_HOST':'data.fixture','DATA_BIND_ADDRESS':'10.0.0.7','MINIO_REGION':'us-east-1'}
        be=dict(common,MINIO_ENDPOINT='data.fixture',MINIO_PORT='9000',MINIO_USE_SSL='true',
            MINIO_ACCESS_KEY_FILE='/run/secrets/access',MINIO_SECRET_KEY_FILE='/run/secrets/secret')
        dt=dict(common,MINIO_HOST_PORT='9000',MINIO_VOLUME_NAME='original-v',MINIO_ROOT_USER_FILE='/run/secrets/access',MINIO_ROOT_PASSWORD_FILE='/run/secrets/secret')
        env={(root,role):copy.deepcopy(values) for root in (h.old,h.new) for role,values in (('backend',be),('data',dt))}
        h._environment=lambda role,root:env[(root,role)]
        for root in (h.old,h.new):
            for role in ('backend','data'):
                directory=root/role/'secrets';directory.mkdir(parents=True)
                (directory/'access').write_bytes(b'owned fixture access');(directory/'secret').write_bytes(b'owned fixture secret')
        vol={'Name':'original-v','Driver':'local','Mountpoint':'/fixture/original-v','CreatedAt':'2026-12-11T00:00:00Z','Scope':'local','Labels':{},'Options':None}
        mount={'Type':'volume','Name':'original-v','Source':vol['Mountpoint'],'Destination':'/data','RW':True}
        original={'id':'0'*64,'role':'data','service':'minio','status':'running','image_id':'sha256:'+'a'*64,'mounts':[copy.deepcopy(mount)]}
        current=dict(copy.deepcopy(original),id='1'*64);h._docker=lambda:[current]
        h._baseline=lambda:{'containers':[original],'volume_objects':linux.volume_identity([vol])}
        port={'HostIp':'10.0.0.7','HostPort':'9000'}
        def command(args):
            if args[:2]==['docker','inspect']:return json.dumps([{'Id':current['id'],'Image':current['image_id'],'HostConfig':{'PortBindings':{'9000/tcp':[port]}}}])
            if args[:3]==['docker','volume','inspect']:return json.dumps([vol])
            raise AssertionError(args)
        h.command=command;self.assertTrue(h._object_endpoint_guard())
        env[(h.new,'backend')]['MINIO_ENDPOINT']='foreign.fixture'
        with self.assertRaisesRegex(ContractError,'OBJECT_ENDPOINT_CHANGED'):h._object_endpoint_guard()
        env[(h.new,'backend')]['MINIO_ENDPOINT']='data.fixture'
        credential=h.new/'backend/secrets/secret';credential.write_bytes(b'changed fixture')
        with self.assertRaisesRegex(ContractError,'CREDENTIAL_IDENTITY_CHANGED'):h._object_endpoint_guard()
        credential.write_bytes(b'owned fixture secret');current['mounts'][0]['Source']='/foreign'
        with self.assertRaisesRegex(ContractError,'VOLUME_IDENTITY_CHANGED'):h._object_endpoint_guard()
        current['mounts'][0]['Source']=vol['Mountpoint'];port['HostIp']='10.0.0.8'
        with self.assertRaisesRegex(ContractError,'CONTAINER_ENDPOINT_CHANGED'):h._object_endpoint_guard()
    def test_service_finalization_is_outside_site_lock_and_retry_has_no_start(self):
        h=self.host;h.held=False;calls=[]
        @contextmanager
        def locked():
            self.assertFalse(h.held);h.held=True
            try:yield
            finally:h.held=False
        h.global_lock=locked;h._forward_service_readback=lambda:{'active_release':'new','enabled':True,'active':True}
        fp={'current':'verified'}
        h._forward_observe=lambda strategy:{'objects':self.observation['objects'],'complete_database_fingerprint':fp}
        h._forward_record=lambda path:{'observation':{'objects':self.observation['objects']}}
        recovery={'status':'PASS','step':'RECOVERY','transaction_id':'owned-update','scope':'APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION',
            'managed_media_instance':'fresh-new','detail':{'database_fingerprint':fp},
            'post_owned_containers':[],'post_owned_authority':{},'post_authority_outbox':{}}
        recovery['sha256']=canonical_sha256(recovery);record=dict(self.record,recovery_receipt=recovery)
        def effect(step,record):
            self.assertFalse(h.held);calls.append(step)
            value={'status':'PASS','step':step,'transaction_id':'owned-update','post_owned_containers':[],
                'post_owned_authority':{},'post_authority_outbox':{}}
            value['sha256']=canonical_sha256(value);(h.state/'steps'/str(step+'.json')).write_text(json.dumps(value))
        h.execute_step=effect
        final=h.finalize_recovered_execution(recovery,record)
        self.assertTrue(h.verify_recovery_finalization(final,record));self.assertEqual(calls,['FINALIZE_SERVICE'])
        self.assertEqual(h.finalize_recovered_execution(recovery,record),final);self.assertEqual(calls,['FINALIZE_SERVICE'])
        h._forward_observe=lambda strategy:{'objects':{'buckets':[],'objects':[]},'complete_database_fingerprint':fp}
        self.assertFalse(h.verify_recovery_finalization(final,record));self.assertEqual(calls,['FINALIZE_SERVICE'])
    def test_uncertain_service_start_is_not_replayed(self):
        h=self.host;h.held=False
        (h.state/'forward-service-finalization.intent.json').write_text('{}')
        receipt={'scope':'APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION'}
        with self.assertRaisesRegex(ContractError,'UNCERTAIN_FORWARD_SERVICE_START_NO_REPLAY'):
            h.finalize_recovered_execution(receipt,self.record)
    def test_service_readback_requires_effectively_loaded_guard(self):
        h=self.host;unit='/etc/systemd/system/darshan-single-vm-fixture.service';manager='/opt/darshan/single-vm/fixture/manage-single-vm.sh'
        h.command=lambda *a:'FragmentPath='+unit+'\nExecStart={ path='+manager+' ; argv[]='+manager+' start ; }\nExecStop={ path='+manager+' ; argv[]='+manager+' stop ; }\nActiveState=active\nUnitFileState=enabled\nDropInPaths=\n'
        inputs={unit:('ExecStart='+manager+' start\nExecStop='+manager+' stop\n').encode()}
        with patch.object(linux,'read',side_effect=lambda p:inputs[str(p)]):
            with self.assertRaisesRegex(ContractError,'EFFECTIVE_MAINTENANCE_GUARD_REQUIRED'):h._forward_service_readback()
    def test_forward_completed_catalog_requires_authenticated_recovery_and_service_receipts(self):
        h=self.host;identity={'site':'fixture','transaction_id':'owned-update','from_release':'old','to_release':'new','contract_sha256':'a'*64}
        strategy={'schema_version':1,'strategy':'COMPLETE_VERIFIED_NEW_RELEASE','site':'fixture','environment':'staging','transaction_id':'owned-update',
            'from_release':'old','to_release':'new','descriptor_sha256':canonical_sha256(h.descriptor),'execution_sha256':'a'*64,
            'migration_manifest_sha256':'2'*64,'schema_fingerprint_sha256':'3'*64,'complete_schema_sha256':'6'*64,
            'object_bounds':{'max_buckets':1,'max_objects':1,'max_payload_bytes':1},'probe_deadline_ms':1000}
        (h.package/'site').mkdir();raw=json.dumps(strategy).encode();(h.package/'site/update-forward-recovery.json').write_bytes(raw)
        (h.package/'checksums').mkdir();(h.package/'checksums/PACKAGE_SHA256SUMS.txt').write_text(linux.sha(raw)+'  site/update-forward-recovery.json\n')
        fp={'status':'PASS','schema_sha256':'6'*64,'new':'full-native-fingerprint'}
        def bound(step,**fields):
            value={'status':'PASS','step':step,'transaction_id':'owned-update',**fields};value['sha256']=canonical_sha256(value)
            (h.state/'steps'/(step+'.json')).write_text(json.dumps(value));return value
        recovery=bound('RECOVERY',scope='APPROVED_VERIFIED_NEW_RELEASE_FORWARD_COMPLETION',release='new',migration_replayed=False,database_restored=False,
            strategy_sha256=canonical_sha256(strategy),detail={'database_fingerprint':fp})
        service=bound('FINALIZE_SERVICE')
        final=bound('RECOVERY_FINALIZE',recovery_receipt_sha256=recovery['sha256'],service_receipt_sha256=linux.sha((h.state/'steps/FINALIZE_SERVICE.json').read_bytes()),
            service={'active_release':'new'})
        record={'phase':'EXECUTION_RECOVERED','operation':'update','environment':'staging','original_package':str(h.package),
            'original_manifest_sha256':'d'*64,'identity':identity,'recovery_receipt':recovery,'effect_receipts':{'EXEC_RECOVERY':recovery},
            'recovery_finalization_receipt':final}
        selected={'phase':'EXECUTION_RECOVERED','identity':identity,'transaction_id':'owned-update','checksum_verified':True,'ownership_verified':True,
            'original_package_verified':True,'environment':'staging','original_manifest_sha256':'d'*64,'operation':'update'}
        root=Path('/var/lib/darshan/single-vm/fixture/lifecycle-transactions/owned-update')
        def save():
            record.pop('sha256',None);record['sha256']=canonical_sha256(record);raw=json.dumps(record).encode()
            (h.state/'journal.json').write_bytes(raw);selected['journal_sha256']=linux.sha(raw)
        save()
        def read(path,*args,**kwargs):
            path=Path(path)
            return (h.state/path.relative_to(root)).read_bytes() if path.is_relative_to(root) else path.read_bytes()
        intent={'action':'recover','transaction_id':'owned-update','from_release':'old'}
        with patch.object(linux,'read',side_effect=read):
            self.assertEqual(linux.completed_catalog_receipt({'journals':[selected]},intent,h.descriptor,{'manifest_sha256':'d'*64},'a'*64,h.package),fp)
            record.pop('recovery_finalization_receipt');save()
            with self.assertRaisesRegex(ContractError,'FINALIZATION_REQUIRED'):
                linux.completed_catalog_receipt({'journals':[selected]},intent,h.descriptor,{'manifest_sha256':'d'*64},'a'*64,h.package)
    def test_pending_post_sql_catalog_readmission_preserves_original_journal_and_pins(self):
        h=self.host;(h.package/'site').mkdir();(h.package/'site/execution.json').write_bytes(b'bound execution fixture')
        contract=linux.sha((h.package/'site/execution.json').read_bytes())
        identity={'transaction_id':'owned-update','site':'fixture','from_release':'old','to_release':'new','contract_sha256':contract}
        old={'migration_id':'0001_old.sql','checksum_sha256':'1'*64,'release_id':'old','applied_method':'APPLIED','execution_state':'SUCCEEDED'}
        new=dict(old,migration_id='0002_new.sql',checksum_sha256='2'*64,release_id='new')
        baseline={'status':'PASS','database':{'name':'app','oid':10,'owner':'owner'},'ledger':[old],'schema_sha256':'3'*64}
        fingerprint={'status':'PASS','database':baseline['database'],'ledger':[old,new],'schema_sha256':'3'*64}
        manifest=linux.sha(('0001_old.sql:'+'1'*64+'\n0002_new.sql:'+'2'*64).encode())
        h._baseline=lambda:{'database':baseline};h._database=lambda:fingerprint
        h._forward_strategy=lambda:{'migration_manifest_sha256':manifest,'complete_schema_sha256':'3'*64,'to_release':'new'}
        calls=[];h.revalidate_recovery=lambda record:calls.append('readonly-preservation')
        h._authenticate_role=lambda *a:calls.append('readonly-role-auth');h.command=lambda *a:''
        record={'schema_version':2,'phase':'EXECUTION_RECOVERY_REQUIRED','operation':'update','database_mutation_started':True,
            'environment':'staging','identity':identity,'original_manifest_sha256':'d'*64,'original_package':str(h.package)}
        record['sha256']=canonical_sha256(record);raw=json.dumps(record).encode()
        selected={'phase':record['phase'],'transaction_id':'owned-update','identity':identity,'checksum_verified':True,'ownership_verified':True,
            'original_package_verified':True,'environment':'staging','original_manifest_sha256':'d'*64,'journal_sha256':linux.sha(raw)}
        state=Path('/var/lib/darshan/single-vm/fixture/lifecycle-transactions/owned-update')
        def read(path,*a,**kw):return raw if Path(path)==state/'journal.json' else Path(path).read_bytes()
        with patch.object(linux,'read',side_effect=read),patch.object(linux.LinuxExecutionHost,'__init__',side_effect=AssertionError('No mutable constructor')):
            result=linux.interrupted_update_catalog(h,{'journals':[selected]},{'action':'recover','transaction_id':'owned-update'},
                {'manifest_sha256':'d'*64},h.package,{})
            self.assertEqual(result['fingerprint'],fingerprint);self.assertEqual(calls,['readonly-preservation','readonly-role-auth'])
            fingerprint['ledger']=[old,dict(new,checksum_sha256='0'*64)]
            with self.assertRaisesRegex(ContractError,'MANIFEST_NOT_COMPLETE'):
                linux.interrupted_update_catalog(h,{'journals':[selected]},{'action':'recover','transaction_id':'owned-update'},
                    {'manifest_sha256':'d'*64},h.package,{})
            fingerprint.clear();fingerprint.update(copy.deepcopy(baseline))
            h._verify_upgrade_terminal=lambda:(_ for _ in ()).throw(AssertionError('Pre-SQL admission must not require a SQL terminal'))
            h._update_object_baseline=lambda record:(_ for _ in ()).throw(AssertionError('Pre-SQL admission must not backfill objects'))
            for operation in ('update','reset'):
                with self.subTest(pre_sql_operation=operation):
                    record.update(operation=operation,database_mutation_started=False,phase='EXECUTION_FAILED_PRE_DATABASE');record.pop('sha256',None)
                    record['sha256']=canonical_sha256(record);raw=json.dumps(record).encode();selected.update(phase=record['phase'],journal_sha256=linux.sha(raw))
                    proof=linux.interrupted_update_catalog(h,{'journals':[selected]},{'action':'recover','transaction_id':'owned-update'},
                        {'manifest_sha256':'d'*64},h.package,{})
                    self.assertEqual(proof['fingerprint'],baseline);self.assertIn('PRE_SQL_MANAGED',proof['scope'])
            fingerprint['database']['oid']=999
            with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):
                linux.interrupted_update_catalog(h,{'journals':[selected]},{'action':'recover','transaction_id':'owned-update'},
                    {'manifest_sha256':'d'*64},h.package,{})
            fingerprint.clear();fingerprint.update(copy.deepcopy(baseline))
            h.revalidate_recovery=lambda record:(_ for _ in ()).throw(ContractError('FOREIGN_MIXED_COHORT'))
            with self.assertRaisesRegex(ContractError,'FOREIGN_MIXED_COHORT'):
                linux.interrupted_update_catalog(h,{'journals':[selected]},{'action':'recover','transaction_id':'owned-update'},
                    {'manifest_sha256':'d'*64},h.package,{})
            selected['identity']=dict(identity,transaction_id='foreign-transaction')
            with self.assertRaisesRegex(ContractError,'PENDING_UPDATE_IDENTITY_REQUIRED'):
                linux.interrupted_update_catalog(h,{'journals':[selected]},{'action':'recover','transaction_id':'owned-update'},
                    {'manifest_sha256':'d'*64},h.package,{})
    def test_public_readonly_enrichment_uses_pending_proof_without_constructing_state(self):
        h=self.host;(h.package/'site').mkdir();(h.package/'checksums').mkdir()
        execution={'schema_version':2,'runtime_profile':linux.RUNTIME_PROFILE,**h.descriptor,'descriptor_sha256':canonical_sha256(h.descriptor)}
        raw=json.dumps(execution).encode();(h.package/'site/execution.json').write_bytes(raw)
        manifest=(linux.sha(raw)+'  site/execution.json\n').encode();(h.package/'checksums/PACKAGE_SHA256SUMS.txt').write_bytes(manifest)
        trust={'status':'PASS','manifest_sha256':linux.sha(manifest),'descriptor_sha256':canonical_sha256(h.descriptor)}
        inventory={'coverage_complete':True,'host_matches':True,'installed_release':'old','classification':'INTERRUPTED','blockers':['PRIOR_STATE_REQUIRES_CORROBORATION']}
        fp={'status':'PASS','schema_sha256':'3'*64,'ledger':[]}
        with patch.object(linux.os,'geteuid',return_value=0),patch.object(linux,'interrupted_update_catalog',return_value={'fingerprint':fp,'scope':'EXACT_PRE_SQL_MANAGED_CATALOG_ONLY_REQUIRES_LOCKED_RECOVERY'}),\
             patch.object(linux.LinuxExecutionHost,'__init__',side_effect=AssertionError('No mutable constructor')):
            result=linux.inspect_linux_admission(package_path=h.package,intent={'action':'recover'},descriptor=h.descriptor,inventory=inventory,trust_receipt=trust)
        self.assertEqual(result['classification'],'INTERRUPTED');self.assertEqual(result['database']['fingerprint'],fp)
        self.assertFalse(result['linux_admission']['target_operations_performed']);self.assertEqual(result['blockers'],[])


if __name__=='__main__':unittest.main()

"""Real journal/filesystem/process-loss checks; host service effects SIMULATED."""
from contextlib import contextmanager
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

HERE=Path(__file__).parent
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,HERE/path);value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
engine=module('execution_engine','replacement_transaction.py')
metadata=module('execution_metadata','update_metadata.py')

class Host:
    def __init__(self,root):self.root=root;self.held=False;self.fail=None
    @contextmanager
    def global_lock(self):
        assert not self.held;self.held=True
        try:yield
        finally:self.held=False
    def prepare_execution(self,operation):
        if self.fail=='prepare':raise RuntimeError('owned preparation interruption')
        return {'status':'PASS','baseline_sha256':'a'*64}
    def revalidate_execution(self,record):assert self.held;return True
    def execute_step(self,step,record):
        assert self.held or step=='FINALIZE_SERVICE'
        with (self.root/'calls').open('a') as f:f.write(step+'\n')
        if self.fail==step:raise RuntimeError('simulated host effect failure')
        detail={'database_split':{'old_oid':123,'new_oid':456}} if step=='RESET_DATABASE' else {}
        receipt={'status':'PASS','step':step,'detail':detail}
        (self.root/(step+'.json')).write_text(json.dumps(receipt))
        return receipt
    def verify_step_receipt(self,step,receipt,record):
        p=self.root/(step+'.json')
        return p.exists() and json.loads(p.read_text())==receipt and receipt['step']==step
    def reconcile_execution_step(self,step,record):
        p=self.root/(step+'.json')
        return {'outcome':'COMPLETED','receipt':json.loads(p.read_text())} if p.exists() else {'outcome':'AMBIGUOUS'}
    def verify_completed_execution(self,record):return {'status':'PASS','scope':'SIMULATED_HOST_EFFECTS'}
    def revalidate_recovery(self,record):return True
    def recover_execution(self,record):return {'status':'PASS','data_deleted':False}
    def verify_recovery_receipt(self,receipt,record):return receipt.get('status')=='PASS'
    def verify_recovered_execution(self,record):return {'status':'PASS','scope':'SIMULATED_HOST_RECOVERY'}

class Execution(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name);self.root.chmod(0o700)
        self.host=Host(self.root);self.identity={'transaction_id':'owned-test','site':'owned','from_release':'old','to_release':'new','contract_sha256':'b'*64}
        self.tx=engine.ReplacementTransaction(self.root/'journal.json',self.identity,self.host,None)
    def calls(self):return (self.root/'calls').read_text().splitlines() if (self.root/'calls').exists() else []
    def test_all_four_operations_execute_exact_fixed_order_and_rerun_has_no_effects(self):
        for operation,steps in engine.ReplacementTransaction.EXECUTION_STEPS.items():
            with self.subTest(operation=operation),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);root.chmod(0o700);host=Host(root)
                tx=engine.ReplacementTransaction(root/'journal.json',self.identity,host,None)
                tx.prepare_execution(operation);tx.execute();before=(root/'calls').read_bytes();tx.execute()
                self.assertEqual((root/'calls').read_text().splitlines(),[*steps,'FINALIZE_SERVICE'])
                self.assertEqual((root/'calls').read_bytes(),before)
                self.assertEqual(tx._load()['phase'],'EXECUTION_COMPLETE')
                if operation=='reset':self.assertEqual(tx._load()['database_split'],{'old_oid':123,'new_oid':456})
    def test_operation_never_changes_on_retry(self):
        self.tx.prepare_execution('update')
        with self.assertRaises(engine.ReplacementTransactionRefused):self.tx.prepare_execution('reset')
        self.assertEqual(self.calls(),[])
    def test_prepare_intent_survives_failure_and_resumes_before_any_effect(self):
        self.host.fail='prepare'
        with self.assertRaises(RuntimeError):self.tx.prepare_execution('fresh')
        self.assertEqual(self.tx._load()['phase'],'EXECUTION_PREPARING')
        with self.assertRaises(engine.ReplacementTransactionRefused):self.tx.execute()
        self.host.fail=None;self.tx.prepare_execution('fresh');self.tx.execute()
        self.assertEqual(self.calls().count('INSTALL_BACKEND'),1)
    def test_unknown_database_effect_is_not_replayed_or_reclassified_as_reset(self):
        self.tx.prepare_execution('update');self.host.fail='UPGRADE_BACKEND'
        with self.assertRaises(RuntimeError):self.tx.execute()
        self.assertTrue(self.tx._load()['database_mutation_started'])
        self.host.fail=None
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'NO_REPLAY'):self.tx.execute()
        self.assertEqual(self.calls().count('UPGRADE_BACKEND'),1);self.assertNotIn('RESET_DATABASE',self.calls())
    def test_object_baseline_failure_prevents_sql_and_does_not_infer_reset(self):
        self.tx.prepare_execution('update');self.host.fail='OBSERVE_OBJECTS'
        with self.assertRaises(RuntimeError):self.tx.execute()
        record=self.tx._load()
        self.assertFalse(record['database_mutation_started'])
        self.assertEqual(record['phase'],'EXECUTION_FAILED_PRE_DATABASE')
        self.assertNotIn('UPGRADE_BACKEND',self.calls())
        self.assertNotIn('RESET_DATABASE',self.calls())
        self.assertEqual(self.calls()[-2:],['START_STORAGE','OBSERVE_OBJECTS'])
    @unittest.skipUnless(hasattr(os,'fork'),'POSIX native child death')
    def test_hard_exit_after_durable_done_consumes_receipt_without_repeating_sql(self):
        self.tx.prepare_execution('reset');save=self.tx._save;pid=os.fork()
        if pid==0:
            def die(record,phase):
                save(record,phase)
                if phase=='EXEC_RESET_DATABASE_DONE':os._exit(83)
            self.tx._save=die;self.tx.execute();os._exit(99)
        _,status=os.waitpid(pid,0);self.assertEqual(os.waitstatus_to_exitcode(status),83)
        self.tx.execute();self.assertEqual(self.calls().count('RESET_DATABASE'),1)
        self.assertEqual(self.tx._load()['database_split'],{'old_oid':123,'new_oid':456})
    def test_completed_host_receipt_before_engine_done_can_be_reconciled(self):
        self.tx.prepare_execution('fresh');save=self.tx._save
        def stop(record,phase):
            if phase=='EXEC_START_STORAGE_DONE':raise KeyboardInterrupt('coordinator lost before done write')
            save(record,phase)
        with patch.object(self.tx,'_save',side_effect=stop):
            with self.assertRaises(KeyboardInterrupt):self.tx.execute()
        self.tx.execute();self.assertEqual(self.calls().count('START_STORAGE'),1)
    def test_tampered_host_receipt_blocks_further_effects(self):
        self.tx.prepare_execution('fresh');self.host.fail='START_STORAGE'
        with self.assertRaises(RuntimeError):self.tx.execute()
        (self.root/'STAGE_ROLES.json').write_text('{}');before=self.calls()
        with self.assertRaises(engine.ReplacementTransactionRefused):self.tx.execute()
        self.assertEqual(self.calls(),before)
    def test_concurrent_writer_rejected_before_effects(self):
        self.tx.prepare_execution('fresh')
        with self.tx._locked():
            with self.assertRaises(BlockingIOError):self.tx.execute()
        self.assertEqual(self.calls(),[])
    def test_partial_recovery_irreversibly_blocks_forward_resume(self):
        self.tx.prepare_execution('reset')
        def partial(record):raise RuntimeError('known partial inverse before coordinator loss')
        with patch.object(self.host,'recover_execution',side_effect=partial):
            with self.assertRaises(RuntimeError):self.tx.recover_execution()
        saved=self.tx._load();self.assertTrue(saved['recovery_started'])
        self.assertEqual(saved['last_effect'],'EXEC_RECOVERY')
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'CANNOT_REACTIVATE'):self.tx.execute()
        self.assertEqual(self.calls(),[])
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'UNCERTAIN_RECOVERY_NO_REPLAY'):self.tx.recover_execution()
    def test_recovery_origin_is_saved_before_callback_and_never_replaced_on_retry(self):
        self.tx.prepare_execution('update');record=self.tx._load()
        record['last_effect']='EXEC_UPGRADE_BACKEND';self.tx._save(record,'EXECUTION_RECOVERY_REQUIRED')
        def partial(value):
            durable=self.tx._load()
            self.assertEqual(durable['recovery_origin_last_effect'],'EXEC_UPGRADE_BACKEND')
            self.assertEqual(durable['recovery_origin_phase'],'EXECUTION_RECOVERY_REQUIRED')
            raise RuntimeError('bounded recovery interruption')
        with patch.object(self.host,'recover_execution',side_effect=partial):
            with self.assertRaises(RuntimeError):self.tx.recover_execution()
        first=self.tx._load()
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'UNCERTAIN_RECOVERY_NO_REPLAY'):self.tx.recover_execution()
        retried=self.tx._load()
        self.assertEqual(first['recovery_origin_last_effect'],retried['recovery_origin_last_effect'])
        self.assertEqual(first['recovery_origin_phase'],retried['recovery_origin_phase'])
    def test_older_in_progress_recovery_does_not_fabricate_original_sql_boundary(self):
        self.tx.prepare_execution('update');record=self.tx._load()
        record.update(recovery_started=True,last_effect='EXEC_RECOVERY')
        self.tx._save(record,'EXEC_RECOVERY_STARTED')
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'UNCERTAIN_RECOVERY_NO_REPLAY'):self.tx.recover_execution()
        self.assertNotIn('recovery_origin_last_effect',self.tx._load())
    def test_known_bound_partial_recovery_continues_but_unbound_does_not(self):
        self.tx.prepare_execution('reset');record=self.tx._load();record['last_effect']='EXEC_RECOVERY';record['recovery_started']=True
        self.tx._save(record,'EXEC_RECOVERY_STARTED');progress={'inverse_receipt_sha256':'c'*64}
        with patch.object(self.host,'reconcile_execution_step',return_value={'outcome':'RESUMABLE','progress':progress}),\
             patch.object(self.host,'verify_recovery_progress',create=True,return_value=False):
            with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'PROGRESS_BINDING'):self.tx.recover_execution()
        with patch.object(self.host,'reconcile_execution_step',return_value={'outcome':'RESUMABLE','progress':progress}),\
             patch.object(self.host,'verify_recovery_progress',create=True,return_value=True):
            self.assertEqual(self.tx.recover_execution()['status'],'PASS')
        self.assertEqual(self.tx._load()['phase'],'EXECUTION_RECOVERED')
        with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'CANNOT_REACTIVATE'):self.tx.execute()
    def test_recovery_durable_done_is_consumed_without_repeating_inverse(self):
        self.tx.prepare_execution('fresh');save=self.tx._save
        def lose_progress(record,phase):
            if phase=='EXECUTION_RECOVERED':raise KeyboardInterrupt('coordinator lost after durable inverse receipt')
            save(record,phase)
        with patch.object(self.tx,'_save',side_effect=lose_progress),\
             patch.object(self.host,'recover_execution',wraps=self.host.recover_execution) as run:
            with self.assertRaises(KeyboardInterrupt):self.tx.recover_execution()
            self.assertEqual(run.call_count,1)
        with patch.object(self.host,'recover_execution',side_effect=AssertionError('No inverse replay')):
            self.assertEqual(self.tx.recover_execution()['status'],'PASS')
    def test_recovery_service_finalization_runs_outside_global_lock_and_never_repeats_data_effect(self):
        self.tx.prepare_execution('update');attempts=[]
        def finalize(receipt,record):
            self.assertFalse(self.host.held)
            durable=self.tx._load();self.assertEqual(durable['recovery_receipt'],receipt)
            self.assertTrue(durable['recovery_started']);attempts.append('service')
            if len(attempts)==1:raise RuntimeError('owned finalization interruption before durable terminal result')
            return {'status':'PASS','scope':'SIMULATED_KNOWN_TERMINAL_FINALIZATION'}
        with patch.object(self.host,'needs_recovery_finalization',create=True,return_value=True),\
             patch.object(self.host,'finalize_recovered_execution',create=True,side_effect=finalize),\
             patch.object(self.host,'verify_recovery_finalization',create=True,return_value=True),\
             patch.object(self.host,'recover_execution',wraps=self.host.recover_execution) as data:
            with self.assertRaises(RuntimeError):self.tx.recover_execution()
            self.assertEqual(self.tx._load()['phase'],'EXEC_RECOVERY_EFFECTS_VERIFIED')
            with self.assertRaisesRegex(engine.ReplacementTransactionRefused,'CANNOT_REACTIVATE'):self.tx.execute()
            self.assertEqual(self.tx.recover_execution()['status'],'PASS');self.assertEqual(data.call_count,1)
            self.assertEqual(self.tx.recover_execution()['status'],'PASS');self.assertEqual(len(attempts),2)

class CreationMetadata(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name);self.root.chmod(0o700)
        self.publisher=metadata.StatePublisher(self.root,'owned-creation')
        self.values=(b'{"site":"owned","release":"new"}',b'#!/bin/sh\n# canonical manager',b'new\n')
    def test_creation_never_publishes_installed_marker_before_acceptance_and_recovery_preserves_data(self):
        self.publisher.prepare_creation('owned',*self.values)
        self.assertTrue(all(not p.exists() for p in self.publisher.targets.values()))
        with self.assertRaises(metadata.MetadataRefused):self.publisher.publish_creation('owned',{'status':'FAIL'})
        self.publisher.publish_creation('owned',{'status':'PASS','transaction_id':'owned-creation','to_release':'new'})
        data=self.root/'retained-application-data';data.write_text('must remain')
        self.publisher.restore_creation('owned');self.publisher.restore_creation('owned')
        self.assertEqual(data.read_text(),'must remain');self.assertTrue(all(not p.exists() for p in self.publisher.targets.values()))
    def test_creation_partial_snapshot_resumes_without_replacing_old_bytes(self):
        original=self.publisher._replace
        def interrupt(path,*args):
            original(path,*args)
            if path.name=='model.new':raise OSError('power loss after immutable partial capture')
        with patch.object(self.publisher,'_replace',side_effect=interrupt):
            with self.assertRaises(OSError):self.publisher.prepare_creation('owned',*self.values)
        saved=(self.publisher.tx/'model.new').read_bytes()
        self.publisher.prepare_creation('owned',*self.values)
        self.assertEqual((self.publisher.tx/'model.new').read_bytes(),saved)
    def test_creation_refuses_foreign_metadata_and_does_not_delete_it(self):
        self.publisher.prepare_creation('owned',*self.values)
        target=self.publisher.targets['release'];target.write_bytes(b'foreign\n');target.chmod(0o600)
        with self.assertRaises(metadata.MetadataRefused):self.publisher.restore_creation('owned')
        self.assertEqual(target.read_bytes(),b'foreign\n')

if __name__=='__main__':unittest.main()

"""SIMULATED integration ordering and actual production guard methods.

No Docker, PostgreSQL, systemd, target, or signing operation is performed here.
The security transfer's separate native PG receipts qualify its SQL behavior.
"""
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE));sys.path.insert(0,str(HERE.parents[1]))


def load(name,path):
    spec=importlib.util.spec_from_file_location(name,HERE/path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


support=load('owned_security_engine_support','replacement-transaction.test.py')
host_module=load('owned_security_actual_host_methods','replacement_host.py')
security=load('owned_security_export_contract','security_identity_transfer.py')


class SecurityHost(support.OwnedHost):
    def __init__(self,owner):
        super().__init__(owner);self.malformed=None;self.cache_malformed=None
        self.contract={'preserve_socket_auth_namespace':'owned-existing-security'}
    def security_identity_required(self):return True
    def capture_pairing_security(self):
        self.called('capture-security')
        current=json.loads(self.owner.journal.read_bytes())
        assert current['phase']=='CAPTURE_PAIRING_SECURITY_STARTED'
        assert current['database_mutation_started'] is False and current['database_split'] is None
        receipt={'schema_version':1,'kind':'SECURITY_EXPORT_BOUND_TO_REPLACEMENT','identity':dict(self.owner.identity),
            'context_sha256':'c'*64,'packet_sha256':'d'*64,'rows_sha256':'e'*64,
            'row_counts':dict.fromkeys(security.TABLE_COLUMNS,0)}
        if self.malformed:self.malformed(receipt)
        return receipt
    def reinitialize_application_database(self):
        self.called('source-security-recheck')
        return super().reinitialize_application_database()
    def reset_approved_valkey(self):
        self.called('cache')
        receipt={'database':4,'scope':'APPROVED_DATABASE_INDEX_APPLICATION_KEYS_ONLY',
            'after_application_keys':0,'after_keys':2,'preserved_security_keys':2,
            'other_database_indexes_reset':False,'socket_auth_replay_preserved':True,
            'security_values_unchanged':True,'absolute_security_expiry_unchanged':True,
            'strict_tls_hostname_validation':True,
            'security_namespace_sha256':support.engine.sha(self.contract['preserve_socket_auth_namespace'].encode()),
            'reset_script_sha256':'f'*64}
        if self.cache_malformed:self.cache_malformed(receipt)
        return receipt


class EngineOrdering(unittest.TestCase):
    def setUp(self):
        self.fixture=support.Transactions(methodName='runTest');self.fixture.setUp()
        self.addCleanup(self.fixture.tearDown)
        self.fixture.host=SecurityHost(self.fixture)
        self.fixture.transaction=support.engine.ReplacementTransaction(self.fixture.journal,self.fixture.identity,
            self.fixture.host,self.fixture.publisher)

    def test_stop_capture_final_source_recheck_sql_cache_bootstrap_order(self):
        f=self.fixture;f.transaction.prepare();result=f.transaction.apply()
        self.assertEqual(result['phase'],'COMMITTED')
        calls=f.host.calls
        for first,second in [('stop','capture-security'),('capture-security','source-security-recheck'),
                             ('source-security-recheck','database'),('database','cache'),('cache','bootstrap')]:
            self.assertLess(calls.index(first),calls.index(second))
        self.assertEqual(f.host.old_rows,['old-row','old-ledger']);self.assertFalse(f.host.ended_restarted)
        self.assertEqual(result['effect_receipts']['CAPTURE_PAIRING_SECURITY']['identity'],f.identity)

    def test_failed_capture_leaves_pre_database_state_and_never_calls_sql_or_cache(self):
        f=self.fixture;f.transaction.prepare();f.host.fail='capture-security'
        with self.assertRaises(RuntimeError):f.transaction.apply()
        current=f.transaction.status()
        self.assertEqual(current['phase'],'FAILED_PRE_DATABASE');self.assertIs(current['database_mutation_started'],False)
        self.assertNotIn('database',f.host.calls);self.assertNotIn('cache',f.host.calls)

    def test_malformed_export_version_extra_fields_or_hash_never_reaches_sql(self):
        mutations=[lambda r:r.update(schema_version=True),lambda r:r.update(extra='unsigned'),
                   lambda r:r.update(packet_sha256='not-a-sha')]
        # Each subcase gets its own owned journal; no fixture is rewritten.
        for mutate in mutations:
            f=support.Transactions(methodName='runTest');f.setUp()
            try:
                f.host=SecurityHost(f);f.host.malformed=mutate
                f.transaction=support.engine.ReplacementTransaction(f.journal,f.identity,f.host,f.publisher)
                f.transaction.prepare()
                with self.subTest(mutation=mutate),self.assertRaises(support.engine.ReplacementTransactionRefused):f.transaction.apply()
                self.assertNotIn('database',f.host.calls)
                self.assertIs(f.transaction.status()['database_mutation_started'],False)
            finally:f.tearDown()

    def test_capture_process_boundaries_recover_original_through_normal_engine_without_sql_inverse(self):
        for phase in ('CAPTURE_PAIRING_SECURITY_STARTED','CAPTURE_PAIRING_SECURITY_DONE'):
            f=support.Transactions(methodName='runTest');f.setUp()
            try:
                f.host=SecurityHost(f)
                f.transaction=support.engine.ReplacementTransaction(f.journal,f.identity,f.host,f.publisher)
                f.transaction.prepare();save=f.transaction._save
                def crash_after_durable_save(record,current_phase):
                    save(record,current_phase)
                    if current_phase==phase:os._exit(73)
                pid=os.fork()
                if pid==0:
                    try:
                        f.transaction._save=crash_after_durable_save
                        f.transaction.apply()
                    finally:os._exit(74)
                unused,status=os.waitpid(pid,0)
                self.assertTrue(os.WIFEXITED(status));self.assertEqual(os.WEXITSTATUS(status),73)
                current=f.transaction.status()
                self.assertEqual(current['phase'],phase);self.assertIs(current['database_mutation_started'],False)
                self.assertEqual(f.host.old_oid,123);self.assertEqual(f.host.old_rows,['old-row','old-ledger'])
                self.assertIsNone(f.host.new_oid);self.assertNotIn('database',f.host.calls)
                recovered=f.transaction.rollback()
                self.assertEqual(recovered['phase'],'ORIGINAL_RESTORED')
                f.assert_metadata(f.old)
                self.assertIn('verify-old-untouched',f.host.calls);self.assertIn('old-fresh-start',f.host.calls)
                self.assertNotIn('restore-database',f.host.calls);self.assertFalse(f.host.ended_restarted)
            finally:f.tearDown()

    def test_nonce_preservation_missing_or_malformed_blocks_bootstrap_after_durable_database_split(self):
        for mutate in (lambda r:r.pop('socket_auth_replay_preserved'),
                       lambda r:r.update(after_application_keys=1),
                       lambda r:r.update(absolute_security_expiry_unchanged=False),
                       lambda r:r.update(preserved_security_keys=True),
                       lambda r:r.update(security_namespace_sha256='c'*64),
                       lambda r:r.update(reset_script_sha256='malformed')):
            f=support.Transactions(methodName='runTest');f.setUp()
            try:
                f.host=SecurityHost(f);f.host.cache_malformed=mutate
                f.transaction=support.engine.ReplacementTransaction(f.journal,f.identity,f.host,f.publisher)
                f.transaction.prepare()
                with self.assertRaises(support.engine.ReplacementTransactionRefused):f.transaction.apply()
                current=f.transaction.status()
                self.assertEqual(current['phase'],'RECOVERY_REQUIRED');self.assertIs(current['database_mutation_started'],True)
                self.assertEqual(current['database_split'],{'old_oid':123,'new_oid':456})
                self.assertEqual(f.host.new_oid,456);self.assertEqual(f.host.old_rows,['old-row','old-ledger'])
                self.assertNotIn('bootstrap',f.host.calls);self.assertNotIn('restore-database',f.host.calls)
                self.assertTrue(f.publisher.fence.exists())
            finally:f.tearDown()


class ActualRetirementCallback(unittest.TestCase):
    def test_actual_reinitialize_method_rechecks_source_before_its_only_native_sql(self):
        for accepted in (True,False):
            adapter=host_module.LinuxReplacementHost('/owned-unused-package','a'*64)
            calls=[];adapter.package=Path('/owned-unused-package');adapter.state=Path('/owned-unused-state')
            adapter.contract={'application_database':'darshan','retired_database':'owned_retired','expected_database_owner':'postgres'}
            adapter._locked_effect=lambda:{'old_database_oid':123,'containers':[]}
            adapter.verify_original_database_untouched=lambda oid:calls.append('old-identity') or True
            adapter.security_identity_required=lambda:True
            adapter.recheck_pairing_security_before_retirement=lambda:calls.append('security-recheck') or accepted
            adapter._read_protected=lambda path:b'SIMULATED_NOT_EXECUTABLE_SQL'
            adapter._psql=lambda sql,**kw:calls.append('SQL') or json.dumps({'status':'PASS','retired_oid':123,
                'new_oid':456,'retired_database':'owned_retired','new_database':'darshan'})
            adapter.verify_database_split=lambda split:True
            adapter._save_protected=lambda *args:None
            if accepted:
                self.assertEqual(adapter.reinitialize_application_database()['new_oid'],456)
                self.assertEqual(calls,['old-identity','security-recheck','SQL'])
            else:
                with self.assertRaises(host_module.HostRefused):adapter.reinitialize_application_database()
                self.assertEqual(calls,['old-identity','security-recheck'])


class ActualExportReceiptBinding(unittest.TestCase):
    def setUp(self):
        self.private=tempfile.TemporaryDirectory(prefix='owned-security-replay-',dir=Path.home())
        self.addCleanup(self.private.cleanup);self.root=Path(self.private.name)
        self.adapter=host_module.LinuxReplacementHost(self.root,'a'*64)
        self.adapter.package=self.adapter.state=self.root
        self.adapter.contract={'transaction_id':'owned-new'};self.adapter.model={'release':'owned-release'}
        contract=self.root/'REPLACEMENT.json';contract.write_bytes(b'SIMULATED_SEALED_CONTRACT');contract.chmod(0o600)
        self.context={'site':host_module.SITE,'environment':'staging','parent_transaction_id':host_module.R2_TRANSACTION,
            'transaction_id':'owned-new','from_release':host_module.OLD_RELEASE,'to_release':'owned-release',
            'old_database_oid':123,'source_schema_sha256':'b'*64,'new_role_manifest_sha256':'c'*64,
            'ordinary_witness':{'deployment_id':host_module.SITE,'generation':'7','epoch':'00000000-0000-0000-0000-000000000007'}}
        self.bounds={'max_rows_per_table':32,'max_payload_bytes':4*1024*1024,'statement_timeout_ms':10000,'lock_timeout_ms':2000}
        rows={name:[] for name in security.TABLE_COLUMNS}
        # Deliberately simulated schema metadata; this test qualifies protected
        # packet/receipt correspondence, never canonical SQL/schema admission.
        catalog={name:{'columns':[{'name':column,'type':'text','not_null':False,'generated':'','identity':''} for column in columns],
            'constraints':[],'triggers':[],'routine_closure_sha256':'a'*64,
            'rls':False,'force_rls':False} for name,columns in security.TABLE_COLUMNS.items()}
        packet={'schema_version':1,'kind':security.KIND,'context':self.context,'bounds':self.bounds,
            'catalog':catalog,'all_tables':sorted(security.TABLE_COLUMNS),'rows':rows,
            'source_rows_sha256':security.digest(rows),'projected_rows_sha256':security.digest(rows)}
        packet_sha=security.write_packet(self.root/'security-identity.packet.json',packet,self.bounds)
        self.receipt={'schema_version':1,'kind':'SECURITY_EXPORT_BOUND_TO_REPLACEMENT',
            'identity':{'transaction_id':'owned-new','site':host_module.SITE,'from_release':host_module.OLD_RELEASE,
                        'to_release':'owned-release','contract_sha256':host_module.digest(contract.read_bytes())},
            'context_sha256':security.digest(self.context),'packet_sha256':packet_sha,
            'rows_sha256':packet['projected_rows_sha256'],'row_counts':dict.fromkeys(security.TABLE_COLUMNS,0)}
        read=host_module.read
        self.patcher=patch.object(host_module,'read',side_effect=lambda path,**kwargs:read(path,owner=os.geteuid(),**kwargs))
        self.patcher.start();self.addCleanup(self.patcher.stop)

    def test_actual_host_matches_receipt_to_same_protected_packet_bytes(self):
        self.assertTrue(self.adapter._validate_security_export(security,self.context,self.bounds,self.receipt))

    def test_rows_digest_counts_boolean_schema_or_extra_receipt_refuse(self):
        for mutate in (lambda r:r.update(rows_sha256='f'*64),
                       lambda r:r['row_counts'].update(users=1),lambda r:r['row_counts'].update(users=False),
                       lambda r:r.update(schema_version=True),lambda r:r.update(extra='unapproved')):
            receipt=deepcopy(self.receipt);mutate(receipt)
            with self.assertRaises(host_module.HostRefused):
                self.adapter._validate_security_export(security,self.context,self.bounds,receipt)


class BackendIdentityAndAdmin(unittest.TestCase):
    def setUp(self):
        self.adapter=host_module.LinuxReplacementHost('/owned-unused-package','a'*64)
        self.adapter.new=Path('/owned-new-release')
        self.old={'SIGNHEX_DEPLOYMENT_ID':'pxe-drdo-single','SIGNHEX_ENVIRONMENT_NAME':'production',
                  'SIGNHEX_SERVER_ID':'backend-pxe-drdo-single','NODE_ENV':'production',
                  'VALKEY_NAMESPACE':'owned-existing-security'}
        self.new=dict(self.old,INITIAL_ADMIN_EMAIL='  Existing.Admin@example.invalid  ')
        self.actual={'Config':{'Env':[k+'='+v for k,v in self.old.items()]}}
        self.admin={'email':'existing.admin@example.invalid','active':True,'deleted':False,'role':'SUPER_ADMIN'}
        self.reads=[]
        self.adapter.containers=[{'role':'backend','service':'api','id':'a'*64}]
        self.adapter._environment=lambda role,root=None:self.old if root is None else self.new
        self.adapter._check_old_container=lambda row:self.actual
        self.adapter._pg_readonly=lambda sql,**kw:self.reads.append((sql,kw)) or self.admin
        self.adapter.command=lambda *args,**kwargs:(_ for _ in ()).throw(AssertionError('No actual effect allowed'))

    def test_actual_runtime_config_and_preserved_admin_identity_pass(self):
        self.adapter._verify_security_bootstrap_identity()
        self.assertEqual(self.reads[0][1],{'database':'darshan'})
        self.assertNotIn('password',self.reads[0][0].lower())

    def test_every_new_backend_identity_selector_must_match_existing_config(self):
        for key in tuple(self.old):
            original=self.new[key];self.new[key]='unexpected'
            with self.subTest(key=key),self.assertRaisesRegex(host_module.HostRefused,'IDENTITY_SELECTORS'):
                self.adapter._verify_security_bootstrap_identity()
            self.new[key]=original
        self.assertEqual(self.reads,[])

    def test_actual_old_runtime_drift_or_ambiguous_selector_refuses(self):
        for entries in ([k+'='+('qa' if k=='SIGNHEX_ENVIRONMENT_NAME' else v) for k,v in self.old.items()],
                        self.actual['Config']['Env']+['SIGNHEX_SERVER_ID=duplicate']):
            self.actual['Config']['Env']=entries
            with self.assertRaises(host_module.HostRefused):self.adapter._verify_security_bootstrap_identity()
        self.assertEqual(self.reads,[])

    def test_existing_admin_email_disabled_deleted_or_role_mismatch_refuses(self):
        for delta in ({'email':'other@example.invalid'},{'active':False},{'deleted':True},{'role':'ADMIN'}):
            saved=deepcopy(self.admin);self.admin.update(delta)
            with self.subTest(delta=delta),self.assertRaisesRegex(host_module.HostRefused,'ADMIN_ACCEPTANCE'):
                self.adapter._verify_security_bootstrap_identity()
            self.admin=saved


if __name__=='__main__':unittest.main()

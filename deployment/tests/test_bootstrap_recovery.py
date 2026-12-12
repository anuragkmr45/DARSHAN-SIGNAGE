"""Exact failure admission and original rollback ordering; host effects SIMULATED."""
import base64
import copy
import importlib.util
import json
from pathlib import Path
import types
import sys
import unittest
from unittest.mock import patch
from deployment import bootstrap_recovery as r

HERE=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('recovery_owned',HERE/'scripts/single-vm/replacement-transaction.test.py')
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)

class RecoveryTests(unittest.TestCase):
    def test_frozen_short_id_defect_reproduced_and_scoped_fix_keeps_strict_inspection(self):
        frozen=Path('/home/hexmon/Downloads/DARSHAN-pxe-drdo-SINGLE-VM-2026-12-12-580acf7-STAGING-PATCH/runtime/scripts/single-vm/replacement_actuation.py')
        if not frozen.exists():self.skipTest('requires retained signed staging payload for actual defect reproduction')
        sys.path.insert(0,str(frozen.parent))
        spec=importlib.util.spec_from_file_location('actual_frozen_actuation',frozen)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        cid='a'*64
        class Probe(module.ReplacementActuation):
            _required=staticmethod(r.require)
            def command(self,args,*,stdin=None,env=None):
                self.calls.append(list(args))
                if args[:3]==['docker','ps','-aq']:
                    return (cid if '--no-trunc' in args else cid[:12])+'\n' if args[-1].endswith('-data') else ''
                if args[:2]==['docker','inspect']:
                    return json.dumps([{'Id':self.readback,'Config':{'Labels':{
                        'com.docker.compose.project':'darshan-pxe-drdo-single-data'}}}])
                return 'unrelated-command'
        h=Probe();h.calls=[];h.readback=cid
        with self.assertRaisesRegex(r.RecoveryRefused,'PINNED_CONTAINER_REQUIRED'):h._current_site_containers()
        engine=types.SimpleNamespace(host=h);fixed=r.attach_full_id_discovery(engine)
        self.assertEqual(fixed._current_site_containers()[0][1]['Id'],cid)
        self.assertTrue(all('--no-trunc' in a for a in fixed.calls[1:] if a[:3]==['docker','ps','-aq']))
        with self.assertRaisesRegex(r.RecoveryRefused,'PINNED_CONTAINER_REQUIRED'):fixed._inspect(cid[:12])
        fixed.readback='b'*64
        with self.assertRaisesRegex(r.RecoveryRefused,'ACTUAL_CONTAINER_ID_CHANGED'):fixed._current_site_containers()
        other=['docker','ps','-aq','--filter','label=com.docker.compose.project=unrelated']
        fixed.command(other);self.assertEqual(fixed.calls[-1],other)

    def record(self):
        return dict(phase='RECOVERY_REQUIRED',database_mutation_started=True,metadata_committed=False,
            last_effect='BOOTSTRAP_FRESH_ROLES',error_class='HostRefused',database_split=dict(r.SPLIT),
            effect_receipts={x:{} for x in r.EFFECTS})

    def test_exact_boundary_and_every_changed_field_refused(self):
        d=self.record();r.require_failed_record(d)
        for k,v in [('phase','COMMITTED'),('database_mutation_started',False),('metadata_committed',True),
            ('last_effect','RESTORE_ORIGINAL_DATABASE'),('error_class','TimeoutExpired'),
            ('database_split',{'old_oid':16384,'new_oid':74891}),('database_recovery_receipt',{}),
            ('effect_receipts',{**d['effect_receipts'],'BOOTSTRAP_FRESH_ROLES':None})]:
            bad=copy.deepcopy(d);bad[k]=v
            with self.subTest(k=k),self.assertRaises(r.RecoveryRefused):r.require_failed_record(bad)

    def test_actual_failure_stdout_hash_and_exact_command(self):
        stdout=(json.dumps({'status':'BLOCKED','reason':'HostRefused','target_activation_performed':False})+'\n').encode()
        self.assertEqual(len(stdout),85);self.assertEqual(r.sha(stdout),r.FAILED_STDOUT)
        state=Path('/owned-state')
        d=dict(argv=['bash',str(state/('package-'+r.NESTED)/'activate-replacement-database.sh'),str(state)],
            exit_code=2,stdout_bytes=85,stdout_sha256=r.FAILED_STDOUT,stderr_bytes=0,stderr_sha256=r.sha(b''))
        r.require_failed_command(d,state)
        for k,v in [('argv',['bash','other']),('exit_code',0),('stdout_bytes',86),('stdout_sha256','f'*64),('stderr_bytes',1)]:
            bad=copy.deepcopy(d);bad[k]=v
            with self.subTest(k=k),self.assertRaises(r.RecoveryRefused):r.require_failed_command(bad,state)

    def fixture(self):
        o=f.Transactions('runTest');o.setUp();self.addCleanup(o.tearDown)
        o.transaction.prepare();o.host.fail='bootstrap'
        with self.assertRaises(RuntimeError):o.transaction.apply()
        self.assertEqual(o.transaction._load()['phase'],'RECOVERY_REQUIRED')
        o.host.fail=None;o.host.state=o.journal.parent
        return o

    def test_admission_inside_original_locks_before_effect_and_evidence_preserved(self):
        o=self.fixture();before=o.journal.read_bytes();checks=[]
        def inspect(engine,*args):
            self.assertTrue(engine.host.held);checks.append(engine._load()['phase'])
            self.assertNotIn('recovery-fence',engine.host.calls)
        def immutable(path,value):
            self.assertFalse(path.exists());path.write_text(json.dumps(value));return value
        legacy=types.SimpleNamespace(protected_read=lambda p:Path(p).read_bytes(),immutable_record=immutable)
        with patch.object(r,'inspect_locked',side_effect=inspect):
            h=r.attach_recovery_admission(o.transaction,None,None,None,None,legacy,'f'*64)
            result=o.transaction.rollback()
        self.assertEqual(checks,['RECOVERY_REQUIRED']);self.assertEqual(result['phase'],'ORIGINAL_RESTORED')
        self.assertFalse(h.ended_restarted);self.assertEqual(h.old_rows,['old-row','old-ledger'])
        self.assertEqual(h.media_objects,['retained-object']);self.assertEqual(h.failed_oid,456)
        receipt=json.loads(next(h.state.glob('bootstrap-recovery-*.json')).read_text())
        self.assertEqual(base64.b64decode(receipt['failed_journal_base64']),before)
        self.assertEqual(receipt['failed_journal_sha256'],r.sha(before))
        self.assertNotIn('database',h.calls[h.calls.index('recovery-fence'):])
        self.assertEqual(h.calls.count('cache'),1)
        self.assertFalse(o.publisher.fence.exists());o.assert_metadata(o.old)

    def test_failed_locked_admission_cannot_start_recovery_effects(self):
        o=self.fixture();before=o.journal.read_bytes()
        legacy=types.SimpleNamespace(protected_read=lambda p:Path(p).read_bytes(),immutable_record=lambda *x:self.fail('audit write on rejected admission'))
        with patch.object(r,'inspect_locked',side_effect=r.RecoveryRefused('DRIFT')):
            h=r.attach_recovery_admission(o.transaction,None,None,None,None,legacy,'e'*64)
            with self.assertRaisesRegex(r.RecoveryRefused,'DRIFT'):o.transaction.rollback()
        self.assertNotIn('recovery-fence',h.calls);self.assertNotIn('restore-database',h.calls)
        self.assertEqual(o.transaction._load()['phase'],'RECOVERY_REQUIRED')
        self.assertEqual(h.old_rows,['old-row','old-ledger'])

    def test_inspection_checks_actual_fences_pairing_and_readonly_probe_scope(self):
        state=Path('/owned/state');parent_state=Path('/owned/parent')
        record=self.record();record.update(identity={'transaction_id':r.TX},preservation={'old_database_oid':16384},
            supersession_parent={'path':str(parent_state/'journal.json'),'sha256':r.sha(b'parent'),
                'identity':{'transaction_id':'parent'},'policy_sha256':'p'},
            supersession_readmission={'path':str(parent_state/'extension.json'),'sha256':'e'})
        receipt={'verified':'fixture-security-packet'}
        record['effect_receipts']['CAPTURE_PAIRING_SECURITY']=receipt
        command=dict(argv=['bash',str(state/('package-'+r.NESTED)/'activate-replacement-database.sh'),str(state)],
            exit_code=2,stdout_bytes=85,stdout_sha256=r.FAILED_STDOUT,stderr_bytes=0,stderr_sha256=r.sha(b''))
        split=dict(r.SPLIT,new_database='darshan',retired_database='darshan_retired_20261212_580acf7')
        bodies={str(parent_state/'journal.json'):b'parent',str(parent_state/'preservation.json'):b'preserve',
            str(state/'commands.jsonl'):json.dumps(command).encode(),str(state/'database-split.json'):json.dumps(split).encode(),
            str(state/'security-export-receipt.json'):json.dumps(receipt).encode()}
        checked=[]
        def probe(*args):self.assertTrue(h.read_only_admission);checked.append('read-only');return True
        h=types.SimpleNamespace(held=True,state=state,read_only_admission=False,security_identity_required=lambda:True,
            _locked_effect=lambda:{'containers':[{'name':'owned-postgres'}]},_security_inputs=lambda:(None,None,None),
            _validate_security_export=probe,verify_database_split=probe,_preserved=probe)
        item={'Name':'/owned-postgres','HostConfig':{'RestartPolicy':{'Name':'no'}},'State':{'Running':True},
            'Config':{'Labels':{'com.docker.compose.service':'postgres'}}}
        h._current_site_containers=lambda:[('data',item)]
        publisher=types.SimpleNamespace(status=lambda site:{'phase':'PREPARED','fenced':True},
            _load=lambda:{'replacement_databases':split})
        engine=types.SimpleNamespace(host=h,_load=lambda:record,_require_effect_authority=lambda d:checked.append('authority'),
            site='fixture',publisher=publisher)
        parent=types.SimpleNamespace(path=parent_state/'journal.json',identity={'transaction_id':'parent'},
            host=types.SimpleNamespace(package=Path('/parent-package')))
        legacy=types.SimpleNamespace(protected_read=lambda p:bodies[str(p)],load_extension=lambda *a,**kw:checked.append('extension'),
            EXTENSION_NAME='extension.json')
        c=types.SimpleNamespace(parse=json.loads)
        config={'original_hashes':{'journal':r.sha(b'parent'),'preservation':r.sha(b'preserve')}}
        result=r.inspect_locked(engine,parent,config,'p',c,legacy)
        self.assertEqual(result['status'],'PASS');self.assertFalse(h.read_only_admission)
        self.assertIn('extension',checked);self.assertEqual(checked.count('read-only'),3)
        item['HostConfig']['RestartPolicy']['Name']='always'
        with self.assertRaisesRegex(r.RecoveryRefused,'RECOVERY_COHORT_RESTART_FENCE_CHANGED'):
            r.inspect_locked(engine,parent,config,'p',c,legacy)
        self.assertFalse(h.read_only_admission)
        item['HostConfig']['RestartPolicy']['Name']='no'
        h._validate_security_export=lambda *a:(_ for _ in ()).throw(r.RecoveryRefused('SECURITY_PACKET_CHANGED'))
        with self.assertRaisesRegex(r.RecoveryRefused,'SECURITY_PACKET_CHANGED'):
            r.inspect_locked(engine,parent,config,'p',c,legacy)
        self.assertFalse(h.read_only_admission)

if __name__=='__main__':unittest.main()

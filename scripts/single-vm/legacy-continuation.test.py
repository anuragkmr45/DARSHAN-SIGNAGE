"""Owned filesystem/RSA/publisher path; host effects SIMULATED, staging NOT RUN."""
from contextlib import contextmanager
import copy
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from legacy_import import (ADDED_KEYS, CHILD_NAME, EXTENSION_NAME, ImportRefused,
    LEGACY_KEYS, import_continuation, load_extension, parse)
from preservation import require_same
import replacement_control as control
import replacement_host as host_module
from replacement_transaction import ReplacementTransaction, ReplacementTransactionRefused
from update_metadata import StatePublisher

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('r2_owned_engine_fixture',HERE/'replacement-transaction.test.py')
owned=importlib.util.module_from_spec(spec);spec.loader.exec_module(owned)
from database_fingerprint import COMPARISON_VERSION as DATABASE_COMPARISON_VERSION
SITE='pxe-drdo-single';TX='replacement-20261211-f3ceb27-r2'
OLD='2026-12-02-3e8604b-single-vm';NEW='2026-12-11-f3ceb27-single-vm-replacement'
def raw(value):return json.dumps(value,sort_keys=True).encode()
def sha(value):return hashlib.sha256(value).hexdigest()
def cmd(args):return subprocess.run(list(map(str,args)),check=True,capture_output=True)

class ReadmissionHost(owned.OwnedHost):
    def verify_health_and_preservation(self):
        value=super().verify_health_and_preservation()
        value['preservation_sha256']=self.owner.baseline['preservation_sha256']
        return value
    def observe_legacy_import(self):
        self.called('observe-import')
        # A second attempt at the held parent lock must fail throughout collection.
        fd=os.open(self.owner.journal.with_suffix('.json.lock'),os.O_RDWR)
        try:
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:pass
            else:raise AssertionError('Parent lock was not held during observation')
        finally:os.close(fd)
        return copy.deepcopy(self.owner.current)
    def verify_pre_fence_no_effects(self):
        self.called('no-effects')
        extension=load_extension(self.legacy_import_binding,state=self.state,
            identity=self.owner.identity,package=self.package)
        require_same(extension['complete_snapshot'],self.owner.current)
        if self.ended_restarted:raise ValueError('ENDED_MEDIA_RESTART_REFUSED')
        return True
    def revalidate_prepared(self):
        self.called('revalidate')
        extension=load_extension(self.legacy_import_binding,state=self.state,
            identity=self.owner.identity,package=self.package)
        require_same(extension['complete_snapshot'],self.owner.current)
        if self.ended_restarted:raise ValueError('ENDED_MEDIA_RESTART_REFUSED')
        return True

class R2Continuation(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='darshan-R2-SIMULATED-');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.state=self.root/'transaction';self.state.mkdir(mode=0o700)
        self.package=self.root/'original-signed-package';self.package.mkdir(mode=0o700)
        self.key=self.root/'fixture-private-key';self.pub=self.root/'fixture-public-key'
        cmd(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',self.key])
        cmd(['openssl','pkey','-in',self.key,'-pubout','-out',self.pub])
        self.pin=sha(cmd(['openssl','pkey','-pubin','-in',self.pub,'-outform','DER']).stdout)
        self.package_pin=self.pin
        model={'site':SITE,'release':NEW,'environment':'staging','installation_scope':'fresh-replacement','from_release':OLD}
        contract={'site':SITE,'transaction_id':TX,'environment':'staging','from_release':OLD,
            'authorization':{'application_database_reinitialization':True,'dedicated_valkey_application_cache_reset':True,
                'delete_volume_objects':False,'reset_pki_trust_or_windows_profiles':False,'production_activation':False}}
        (self.package/'SINGLE_VM.json').write_bytes(raw(model));(self.package/'REPLACEMENT.json').write_bytes(raw(contract))
        (self.package/'trust').mkdir();(self.package/'trust/release-signing.pem').write_bytes(self.pub.read_bytes())
        (self.package/'checksums').mkdir();self.manifest=self.package/'checksums/PACKAGE_SHA256SUMS.txt'
        self.manifest.write_text(''.join(sha(p.read_bytes())+'  '+p.relative_to(self.package).as_posix()+'\n' for p in sorted(self.package.rglob('*')) if p.is_file()))
        cmd(['openssl','dgst','-sha256','-sign',self.key,'-out',self.package/'checksums/PACKAGE_SHA256SUMS.sig',self.manifest])
        installed=self.root/'opt/darshan/single-vm'/SITE;site_state=self.root/'var/lib/darshan/single-vm'/SITE
        installed.mkdir(parents=True);site_state.mkdir(parents=True)
        for path in self.root.rglob('*'):
            if path.is_dir():path.chmod(0o700)
        self.paths={'model':installed/'SINGLE_VM.json','manager':installed/'manage-single-vm.sh','release':site_state/'release'}
        self.old={'model':raw({'site':SITE,'release':OLD}),'manager':b'#!/bin/sh\n# old fixture','release':(OLD+'\n').encode()}
        self.new={'model':raw(model),'manager':b'#!/bin/sh\n# new guarded fixture','release':(NEW+'\n').encode()}
        for key,path in self.paths.items():path.write_bytes(self.old[key]);path.chmod(0o700 if key=='manager' else 0o600)
        self.publisher=StatePublisher(self.root,TX);metadata=self.publisher.prepare(SITE,**{'new_'+k:v for k,v in self.new.items()})
        self.identity={'transaction_id':TX,'site':SITE,'from_release':OLD,'to_release':NEW,'contract_sha256':sha(raw(contract))}
        self.baseline={key:'fixture-observation-'+key for key in LEGACY_KEYS}
        self.baseline.update(status='PASS',site=SITE,transaction_id=TX,release=NEW,from_release=OLD,
            old_database_oid=123,valkey_db_index=4,old_media_instance='ended-instance-never-restart',
            containers=[],unrelated_containers=[],preservation_file_hashes={},preservation_file_metadata={})
        self.baseline['preservation_sha256']=sha(json.dumps({'hashes':{},'metadata':{}},sort_keys=True,separators=(',',':')).encode())
        snapshot=self.state/'preservation.json';snapshot.write_bytes(raw(self.baseline));snapshot.chmod(0o600)
        self.current=copy.deepcopy(self.baseline)
        self.current.update(preservation_schema_version=1,
            volume_objects=[{'Name':'fixture-v'+str(i),'Driver':'local','Mountpoint':'/fixture/v'+str(i),
                'CreatedAt':'2026-12-01T00:00:00Z','Scope':'local','Labels':None,'Options':None} for i in range(6)],
            database_fingerprint={'status':'PASS','comparison_version':DATABASE_COMPARISON_VERSION,'database':{'oid':123},
                'schema_sha256':'3'*64,'ledger_sha256':'4'*64,'fingerprint_sha256':'5'*64})
        self.journal=self.state/'journal.json';self.host=ReadmissionHost(self);self.host.state=self.state;self.host.package=self.package
        self.host.controller_manifest_sha256=sha(self.manifest.read_bytes())
        self.transaction=ReplacementTransaction(self.journal,self.identity,self.host,self.publisher)
        record={'schema_version':1,'identity':self.identity,'database_mutation_started':False,'database_split':None,
            'metadata_committed':False,'preservation':{k:self.baseline[k] for k in ('old_database_oid','valkey_db_index','old_media_instance','preservation_sha256')},
            'new_model_sha256':metadata['files']['model']['new_sha256'],'error_class':'HostRefused'}
        self.transaction._save(record,'FAILED_PRE_DATABASE')
        self.originals={p:p.read_bytes() for p in (self.journal,snapshot,self.publisher.record)}
        hashes={k:sha(v) for k,v in zip(('journal','preservation','metadata'),self.originals.values())}
        hashes.update(site_model=sha(raw(model)),replacement_contract=sha(raw(contract)),package_manifest=sha(self.manifest.read_bytes()))
        self.policy={'schema_version':1,'kind':'LEGACY_PRE_FENCE_IMPORT','site':SITE,'environment':'staging',
            'transaction_id':TX,'from_release':OLD,'to_release':NEW,'original_hashes':hashes,'allowed_added_fields':sorted(ADDED_KEYS),
            'authorization_ref':'CONTROLLED_FIXTURE_ONLY','valid_until':'2027-01-01T00:00:00+00:00'}
    def invoke(self):
        policy=raw(self.policy);path=self.root/'policy';path.write_bytes(policy);signature=self.root/'policy.sig'
        cmd(['openssl','dgst','-sha256','-sign',self.key,'-out',signature,path])
        return import_continuation(self.transaction,policy_raw=policy,policy_signature=signature.read_bytes(),external_public_key=self.pub.read_bytes(),
            expected_policy_hash=sha(policy),expected_key_fingerprint=self.pin,expected_package_key_fingerprint=self.package_pin)
    def active(self):
        with patch.object(control.host_module,'json_file',side_effect=lambda path,**kw:json.loads(Path(path).read_bytes())):
            return control.active_controller(ReplacementTransaction(self.state/'journal.json',self.identity,self.host,self.publisher))
    def assert_originals(self,metadata=True):
        for path,data in self.originals.items():
            if metadata or path!=self.publisher.record:self.assertEqual(path.read_bytes(),data)
    def test_locked_crypto_import_active_child_apply_and_immutable_originals(self):
        child=self.invoke();self.assertEqual(child.status()['phase'],'PRE_FENCE_CONTINUATION_ADMITTED')
        self.assert_originals();self.assertEqual(self.host.calls,['observe-import','no-effects'])
        value=parse((self.state/EXTENSION_NAME).read_bytes())
        self.assertFalse(value['runtime_actions_enabled']);self.assertEqual(value['historical_added_field_values'],'UNKNOWN_NOT_CLAIMED')
        self.assertEqual((self.state/EXTENSION_NAME).stat().st_mode&0o777,0o400)
        self.assertNotIn('database',self.host.calls)
        with self.assertRaisesRegex(ReplacementTransactionRefused,'SUPERSEDED'):self.transaction.apply()
        active=self.active();self.journal=active.path;self.assertEqual(active.path,self.state/CHILD_NAME)
        result=active.apply();self.assertEqual(result['phase'],'COMMITTED')
        self.assertEqual(self.host.calls.count('database'),1);self.assertFalse(self.host.ended_restarted)
        self.assert_originals(metadata=False)
        self.assertEqual(self.active().path,active.path)
    def test_wrong_policy_binding_refused_before_child_or_effect(self):
        self.policy['transaction_id']='wrong-transaction'
        with self.assertRaisesRegex(ImportRefused,'IDENTITY_OR_OPERATION'):self.invoke()
        self.assertFalse((self.state/CHILD_NAME).exists());self.assert_originals()
    def test_import_authority_is_independent_from_original_package_signer(self):
        self.key=self.root/'separate-import-authority-key';self.pub=self.root/'separate-import-authority-public'
        cmd(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',self.key])
        cmd(['openssl','pkey','-in',self.key,'-pubout','-out',self.pub])
        self.pin=sha(cmd(['openssl','pkey','-pubin','-in',self.pub,'-outform','DER']).stdout)
        self.assertNotEqual(self.pin,self.package_pin)
        self.assertEqual(self.invoke().status()['phase'],'PRE_FENCE_CONTINUATION_ADMITTED')
        self.assert_originals()
    def test_known_field_drift_cannot_be_imported(self):
        self.current['valkey_ip']='changed'
        with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):self.invoke()
        self.assertFalse((self.state/EXTENSION_NAME).exists());self.assert_originals()
    def test_installed_metadata_mode_drift_cannot_be_imported(self):
        self.paths['manager'].chmod(0o600)
        with self.assertRaisesRegex(ImportRefused,'CURRENT_METADATA_MODE_CHANGED'):self.invoke()
        self.assertFalse((self.state/CHILD_NAME).exists());self.assert_originals()
    def test_uncertain_effect_receipt_refuses_import(self):
        record=self.transaction._load();record['effect_receipts']={'UNEXPECTED':'uncertain'};self.transaction._save(record,'FAILED_PRE_DATABASE')
        self.policy['original_hashes']['journal']=sha(self.transaction.path.read_bytes())
        with self.assertRaisesRegex(ImportRefused,'EFFECT_OR_CONTINUATION'):self.invoke()
        self.assertFalse((self.state/CHILD_NAME).exists())
    def test_started_effect_refuses_before_live_observation(self):
        record=self.transaction._load();record['last_effect']='DATABASE_REINITIALIZATION';self.transaction._save(record,'FAILED_PRE_DATABASE')
        with self.assertRaisesRegex(ReplacementTransactionRefused,'NOT_A_PROVEN'):self.invoke()
        self.assertEqual(self.host.calls,[])
    def test_post_import_drift_prevents_first_effect(self):
        child=self.invoke();self.current['database_fingerprint']['schema_sha256']='0'*64
        with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):child.apply()
        self.assertNotIn('guard',self.host.calls);self.assert_originals()
    def test_ended_media_restart_is_rejected_at_readmission(self):
        self.host.ended_restarted=True
        with self.assertRaisesRegex(ValueError,'ENDED_MEDIA_RESTART_REFUSED'):self.invoke()
        self.assertFalse(self.transaction._continuation_file().exists());self.assert_originals()
    def test_extension_tamper_refuses_every_effect(self):
        child=self.invoke();path=self.state/EXTENSION_NAME;path.chmod(0o600);path.write_bytes(path.read_bytes()+b' ')
        with self.assertRaisesRegex(ReplacementTransactionRefused,'EXTENSION.*CHANGED'):child.apply()
        self.assertNotIn('guard',self.host.calls);self.assert_originals()
    def test_wrong_active_child_path_is_never_followed(self):
        self.invoke();path=self.transaction._continuation_file();value=json.loads(path.read_bytes());value['child_path']=str(self.state/'other.json');path.write_bytes(raw(value))
        with self.assertRaisesRegex(host_module.HostRefused,'CANONICAL_ACTIVE'):self.active()
    def test_import_retry_reuses_exact_extension_after_no_effects_failure(self):
        self.host.fail='no-effects'
        with self.assertRaises(RuntimeError):self.invoke()
        extension=(self.state/EXTENSION_NAME).read_bytes();self.host.fail=None
        child=self.invoke();self.assertEqual(child.path,self.state/CHILD_NAME)
        self.assertEqual((self.state/EXTENSION_NAME).read_bytes(),extension);self.assert_originals()
    def test_concurrent_parent_blocks_import_before_observation(self):
        with self.transaction._locked():
            with self.assertRaises(BlockingIOError):self.invoke()
        self.assertEqual(self.host.calls,[]);self.assert_originals()
    def test_bootstrap_admission_reads_active_child_phase(self):
        child=self.invoke();record=child._load();record.update(database_mutation_started=True,database_split={'old_oid':123,'new_oid':456})
        child._save(record,'BOOTSTRAP_FRESH_ROLES_STARTED')
        manifest=sha(self.manifest.read_bytes());sealed=self.state/('package-'+manifest)
        import shutil
        shutil.copytree(self.package,sealed);self.host.package=sealed
        ordinary={'version':1,'deployment_id':SITE,'generation':'one','epoch':'fixture-epoch'}
        admission={'manifest_sha256':manifest,'old_oid':123,'new_oid':456,'transaction_id':TX,'site':SITE,'release':NEW,'live_authority':{'epoch_id':'fixture-live'}}
        b={'containers':[{'name':'fixture-postgres'}],'ordinary_authority':ordinary,'live_authority':admission['live_authority']}
        self.host._bound=lambda:b
        self.host._current_site_containers=lambda:[('data',{'Name':'/fixture-postgres','HostConfig':{'RestartPolicy':{'Name':'no'}}})]
        self.host.verify_database_split=lambda split:split=={'old_oid':123,'new_oid':456}
        def get(path,**kwargs):
            if path.name=='bootstrap-admission.json':return admission
            if path.name=='ordinary-authority.json':return ordinary
            if path.name=='update-maintenance.json':return {'site':SITE,'transaction_id':TX}
            return json.loads(Path(path).read_bytes())
        with patch.object(control.host_module,'staging_identity'),patch.object(control.host_module,'json_file',side_effect=get),patch.object(control,'open_controller',side_effect=lambda *args:(self.active(),self.host)):
            # Real apply owns this lock while its child bootstrap process calls
            # admission. Selection must only read the atomically saved journal.
            with child._locked():
                self.assertEqual(control.validate_bootstrap_admission(self.state,sealed)['status'],'PASS')
            self.assertEqual(self.transaction._load()['phase'],'FAILED_PRE_DATABASE')
            self.assertEqual(self.host.active_journal_path,child.path)

class BootstrapRouting(unittest.TestCase):
    def test_import_observer_never_stages_or_creates_missing_original_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            adapter=host_module.LinuxReplacementHost('/fixture','a'*64)
            adapter.state=Path(tmp);adapter.held=True
            adapter.contract={'retired_database':'retired_fixture','failed_database':'failed_fixture'}
            adapter.postgres_before={'other_databases':[{'name':'postgres','oid':1}]}
            seen=[]
            def probe():
                self.assertTrue(adapter.read_only_admission);seen.append('probe')
            def capture(**kwargs):
                self.assertTrue(adapter.read_only_admission);self.assertEqual(kwargs,{'observe_only':True});return {'fixture':True}
            with patch.object(adapter,'_verify_unit',side_effect=probe),patch.object(adapter,'_actual_admission',side_effect=probe),patch.object(adapter,'capture_preservation',side_effect=capture),patch.object(adapter,'_stage',side_effect=AssertionError('No staging allowed')):
                self.assertEqual(adapter.observe_legacy_import(),{'fixture':True})
                self.assertFalse(adapter.read_only_admission);self.assertEqual(seen,['probe','probe'])
                (adapter.state/'database-split.json').write_text('{}')
                with self.assertRaisesRegex(host_module.HostRefused,'EFFECT_SIDECAR'):adapter.observe_legacy_import()
    def test_original_bootstrap_remains_unchanged_and_both_guards_route_current(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);root.chmod(0o700);package=root/'original';package.mkdir(mode=0o700)
            source='#!/bin/bash\ncd "$(dirname "$0")"\n'+('python3 ./replacement_host.py check-bootstrap-admission --state "$state" --package "$package_root"\n'*2)
            original=package/'activate-replacement-database.sh';original.write_text(source);original.chmod(0o600)
            adapter=host_module.LinuxReplacementHost(package,'a'*64);adapter.package=package;adapter.state=root;adapter.held=True
            adapter.legacy_import_binding={'path':str(root/EXTENSION_NAME),'sha256':'b'*64};adapter.active_journal_path=root/CHILD_NAME;adapter.contract={'transaction_id':TX}
            def read(path,**kwargs):return Path(path).read_bytes()
            with patch.object(host_module,'read',side_effect=read),patch.object(adapter,'_bound',return_value={}):
                target,receipt=adapter._active_bootstrap_entry()
                self.assertEqual(original.read_text(),source)
                rendered=target.read_text();self.assertEqual(rendered.count('python3 -I '),2);self.assertIn(str(HERE/'replacement_host.py'),rendered)
                self.assertEqual(adapter._active_bootstrap_entry(),(target,receipt))
                original.write_text(source+'\npython3 ./replacement_host.py check-bootstrap-admission --state "$state" --package "$package_root"\n')
                with self.assertRaisesRegex(host_module.HostRefused,'ANCHORS_CHANGED'):adapter._active_bootstrap_entry()

if __name__=='__main__':unittest.main()

#!/usr/bin/env python3
"""Owned local fixtures only. No service, Docker, database or player operations."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('update',HERE/'single_vm_update.py')
u=importlib.util.module_from_spec(spec);spec.loader.exec_module(u)

def fixtures():
    volumes=['fixture-'+r for r in u.ROLES]
    old={'site':'fixture','release':'old','address':'192.0.2.1','volumes':volumes}
    candidate={**old,'release':'new','installation_scope':'update','volume_provisioning_mode':'require-existing'}
    inventory={'installed_sites':[{'files':[{'path':'/var/lib/darshan/single-vm/fixture/release','release':'old'},{'path':'/opt/darshan/single-vm/fixture/SINGLE_VM.json','model':old}]}],
               'containers':[{'project':'darshan-fixture-'+r,'working_dir':'/opt/darshan/old/'+r,'mounts':[{'Type':'volume','Name':volumes[i]}]} for i,r in enumerate(u.ROLES)]}
    return candidate,inventory

class Admission(unittest.TestCase):
    def test_malformed_inventory_has_no_admission(self):
        for c,i in [(None,{}),({},[]),({}, {'containers':[None]}),({}, {'installed_sites':[{'files':[None]}]}),({}, {'installed_sites':[{'files':[{'model':'wrong'}]}]}),({}, {'installed_sites':[{'files':[{'release':123}]}]})]:
            with self.assertRaises(u.Refused):u.analyze(c,i)
        c,i=fixtures();i['installed_sites'][0]['files'][1]['model']['volumes']=[{}]*6
        self.assertEqual(u.analyze(c,i)['status'],'BLOCKED')
    def test_complete_offline_plan_never_grants_activation(self):
        c,i=fixtures();r=u.analyze(c,i);self.assertEqual(r['status'],'PASS');self.assertFalse(r['activation_allowed']);self.assertIn('SIGNED_RESTORE_EVIDENCE_AND_RECOVERY_POLICY',r['pending_activation_gates'])
    def test_copied_directory_is_not_installation(self):
        c,i=fixtures();i['installed_sites']=[];i['release_directories']=[{'directory':'/opt/darshan/old'}];r=u.analyze(c,i);self.assertEqual(r['status'],'BLOCKED');self.assertIn('EXACT_INSTALLED_RELEASE_MARKER_REQUIRED',r['blockers'])
    def test_fresh_candidate_not_update(self):
        c,i=fixtures();c['installation_scope']='fresh-install-only';self.assertIn('UPDATE_SCOPED_PACKAGE_REQUIRED',u.analyze(c,i)['blockers'])
    def test_require_existing_is_mandatory(self):
        c,i=fixtures();c['volume_provisioning_mode']='create';self.assertIn('REQUIRE_EXISTING_VOLUMES_REQUIRED',u.analyze(c,i)['blockers'])
    def test_site_volume_or_address_change_refused(self):
        for field,value in [('site','other'),('address','192.0.2.2'),('volumes',['replacement']*6),('release','old')]:
            with self.subTest(field=field):
                c,i=fixtures();c[field]=value;self.assertEqual(u.analyze(c,i)['status'],'BLOCKED')
    def test_stale_installed_metadata_and_mixed_cohort_refused(self):
        for mutate in ['marker','working_dir','missing_mount','missing_role']:
            c,i=fixtures()
            if mutate=='marker':i['installed_sites'][0]['files'][0]['release']='unexpected'
            if mutate=='working_dir':i['containers'][0]['working_dir']='/opt/darshan/new/data'
            if mutate=='missing_mount':i['containers'][0]['mounts']=[]
            if mutate=='missing_role':i['containers'].pop()
            self.assertEqual(u.analyze(c,i)['status'],'BLOCKED',mutate)

class Journal(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name);self.root.chmod(0o700);self.j=u.Journal(self.root/'journal');self.identity={'site':'fixture','from_release':'old','to_release':'new','manifest_sha256':'a'*64}
    def tearDown(self):self.tmp.cleanup()
    def test_ordered_completion_and_resume_preserves_identity(self):
        self.j.create(self.identity)
        for phase in u.PHASES[1:]:
            self.j=u.Journal(self.j.path);self.j.advance(phase,self.identity)
        self.assertEqual([e['phase'] for e in self.j.read()],list(u.PHASES))
        with self.assertRaises(u.Refused):self.j.advance('FAILED',self.identity)
    def test_no_overwrite_out_of_order_or_changed_identity(self):
        self.j.create(self.identity)
        with self.assertRaises(FileExistsError):self.j.create(self.identity)
        for phase,identity in [('MIGRATED',self.identity),('STAGED',{**self.identity,'to_release':'other'})]:
            with self.assertRaises(u.Refused):self.j.advance(phase,identity)
        self.assertEqual(len(self.j.read()),1)
    def test_failures_before_migration_do_not_claim_rollback(self):
        self.j.create(self.identity);self.j.advance('STAGED',self.identity);self.j.advance('FAILED',self.identity);self.assertEqual(self.j.read()[-1]['phase'],'FAILED_PRE_MIGRATION')
    def test_migration_uncertainty_always_requires_recovery(self):
        self.j.create(self.identity)
        for phase in u.PHASES[1:u.PHASES.index('MIGRATION_STARTED')+1]:self.j.advance(phase,self.identity)
        with self.assertRaises(u.Refused):self.j.advance('FAILED_PRE_MIGRATION',self.identity)
        self.j.advance('FAILED',self.identity);self.assertEqual(self.j.read()[-1]['phase'],'RECOVERY_REQUIRED')
    def test_corruption_and_torn_write_fail_closed(self):
        self.j.create(self.identity);good=self.j.path.read_bytes()
        for value in [good[:-1],good.replace(b'PLANNED',b'MIGRATED'),b'{}\n',b'null\n',b'1\n',b'"text"\n',b'[]\n']:
            self.j.path.write_bytes(value)
            with self.assertRaises(u.Refused):self.j.read()
        self.j.path.write_bytes(good);self.assertEqual(len(self.j.read()),1)
    def test_unprotected_directory_symlink_hardlink_refused(self):
        self.root.chmod(0o755)
        with self.assertRaises(u.Refused):self.j.create(self.identity)
        self.root.chmod(0o700);self.j.create(self.identity)
        link=self.root/'link';link.symlink_to(self.j.path)
        with self.assertRaises(OSError):u.Journal(link).read()
        os.link(self.j.path,self.root/'hardlink')
        with self.assertRaises(u.Refused):self.j.read()
    def test_second_writer_cannot_bypass_lock(self):
        self.j.create(self.identity);fd=self.j._open()
        try:
            result=subprocess.run(['python3',str(HERE/'single_vm_update.py'),'status','--journal',str(self.j.path)],capture_output=True,text=True)
            self.assertNotEqual(result.returncode,0);self.assertFalse(json.loads(result.stdout)['activation_allowed'])
        finally:os.close(fd)

class PackageVerification(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory();cls.root=Path(cls.tmp.name);(cls.root/'trust').mkdir();(cls.root/'checksums').mkdir();cls.key=cls.root/'fixture-only-private-key'
        subprocess.run(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',str(cls.key)],check=True,capture_output=True)
        subprocess.run(['openssl','pkey','-in',str(cls.key),'-pubout','-out',str(cls.root/'trust/release-signing.pem')],check=True,capture_output=True)
        cls.fingerprint=hashlib.sha256(subprocess.run(['openssl','pkey','-pubin','-in',str(cls.root/'trust/release-signing.pem'),'-outform','DER'],check=True,capture_output=True).stdout).hexdigest()
    @classmethod
    def tearDownClass(cls):cls.tmp.cleanup()
    def prepare(self,line=None):
        (self.root/'SINGLE_VM.json').write_text('{}');self.manifest=self.root/'checksums/PACKAGE_SHA256SUMS.txt';self.manifest.write_text(line or u.sha_file(self.root/'SINGLE_VM.json')+'  SINGLE_VM.json\n')
        subprocess.run(['openssl','dgst','-sha256','-sign',str(self.key),'-out',str(self.root/'checksums/PACKAGE_SHA256SUMS.sig'),str(self.manifest)],check=True,capture_output=True)
        return u.sha_file(self.manifest)
    def test_signature_and_pin_before_payload(self):
        h=self.prepare();self.assertEqual(u.verify_package(self.root,h,self.fingerprint)['status'],'PASS')
        with self.assertRaises(u.Refused):u.verify_package(self.root,'0'*64,self.fingerprint)
        with self.assertRaises(u.Refused):u.verify_package(self.root,h,u.PIN)
        (self.root/'SINGLE_VM.json').write_text('tamper')
        with self.assertRaises(u.Refused):u.verify_package(self.root,h,self.fingerprint)
    def test_signed_traversal_duplicate_and_missing_model_refused(self):
        for line in ['a'*64+'  ../escape\n','a'*64+'  /etc/passwd\n',u.sha_file(self.root/'SINGLE_VM.json')+'  SINGLE_VM.json\n'+u.sha_file(self.root/'SINGLE_VM.json')+'  SINGLE_VM.json\n','']:
            if line=='':line='a'*64+'  missing\n'
            h=self.prepare(line)
            with self.assertRaises(u.Refused):u.verify_package(self.root,h,self.fingerprint)
    def test_signature_corruption_refused(self):
        h=self.prepare();(self.root/'checksums/PACKAGE_SHA256SUMS.sig').write_bytes(b'broken')
        with self.assertRaises(u.Refused):u.verify_package(self.root,h,self.fingerprint)

class MaintenanceFence(unittest.TestCase):
    def test_fence_is_checked_under_global_lifecycle_lock(self):
        source=(HERE/'manage-single-vm.sh').read_text()
        self.assertGreater(source.index('require_no_update_maintenance "$action"'),source.index('flock -n 8'))
    def test_start_restart_blocked_but_scoped_stop_remains_available(self):
        source=(HERE/'manage-single-vm.sh').read_text();function='require_no_update_maintenance() {'+source.split('require_no_update_maintenance() {',1)[1].split('\n}',1)[0]+'\n}\n'
        with tempfile.TemporaryDirectory() as d:
            marker=Path(d)/'fence'
            for kind in ('absent','file','dangling-link','directory'):
                if kind=='file':marker.write_text('{}')
                if kind=='dangling-link':marker.unlink();marker.symlink_to(Path(d)/'missing')
                if kind=='directory':marker.unlink();marker.mkdir()
                for action in ('start','restart','stop','status'):
                    r=subprocess.run(['bash','-c',function+'require_no_update_maintenance "$1" "$2"','fixture',action,str(marker)],capture_output=True)
                    self.assertEqual(r.returncode==0,kind=='absent' or action in ('stop','status'),(kind,action,r.stderr))

if __name__=='__main__':unittest.main()

#!/usr/bin/env python3
import importlib.util,json,os,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).parent))
import replacement_host as host
import replacement_control as control
class PermissionTests(unittest.TestCase):
 def test_exact_rejected_path_and_mode_without_contents(self):
  with tempfile.TemporaryDirectory() as tmp:
   p=Path(tmp)/'ROLE_MANIFEST.sha256';p.write_text('DO_NOT_LOG_CONTENT');p.chmod(0o664)
   with self.assertRaisesRegex(host.HostRefused,'UNSAFE_HOST_INPUT:path='+str(p)+'.*mode=0664') as e:host.read(p,owner=os.getuid())
   self.assertNotIn('DO_NOT_LOG_CONTENT',str(e.exception))
   p.chmod(0o640);self.assertEqual(host.read(p,owner=os.getuid()),b'DO_NOT_LOG_CONTENT')
   with self.assertRaises(host.HostRefused):host.read(p,owner=os.getuid(),private=True)
 def test_private_and_write_guards_unchanged(self):
  with tempfile.TemporaryDirectory() as tmp:
   p=Path(tmp)/'secret';p.write_bytes(b'x')
   for mode in (0o660,0o666,0o622):
    p.chmod(mode)
    with self.assertRaises(host.HostRefused):host.read(p,owner=os.getuid())
   p.chmod(0o600);self.assertEqual(host.read(p,owner=os.getuid(),private=True),b'x')
 def test_runtime_secret_requires_exact_mode_owner_and_group(self):
  import types
  with tempfile.TemporaryDirectory() as tmp:
   p=Path(tmp)/'secret';p.write_bytes(b'x')
   with patch('grp.getgrnam',return_value=types.SimpleNamespace(gr_gid=os.getgid())):
    for mode in (0o600,0o640):
     p.chmod(mode)
     with patch.object(host,'read',wraps=lambda path: b'x'):
      self.assertEqual(host.read_runtime_secret(p),b'x')
    for mode in (0o660,0o644,0o666):
     p.chmod(mode)
     with self.assertRaises(host.HostRefused):host.read_runtime_secret(p)
   p.chmod(0o640)
   with patch('grp.getgrnam',return_value=types.SimpleNamespace(gr_gid=os.getgid()+1)):
    with self.assertRaises(host.HostRefused):host.read_runtime_secret(p)
 @unittest.skipUnless(os.geteuid()==0,'Run in isolated root container')
 def test_partial_stage_continuation_and_journal_stop(self):
  import shutil
  tx='permission-test';manifest='a'*64
  state=Path('/var/lib/darshan/single-vm')/host.SITE/'replacement-transactions'/tx
  state.mkdir(parents=True,mode=0o700);state.chmod(0o700)
  with tempfile.TemporaryDirectory() as tmp:
   package=Path(tmp)/'corrected';package.mkdir()
   model={'site':host.SITE,'address':host.ADDRESS,'environment':'staging','installation_scope':'fresh-replacement','from_release':host.OLD_RELEASE,'release':'permission-test-new'}
   contract={'site':host.SITE,'address':host.ADDRESS,'environment':'staging','from_release':host.OLD_RELEASE,'transaction_id':tx}
   for name,value in [('SINGLE_VM.json',model),('REPLACEMENT.json',contract)]:
    (package/name).write_text(json.dumps(value))
   (package/'checksums').mkdir();(package/'checksums/PACKAGE_SHA256SUMS.txt').write_text('a'*64+'  SINGLE_VM.json\n')
   shutil.copytree(package,state/'package')
   original=(state/'package/SINGLE_VM.json').read_bytes()
   with patch.object(control.host_module,'staging_identity'),patch.object(control,'verify_package'):
    engine,adapter=control.open_controller(package,manifest)
    self.assertIsNone(adapter.package)
    (state/'journal.json').write_text('{}');(state/'journal.json').chmod(0o600)
    with self.assertRaisesRegex(host.HostRefused,'JOURNALLED_TRANSACTION_REQUIRES_ORIGINAL_PACKAGE_RECOVERY'):control.open_controller(package,manifest)
    shutil.copytree(package,state/('package-'+manifest))
    engine,adapter=control.open_controller(package,manifest)
    self.assertEqual(adapter.package,state/('package-'+manifest))
    self.assertEqual((state/'package/SINGLE_VM.json').read_bytes(),original)
   shutil.rmtree(state)
if __name__=='__main__':unittest.main()

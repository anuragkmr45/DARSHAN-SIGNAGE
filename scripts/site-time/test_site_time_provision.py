"""SIMULATED Linux platform paths/ownership/services only; never provisions the host OS."""
import hashlib
import importlib.util
import json
import os
import pathlib
import stat
import tempfile
import types
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('site_time_provision_test_module',pathlib.Path(__file__).with_name('site_time.py'))
st=importlib.util.module_from_spec(spec);spec.loader.exec_module(st)
Path=pathlib.Path

class ProvisionTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(prefix='darshan-provision-simulated-');self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name)
  def mapped(value):
   value=str(value)
   if any(value==p or value.startswith(p+'/') for p in ['/etc','/var/lib/darshan','/usr/local/lib/darshan']):return self.root/value.lstrip('/')
   return Path(value)
  self.mapped=mapped
  def owned(value):
   p=mapped(value)
   if not p.is_relative_to(self.root):raise st.TimeFault('SIMULATED_PATH_NOT_OWNED')
   for node in [p,*p.parents]:
    if not node.is_relative_to(self.root):break
    mode=node.lstat().st_mode
    if stat.S_ISLNK(mode) or mode&0o022:raise st.TimeFault('UNPROTECTED_PATH')
   return p
  for directory in ['/etc/chrony','/etc/systemd/system','/var/lib/darshan/site-time','/usr/local/lib/darshan/site-time']:
   mapped(directory).mkdir(parents=True,exist_ok=True)
  mapped('/etc/chrony/chrony.conf').write_bytes(b'original chrony\n')
  for p in self.root.rglob('*'):p.chmod(0o755 if p.is_dir() else 0o644)
  self.config={'schema_version':1,'revision':'r1','site_id':'owned-fixture','expected_source':'192.168.50.10','health_file':'/var/lib/darshan/site-time/health.json','max_offset_ms':500,'max_error_bound_ms':500,'max_sample_age_ms':90000}
  self.calls=[]
  def execute(args):self.calls.append(args);return 'fixture-public-key\n' if args[0]=='openssl' else ''
  for name,value in [('pathlib',types.SimpleNamespace(Path=mapped)),('protected',owned),('execute',execute)]:
   patcher=patch.object(st,name,value);patcher.start();self.addCleanup(patcher.stop)
  for target,value in [(st.os,'geteuid'),(st.shutil,'which')]:
   patcher=patch.object(target,value,return_value=0 if value=='geteuid' else '/owned/tool');patcher.start();self.addCleanup(patcher.stop)
  patcher=patch.object(st,'private_addresses',return_value=[(2,'192.168.50.10')]);patcher.start();self.addCleanup(patcher.stop)
  patcher=patch.object(st.subprocess,'run',return_value=types.SimpleNamespace(returncode=1,stdout='disabled\n',stderr=''));patcher.start();self.addCleanup(patcher.stop)
 def snapshot(self):return {str(p.relative_to(self.root)):(hashlib.sha256(p.read_bytes()).hexdigest(),stat.S_IMODE(p.stat().st_mode)) for p in self.root.rglob('*') if p.is_file() and not p.is_symlink()}
 def apply(self,config=None):return st.provision_linux(config or self.config,'client',None,True)
 def server_config(self):
  key=self.root/'fixture.key';key.write_text('SIMULATED key');key.chmod(0o600)
  cert=self.root/'fixture.crt';cert.write_text('SIMULATED certificate');cert.chmod(0o644)
  return {**self.config,'health_server':{'id':'owned-server','role':'server','bind':'192.168.50.10','port':8123,'private_key_file':str(key),'certificate_file':str(cert)}}
 def test_missing_server_fields_fail_before_any_file_or_service_mutation(self):
  before=self.snapshot()
  self.assertRaises(st.TimeFault,self.apply,{**self.config,'health_server':{'id':'incomplete'}})
  self.assertEqual(self.snapshot(),before);self.assertEqual(self.calls,[])
 def test_missing_server_key_fails_before_any_file_or_service_mutation(self):
  config=self.server_config();Path(config['health_server']['private_key_file']).unlink();before=self.snapshot()
  self.assertRaises((st.TimeFault,OSError),self.apply,config)
  self.assertEqual(self.snapshot(),before);self.assertEqual(self.calls,[])
 def test_unsafe_unit_and_library_paths_fail_before_mutation(self):
  for kind in ('unit-symlink','library-writable'):
   with self.subTest(kind=kind):
    target=self.mapped('/etc/systemd/system/darshan-site-time.service') if kind=='unit-symlink' else self.mapped('/usr/local/lib/darshan/site-time')
    if kind=='unit-symlink':target.symlink_to(self.mapped('/etc/chrony/chrony.conf'))
    else:target.chmod(0o777)
    before=self.snapshot()
    self.assertRaises(st.TimeFault,self.apply)
    self.assertEqual(self.snapshot(),before);self.assertEqual(self.calls,[])
    if kind=='unit-symlink':target.unlink()
    else:target.chmod(0o755)
 def test_atomic_outputs_full_backup_and_repeat_apply(self):
  config=self.server_config();old=self.mapped('/usr/local/lib/darshan/site-time/site_time.py');old.write_bytes(b'old collector');old.chmod(0o700)
  first=self.apply(config);manifest_path=Path(first['backup'])/'manifest.json'
  self.assertTrue(manifest_path.is_file())
  manifest=json.loads(manifest_path.read_text());self.assertEqual(manifest['state'],'COMPLETE')
  files={entry['path']:entry for entry in manifest['files']}
  self.assertEqual(Path(files[str(old)]['backup_file']).read_bytes(),b'old collector')
  self.assertEqual(files[str(old)]['mode_before'],0o700)
  self.assertEqual(self.mapped('/etc/chrony/chrony.conf').read_text(),first['chrony_config'])
  self.assertTrue(self.mapped('/etc/systemd/system/darshan-site-time-health.service').is_file())
  self.assertEqual(stat.S_IMODE(old.stat().st_mode),0o755)
  second=self.apply(config);self.assertNotEqual(first['backup'],second['backup'])
  self.assertEqual(json.loads(manifest_path.read_text())['state'],'COMPLETE')
  self.assertEqual(Path(files[str(old)]['backup_file']).read_bytes(),b'old collector')
 def test_interrupted_replace_keeps_original_file_and_durable_recovery_manifest(self):
  target=self.mapped('/etc/chrony/chrony.conf');original=target.read_bytes();replace=st.os.replace
  def fail_one(source,destination):
   if Path(destination)==target:raise OSError('SIMULATED interrupted replacement')
   return replace(source,destination)
  with patch.object(st.os,'replace',side_effect=fail_one):self.assertRaises(OSError,self.apply)
  self.assertEqual(target.read_bytes(),original)
  manifests=list(self.root.rglob('manifest.json'));self.assertEqual(len(manifests),1)
  manifest=json.loads(manifests[0].read_text());self.assertEqual(manifest['state'],'FAILED')
  entry=next(x for x in manifest['files'] if x['path']==str(target));self.assertEqual(Path(entry['backup_file']).read_bytes(),original)
  self.assertEqual(self.calls,[])
 def test_partial_interruption_is_reported_and_reapply_keeps_failed_backup(self):
  chrony=self.mapped('/etc/chrony/chrony.conf');original=chrony.read_bytes();cfg=self.mapped('/etc/darshan/site-time.json');replace=st.os.replace
  def fail_config(source,destination):
   if Path(destination)==cfg:raise OSError('SIMULATED second-file interruption')
   return replace(source,destination)
  with patch.object(st.os,'replace',side_effect=fail_config):self.assertRaises(OSError,self.apply)
  failed_path=next(self.root.rglob('manifest.json'));failed=json.loads(failed_path.read_text())
  self.assertEqual(failed['state'],'FAILED');self.assertEqual(failed['written_files'],[str(chrony)]);self.assertEqual(failed['pending_file'],str(cfg));self.assertEqual(self.calls,[])
  prior=next(x for x in failed['files'] if x['path']==str(chrony));self.assertEqual(Path(prior['backup_file']).read_bytes(),original)
  resumed=self.apply();self.assertEqual(resumed['state'],'COMPLETE');self.assertEqual(json.loads(failed_path.read_text())['state'],'FAILED')
 def test_service_failure_is_not_reported_as_complete(self):
  def failed_service(args):
   self.calls.append(args)
   if args==['systemctl','restart','chrony']:raise st.TimeFault('SIMULATED service failure')
   return ''
  with patch.object(st,'execute',side_effect=failed_service):self.assertRaises(st.TimeFault,self.apply)
  record=json.loads(next(self.root.rglob('manifest.json')).read_text())
  self.assertEqual(record['state'],'FAILED');self.assertEqual(record['pending_service_action'],['systemctl','restart','chrony'])
  self.assertEqual(record['service_actions'],[['systemctl','daemon-reload']]);self.assertEqual(len(record['written_files']),len(record['files']))
 def test_core_client_without_health_server_stays_supported(self):
  result=self.apply();self.assertFalse(self.mapped('/etc/systemd/system/darshan-site-time-health.service').exists());self.assertIn('backup',result)

if __name__=='__main__':unittest.main()

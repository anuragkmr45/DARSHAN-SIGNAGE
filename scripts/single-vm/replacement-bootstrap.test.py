"""Pure rendering/validation regressions; no native service qualification."""
import importlib.util
from pathlib import Path
import subprocess,tempfile,unittest
import types,sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import replacement_control as control
from unittest.mock import patch
HERE=Path(__file__).resolve().parent

def load(name,file):
 s=importlib.util.spec_from_file_location(name,HERE/file);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m
render=load('bootstrap_render','render-replacement-bootstrap.py')
private=load('preserved_live','check-preserved-live-inputs.py')
class Bootstrap(unittest.TestCase):
 def test_canonical_extraction_retains_backend_guard_and_excludes_publication(self):
  source=(HERE/'install-single-vm.sh').read_text();result=render.render(source)
  self.assertIn('./finalize-install.sh',result);self.assertIn('.run.mode == "INSTALL"',result)
  self.assertNotIn('systemctl start "darshan-single-vm-',result)
  self.assertNotIn('install -m 0640 SINGLE_VM.json',result)
  self.assertLess(result.index('check-bootstrap-admission'),result.index('for role in data valkey'))
  self.assertLess(result.index('check-preserved-live-inputs.py'),result.index('touch "$state/live-provisioned"'))
  self.assertEqual(result.count('check-bootstrap-admission --state'),2)
  self.assertLess(result.index('for role in data valkey'),result.rindex('check-bootstrap-admission --state'))
  self.assertLess(result.rindex('check-bootstrap-admission --state'),result.index('backend_state='))
  r=subprocess.run(['bash','-n'],input=result,text=True,capture_output=True);self.assertEqual(r.returncode,0,r.stderr)
 def test_anchor_drift_refuses_instead_of_guessing(self):
  with self.assertRaisesRegex(ValueError,'CANONICAL_BOOTSTRAP_ANCHORS_CHANGED'):render.render('# changed installer')
 def test_boolean_authority_version_refused_without_touching_secrets(self):
  import hashlib,json
  raw=json.dumps({'version':True,'epoch_id':'40fb31ed-39ea-4976-abb2-30d0e30ddb28','authority_secret':'never-read'}).encode()
  with patch.object(private.os,'geteuid',return_value=0),patch.object(private,'read',return_value=raw):
   with self.assertRaisesRegex(ValueError,'AUTHORITY_IDENTITY_CHANGED'):
    private.validate('pxe-drdo-single','40fb31ed-39ea-4976-abb2-30d0e30ddb28',hashlib.sha256(raw).hexdigest())
 def test_actual_restart_readback_required_before_bootstrap(self):
  state=Path('/owned-fixture/state');package=state/('package-'+'a'*64);site=control.host_module.SITE
  raw={'manifest_sha256':'a'*64,'old_oid':1,'new_oid':2,'transaction_id':'tx','site':site,'release':'new','live_authority':{'epoch_id':'epoch'}}
  ordinary={'version':1,'deployment_id':site,'generation':'1','epoch':'epoch'}
  record={'phase':'BOOTSTRAP_FRESH_ROLES_STARTED','database_mutation_started':True,'database_split':{'old_oid':1,'new_oid':2}}
  engine=types.SimpleNamespace(_load=lambda:record,_require_effect_authority=lambda value:None,
      identity={'transaction_id':'tx','to_release':'new'},site=site)
  item={'Name':'/owned-postgres','HostConfig':{'RestartPolicy':{'Name':'no'}}}
  b={'containers':[{'name':'owned-postgres'}],'live_authority':raw['live_authority'],'ordinary_authority':ordinary}
  adapter=types.SimpleNamespace(state=state,package=package,_bound=lambda:b,_current_site_containers=lambda:[('data',item)],verify_database_split=lambda split:True)
  def get(path,**kwargs):
   return raw if path.name=='bootstrap-admission.json' else ordinary if path.name=='ordinary-authority.json' else {'site':site,'transaction_id':'tx'}
  with patch.object(control.host_module,'staging_identity'),patch.object(control.host_module,'json_file',side_effect=get),patch.object(control,'open_controller',return_value=(engine,adapter)):
   self.assertEqual(control.validate_bootstrap_admission(state,package)['status'],'PASS')
   item['HostConfig']['RestartPolicy']['Name']='unless-stopped'
   with self.assertRaisesRegex(control.host_module.HostRefused,'ACTUAL_BOOTSTRAP_RESTART_FENCE_NOT_NO'):
    control.validate_bootstrap_admission(state,package)
   record['phase']='PREPARED'
   with self.assertRaisesRegex(control.host_module.HostRefused,'BOOTSTRAP_JOURNAL_BINDING_REQUIRED'):
    control.validate_bootstrap_admission(state,package)
if __name__=='__main__':unittest.main()

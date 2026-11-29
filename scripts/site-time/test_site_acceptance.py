import importlib.util,pathlib,json,unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('acceptance',pathlib.Path(__file__).with_name('site_acceptance.py'));a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
def inventory():
 h=[]
 for role in sorted(a.ROLES)+['receiver']:
  kinds=sorted(a.REQUIRED|({'signed_media_transfer'} if role=='receiver' else set()));h.append({'id':role,'role':role,'checks':[{'kind':k,'argv':['installed-approved-probe',k]} for k in kinds]})
 return {'schema_version':1,'site_id':'synthetic-only','approved_time_source':'192.168.50.10','hosts':h}
def probe(c):
 out={'kind':c['kind'],'status':'PASS'}
 if c['kind']=='time_health':out['time_health']={'schema_version':1,'config_revision':'site-1','status':'healthy','utc_accuracy':'site-relative','expected_source':'192.168.50.10','actual_source':'192.168.50.10','offset_ms':0,'error_bound_ms':1,'sample_age_ms':1,'host_boot_id':'boot','dependency_health':[{'id':role,'role':role,'status':'healthy'} for role in a.ROLES]}
 return out
class RunnerTests(unittest.TestCase):
 def test_receiver_cannot_opt_out_of_interactive_renderer_proof(self):
  v=inventory();check=next(c for c in v['hosts'][-1]['checks'] if c['kind']=='application_readiness');check['requires_renderer']=False
  a.validate_inventory(v);self.assertTrue(check['requires_renderer'])
  with patch.object(a.subprocess,'run') as run:
   run.return_value.returncode=0;run.return_value.stdout=b'{"status":"PASS","application_ready":true,"renderer_ready":false}';run.return_value.stderr=b''
   self.assertEqual(a.run_check(check)['reason'],'RENDERER_PROOF_REQUIRED')
 def test_restart_status_without_new_instance_is_not_proof(self):
  for proof in ({'status':'PASS'},{'status':'PASS','before_instance':'same','after_instance':'same','reconnected':True}):
   with patch.object(a.subprocess,'run') as run:
    run.return_value.returncode=0;run.return_value.stdout=json.dumps(proof).encode();run.return_value.stderr=b''
    self.assertEqual(a.run_check({'kind':'restart','argv':['approved-probe']})['reason'],'RESTART_AND_RECONNECT_PROOF_REQUIRED')

 def test_requires_six_actual_role_inventory_and_recipient(self):
  v=inventory();v['hosts']=v['hosts'][:-1];self.assertRaises(a.GateError,a.validate_inventory,v)
  v=inventory();v['hosts']=v['hosts'][1:];self.assertRaises(a.GateError,a.validate_inventory,v)
 def test_missing_probe_cannot_activate(self):
  v=inventory();v['hosts'][-1]['checks']=[x for x in v['hosts'][-1]['checks'] if x['kind']!='signed_media_transfer'];self.assertRaises(a.GateError,a.validate_inventory,v)
 def test_failed_required_gate_blocks_activation(self):
  def fail(c):return {'kind':c['kind'],'status':'FAIL'} if c['kind']=='signed_media_transfer' else probe(c)
  self.assertFalse(a.accept(inventory(),runner=fail)['activation_allowed'])
 def test_wrong_source_and_pairwise_offset_fail(self):
  def wrong(c):
   v=probe(c)
   if c['kind']=='time_health':v['time_health']['actual_source']='192.168.50.99'
   return v
  self.assertFalse(a.accept(inventory(),runner=wrong)['activation_allowed'])
 def test_success_is_not_release_or_physical_display_approval(self):
  v=a.accept(inventory(),runner=probe);self.assertTrue(v['activation_allowed']);self.assertFalse(v['release_approved']);self.assertEqual(v['physical_display_qualification'],'NOT RUN')
 def test_restart_is_opt_in_and_requires_post_restart_proof(self):
  v=inventory();self.assertFalse(a.accept(v,runner=probe,allow_restart=True)['activation_allowed'])
  for h in v['hosts']:h['restart_check']={'kind':'restart','argv':['approved-restart-probe']}
  out=a.accept(v,runner=probe,allow_restart=True);self.assertTrue(out['activation_allowed']);self.assertEqual(len(out['hosts'][0]['after_restart']),len(v['hosts'][0]['checks']))
 def test_common_large_offset_cannot_pass_pairwise_gate(self):
  def far(c):
   v=probe(c)
   if c['kind']=='time_health':v['time_health']['offset_ms']=3600000
   return v
  self.assertFalse(a.accept(inventory(),runner=far)['activation_allowed'])
 def test_post_restart_wrong_source_is_rejected(self):
  v=inventory()
  for h in v['hosts']:h['restart_check']={'kind':'restart','argv':['approved-restart-probe']}
  restarted=[False]
  def changed(c):
   if c['kind']=='restart':restarted[0]=True
   out=probe(c)
   if c['kind']=='time_health' and restarted[0]:out['time_health']['actual_source']='192.168.50.99'
   return out
  self.assertFalse(a.accept(v,runner=changed,allow_restart=True)['activation_allowed'])
 def test_post_restart_offset_is_remeasured(self):
  v=inventory()
  for h in v['hosts']:h['restart_check']={'kind':'restart','argv':['approved-restart-probe']}
  restarted=[False]
  def changed(c):
   if c['kind']=='restart':restarted[0]=True
   out=probe(c)
   if c['kind']=='time_health' and restarted[0]:out['time_health']['offset_ms']=900000
   return out
  self.assertFalse(a.accept(v,runner=changed,allow_restart=True)['activation_allowed'])
 def test_tls_hostkey_bypass_refused(self):
  v=inventory();v['hosts'][0]['checks'][0]['argv']=['curl','--insecure'];self.assertRaises(a.GateError,a.validate_inventory,v)
if __name__=='__main__':unittest.main()

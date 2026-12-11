"""Actuator protocol fixtures: effects SIMULATED; native SQL/TLS separate."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('actuation',HERE/'replacement_actuation.py')
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)

class Refused(Exception):pass
class Fixture(a.ReplacementActuation):
 def __init__(self,root):
  self.held=True;self.package=Path(root);self.state=Path(root);self.old=Path('/opt/darshan/old');self.new=Path('/opt/darshan/new')
  self.model={'from_release':'old'};self.commands=[];self.files={};self.changed=False
  self.contract={'application_database':'darshan','expected_database_owner':'postgres','retired_database':'retired_fixture','failed_database':'failed_fixture','expected_ended_media':{'container_id':'e'*64},'expected_volume_sources':{'darshan-pxe-drdo-single-postgres-data':'/volumes/postgres'},'authorization':{'dedicated_valkey_application_cache_reset':True}}
  self.values={};items=[]
  for index,short in enumerate(['data-postgres','data-minio','valkey-valkey','backend-api','backend-worker','media-media','data-backup']):
   cid=('e'*64) if short=='media-media' else ('%064x'%(index+1))
   item={'id':cid,'name':'darshan-pxe-drdo-single-'+short+'-1','image_id':'sha256:'+'a'*64,'mounts':[], 'restart_policy':{'Name':'no' if short=='media-media' else 'unless-stopped','MaximumRetryCount':0}}
   items.append(item);self.values[cid]={'Id':cid,'Name':'/'+item['name'],'Image':item['image_id'],'Mounts':[], 'HostConfig':{'RestartPolicy':copy.deepcopy(item['restart_policy'])},'State':{'Running':short!='media-media'}}
  self.bindings={'site':a.SITE,'release':'old','containers':items,'postgres_container_id':items[0]['id'],'old_database_oid':123,'valkey_db_index':0,'old_media_instance':'ended','preservation_sha256':'b'*64}
 def _required(self,value,reason):
  if not value:raise Refused(reason)
 def _bound(self):return self.bindings
 def _locked_effect(self):self._required(self.held,'GLOBAL_LOCK_REQUIRED');return self.bindings
 def _read_protected(self,path,**kwargs):return self.files[str(path)]
 def _save_protected(self,path,value):self.files[str(path)]=value
 def _inspect(self,cid):return self.values[cid]
 def command(self,args,**kwargs):
  self.commands.append(args)
  if args[:2]==['docker','update']:
   self.values[args[-1]]['HostConfig']['RestartPolicy']={'Name':args[2].split('=',1)[1],'MaximumRetryCount':0}
  elif args[:2]==['docker','stop']:self.values[args[-1]]['State']['Running']=False
  return ''

class ActuationTests(unittest.TestCase):
 def setUp(self):self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.f=Fixture(self.temp.name)
 def test_policy_capture_checks_whole_cohort_before_first_change(self):
  self.f.values[self.f.bindings['containers'][-1]['id']]['Image']='sha256:'+'f'*64
  with self.assertRaisesRegex(Refused,'OLD_CONTAINER_IMAGE_OR_NAME_CHANGED'):self.f.capture_and_disable_old_restart_policies()
  self.assertEqual(self.f.commands,[])
 def test_stop_keeps_storage_and_never_restarts_ended_instance(self):
  self.assertEqual(self.f.capture_and_disable_old_restart_policies(),{'all_exact_owned_restart_no':True})
  result=self.f.stop_owned_nonstorage(skip_ended_media=True)
  self.assertTrue(result['all_old_nonstorage_stopped']);self.assertFalse(result['ended_media_restarted'])
  stopped={x[-1] for x in self.f.commands if x[:2]==['docker','stop']}
  self.assertEqual(stopped,{self.f.bindings['containers'][i]['id'] for i in [3,4,6]})
  self.assertFalse(any('start' in x for x in self.f.commands))
 def test_uncertain_database_rejects_before_sql(self):
  self.f.verify_original_database_untouched=lambda oid:False
  self.f._psql=lambda *args,**kwargs:self.fail('No SQL effect allowed')
  with self.assertRaisesRegex(Refused,'ORIGINAL_DATABASE_IDENTITY_CHANGED'):self.f.reinitialize_application_database()
 def test_live_application_rejects_database_reset(self):
  self.f.verify_original_database_untouched=lambda oid:True
  self.f._psql=lambda *args,**kwargs:self.fail('No SQL effect allowed')
  with self.assertRaisesRegex(Refused,'APPLICATION_STILL_RUNNING'):self.f.reinitialize_application_database()
 def test_metadata_policy_restore_no_longer_requires_cleared_fence(self):
  self.f._locked_effect=lambda:self.fail('Metadata commit already cleared fence')
  self.f._restore_cohort_policies=lambda:'restored'
  self.assertEqual(self.f.restore_new_restart_policies(),'restored')
  self.f.held=False
  with self.assertRaisesRegex(Refused,'GLOBAL_LOCK_REQUIRED'):self.f.restore_original_restart_policies()
 def test_source_database_identity_readback_never_accepts_only_names(self):
  self.f._databases=lambda:{'darshan':{'oid':123,'allow':True,'owner':'postgres'}}
  self.assertTrue(self.f.verify_original_database_untouched(123));self.assertFalse(self.f.verify_original_database_untouched(456))
 def test_split_requires_closed_old_and_fresh_empty_schema(self):
  self.f._databases=lambda:{'retired_fixture':{'oid':123,'allow':False,'owner':'postgres'},'darshan':{'oid':456,'allow':True,'owner':'postgres'}}
  self.f._psql=lambda *args,**kwargs:'0\n'
  self.assertTrue(self.f.verify_database_split({'old_oid':123,'new_oid':456}))
  self.f._psql=lambda *args,**kwargs:'1\n'
  self.assertFalse(self.f.verify_database_split({'old_oid':123,'new_oid':456}))
  self.f._psql=lambda *args,**kwargs:self.fail('Wrong OID must refuse before schema probe')
  self.assertFalse(self.f.verify_database_split({'old_oid':123,'new_oid':789}))
 def test_final_systemd_call_refuses_held_global_lock(self):
  with self.assertRaisesRegex(Refused,'SYSTEMD_START_UNDER_GLOBAL_LOCK_REFUSED'):self.f.finalize_service_without_held_global_lock()
 def test_restore_receipt_rechecks_both_database_objects(self):
  self.f._databases=lambda:{'darshan':{'oid':123,'allow':True},'failed_fixture':{'oid':456,'allow':False}}
  self.assertTrue(self.f.verify_original_database_restoration({'restored_oid':123,'retained_failed_oid':456}))
  self.assertFalse(self.f.verify_original_database_restoration({'restored_oid':123,'retained_failed_oid':789}))

if __name__=='__main__':unittest.main()

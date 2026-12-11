import copy,json,unittest
from preservation import canonical_bytes, complete_digest, require_same, PreservationRefused, changed_paths
class Preservation(unittest.TestCase):
 def baseline(self):
  return {'containers':[{'name':'b','id':'2','mounts':[{'Destination':'/b','Source':'/two','RW':False,'Mode':'ro','Propagation':'rprivate'},{'Destination':'/a','Source':'/one','RW':True,'Mode':'rw','Propagation':'rprivate'}]},{'name':'a','id':'1','mounts':[]}], 'unrelated_containers':[{'id':'9','name':'z'},{'id':'8','name':'y'}], 'postgres_before':{'other_databases':[{'name':'z','oid':3},{'name':'a','oid':1}]}, 'preservation_file_hashes':{'/key':'secret-not-for-output'},'preservation_file_metadata':{'/key':{'uid':0,'gid':1,'mode':384,'links':1}},'volumes':[{'Name':'v','Mountpoint':'/v','Driver':'local','Options':{'o':'bind'}}],'authority':{'epoch':'original'},'ordered_effects':['stop','start']}
 def test_order_changes_only_do_not_change_baseline_or_digest(self):
  a=self.baseline();raw=json.dumps(a);b=copy.deepcopy(a)
  b['containers'][0]['mounts'].reverse();b['containers'].reverse();b['unrelated_containers'].reverse();b['postgres_before']['other_databases'].reverse()
  require_same(a,b);self.assertEqual(complete_digest(a),complete_digest(b));self.assertEqual(json.dumps(a),raw)
 def test_every_nested_value_is_compared_not_just_file_digest(self):
  original=self.baseline()
  def leaves(v,path=()):
   if isinstance(v,dict):
    for k,x in v.items():yield from leaves(x,path+(k,))
   elif isinstance(v,list):
    for i,x in enumerate(v):yield from leaves(x,path+(i,))
   else:yield path,v
  count=0
  for path,value in leaves(original):
   candidate=copy.deepcopy(original);target=candidate
   for part in path[:-1]:target=target[part]
   target[path[-1]]=not value if isinstance(value,bool) else value+1 if isinstance(value,int) else str(value)+'CHANGED'
   with self.assertRaises(PreservationRefused):require_same(original,candidate)
   count+=1
  self.assertGreater(count,20)
 def test_unknown_fields_and_missing_file_are_not_dropped(self):
  a=self.baseline();b=copy.deepcopy(a);b['new_sensitive_binding']='value'
  with self.assertRaises(PreservationRefused):require_same(a,b)
  b=copy.deepcopy(a);del b['preservation_file_hashes']['/key']
  self.assertIn('/preservation_file_hashes/~1key',changed_paths(a,b))
 def test_duplicate_mount_destinations_and_ids_fail(self):
  a=self.baseline();a['containers'][0]['mounts']*=2
  with self.assertRaises(PreservationRefused):canonical_bytes(a)
 def test_ordered_effects_remain_ordered_and_errors_do_not_leak(self):
  a=self.baseline();b=copy.deepcopy(a);b['ordered_effects'].reverse()
  with self.assertRaises(PreservationRefused) as e:require_same(a,b)
  self.assertNotIn('secret-not-for-output',str(e.exception))
 def test_real_collector_volume_properties_are_all_bound(self):
  import replacement_host as host
  from unittest.mock import patch
  rows=[{'Name':'v'+str(i),'Driver':'local','Mountpoint':'/vol/'+str(i),'CreatedAt':'2026-01-01','Scope':'local','Labels':{'site':'test'},'Options':None} for i in range(6)]
  adapter=host.LinuxReplacementHost('/unused','a'*64);adapter.volumes=[r['Name'] for r in rows]
  adapter.contract={'expected_volume_sources':{r['Name']:r['Mountpoint'] for r in rows}}
  with patch.object(adapter,'command',return_value=json.dumps(rows)):baseline=adapter._observe_volumes()
  for key in ('Driver','CreatedAt','Scope','Labels','Options'):
   changed=copy.deepcopy(rows);changed[0][key]={'different':'value'} if key in ('Labels','Options') else 'different'
   with patch.object(adapter,'command',return_value=json.dumps(changed)):
    with self.assertRaises(PreservationRefused):adapter._observe_volumes(baseline)
if __name__=='__main__':unittest.main()

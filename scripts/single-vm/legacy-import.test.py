"""RSA-signed, read-only legacy import planning; no target effects."""
import copy,hashlib,json,subprocess,tempfile,unittest
from pathlib import Path
from legacy_import import plan_import,LEGACY_KEYS,ADDED_KEYS,ImportRefused,DATABASE_COMPARISON_VERSION
class LegacyImport(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.root=Path(self.tmp.name);self.package=self.root/'package';self.package.mkdir()
  self.key=self.root/'fixture-key';self.pub=self.root/'external-key'
  self.cmd(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',self.key]);self.cmd(['openssl','pkey','-in',self.key,'-pubout','-out',self.pub])
  self.pin=self.sha(self.cmd(['openssl','pkey','-pubin','-in',self.pub,'-outform','DER']).stdout)
  model={'site':'fixture','release':'new','environment':'staging','installation_scope':'fresh-replacement','from_release':'old'}
  contract={'site':'fixture','transaction_id':'tx','environment':'staging','from_release':'old','authorization':{'application_database_reinitialization':True,'dedicated_valkey_application_cache_reset':True,'delete_volume_objects':False,'reset_pki_trust_or_windows_profiles':False,'production_activation':False}}
  for name,obj in [('SINGLE_VM.json',model),('REPLACEMENT.json',contract)]: (self.package/name).write_bytes(self.raw(obj))
  (self.package/'trust').mkdir();(self.package/'trust/release-signing.pem').write_bytes(self.pub.read_bytes());(self.package/'checksums').mkdir()
  manifest=self.package/'checksums/PACKAGE_SHA256SUMS.txt';manifest.write_text(''.join(self.sha(p.read_bytes())+'  '+p.relative_to(self.package).as_posix()+'\n' for p in sorted(self.package.rglob('*')) if p.is_file()))
  self.cmd(['openssl','dgst','-sha256','-sign',self.key,'-out',self.package/'checksums/PACKAGE_SHA256SUMS.sig',manifest])
  identity={'transaction_id':'tx','site':'fixture','from_release':'old','to_release':'new','contract_sha256':self.sha(self.raw(contract))}
  journal={'identity':identity,'phase':'FAILED_PRE_DATABASE','database_mutation_started':False,'database_split':None,'metadata_committed':False}
  journal['sha256']=self.sha(json.dumps(journal,sort_keys=True,separators=(',',':')).encode())
  baseline={k:'known-original-'+k for k in LEGACY_KEYS};baseline.update(status='PASS',site='fixture',release='new',from_release='old',transaction_id='tx',old_database_oid=123,containers=[],unrelated_containers=[],preservation_file_hashes={},preservation_file_metadata={})
  metadata={'site':'fixture','transaction_id':'tx','phase':'PREPARED','files':{k:{'old_mode':0o600,'old_sha256':'1'*64,'new_sha256':'2'*64} for k in ('model','manager','release')}}
  baseline['preservation_sha256']=self.sha(json.dumps({'hashes':{},'metadata':{}},sort_keys=True,separators=(',',':')).encode())
  journal.pop('sha256');journal['preservation']={k:baseline[k] for k in ('old_database_oid','valkey_db_index','old_media_instance','preservation_sha256')};journal['new_model_sha256']=metadata['files']['model']['new_sha256']=self.sha(self.raw(model));journal['sha256']=self.sha(json.dumps(journal,sort_keys=True,separators=(',',':')).encode())
  self.blobs={'journal':self.raw(journal),'preservation':self.raw(baseline),'metadata':self.raw(metadata)}
  self.current=copy.deepcopy(baseline);self.current.update(preservation_schema_version=1,volume_objects=[{'Name':'v'+str(i),'Driver':'local','Mountpoint':'/v/'+str(i),'CreatedAt':'2026-12-01T00:00:00Z','Scope':'local','Labels':None,'Options':None} for i in range(6)],database_fingerprint={'status':'PASS','comparison_version':DATABASE_COMPARISON_VERSION,'database':{'oid':123},'schema_sha256':'3'*64,'ledger_sha256':'4'*64,'fingerprint_sha256':'5'*64})
  self.metadata={**metadata,'fenced':False,'actual_modes':{k:0o600 for k in metadata['files']},'actual_sha256':{k:'1'*64 for k in metadata['files']}}
  hashes={**{k:self.sha(v) for k,v in self.blobs.items()},**{k:self.sha((self.package/p).read_bytes()) for k,p in [('site_model','SINGLE_VM.json'),('replacement_contract','REPLACEMENT.json'),('package_manifest','checksums/PACKAGE_SHA256SUMS.txt')]}}
  self.policy={'schema_version':1,'kind':'LEGACY_PRE_FENCE_IMPORT','site':'fixture','environment':'staging','transaction_id':'tx','from_release':'old','to_release':'new','original_hashes':hashes,'allowed_added_fields':sorted(ADDED_KEYS),'authorization_ref':'approved-legacy-schema-import','valid_until':'2027-01-01T00:00:00+00:00'}
 def cmd(self,args):return subprocess.run(list(map(str,args)),check=True,capture_output=True)
 def raw(self,obj):return json.dumps(obj,sort_keys=True).encode()
 def sha(self,raw):return hashlib.sha256(raw).hexdigest()
 def plan(self):
  policy=self.raw(self.policy);p=self.root/'policy';p.write_bytes(policy);sig=self.root/'policy.sig';self.cmd(['openssl','dgst','-sha256','-sign',self.key,'-out',sig,p])
  return plan_import(package=self.package,original_blobs=self.blobs,current_snapshot=self.current,current_metadata=self.metadata,policy_raw=policy,policy_signature=sig.read_bytes(),external_public_key=self.pub.read_bytes(),expected_policy_hash=self.sha(policy),expected_key_fingerprint=self.pin)
 def test_exact_signed_plan_preserves_original_and_does_not_activate(self):
  originals=copy.deepcopy(self.blobs);r=self.plan();self.assertEqual(r['status'],'PASS');self.assertFalse(r['runtime_actions_enabled']);self.assertEqual(r['historical_added_field_values'],'UNKNOWN_NOT_CLAIMED');self.assertEqual(self.blobs,originals)
 def test_every_legacy_known_field_stays_bound(self):
  self.current['valkey_ip']='changed'
  with self.assertRaises(ValueError):self.plan()
 def test_changed_original_bytes_cannot_be_rebaselined(self):
  self.blobs['preservation']+=b' '
  with self.assertRaisesRegex(ImportRefused,'ORIGINAL_RECORD_OR_PACKAGE_CHANGED'):self.plan()
 def test_fence_and_metadata_changed_block(self):
  self.metadata['fenced']=True
  with self.assertRaisesRegex(ImportRefused,'CURRENT_METADATA_OR_FENCE_CHANGED'):self.plan()
 def test_no_production_or_generic_subset_exception(self):
  self.policy['environment']='production'
  with self.assertRaisesRegex(ImportRefused,'STAGING_ONLY'):self.plan()
  self.policy['environment']='staging';self.policy['allowed_added_fields'].append('valkey_ip')
  with self.assertRaisesRegex(ImportRefused,'SCHEMA_EXTENSION_MUST_BE_EXACT'):self.plan()
 def test_missing_full_new_observation_blocks(self):
  del self.current['database_fingerprint']
  with self.assertRaisesRegex(ImportRefused,'INCOMPLETE_PRESERVATION_SCHEMA'):self.plan()
 def test_older_database_comparison_cannot_claim_current_readmission_coverage(self):
  self.current['database_fingerprint']['comparison_version']=DATABASE_COMPARISON_VERSION-1
  with self.assertRaisesRegex(ImportRefused,'COMPLETE_NEW_SCHEMA_LEDGER_OBSERVATIONS_REQUIRED'):self.plan()
if __name__=='__main__':unittest.main()

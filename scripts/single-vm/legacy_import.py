"""Non-destructive import *planning* for legacy pre-fence journals.

No source snapshot/journal is written or reset. Added v1 observations are bound at
readmission time under an independently signed explicit import policy; they are
never misrepresented as observations of the historical deployment. A returned
plan cannot authorize runtime effects; the existing engine must re-prove its
actual no-effects baseline while holding its lifecycle lock.
"""
import datetime,hashlib,json,re,subprocess,tempfile
from pathlib import Path
from preservation import canonical_preservation,complete_digest,require_same,volume_identity
from single_vm_update import verify_package

LEGACY_KEYS=set('status site release from_release transaction_id old_release_root new_release_root containers old_database_oid valkey_db_index old_media_instance preservation_sha256 preservation_file_hashes valkey_url_file valkey_ca_file valkey_ca_sha256 valkey_host valkey_port valkey_ip postgres_container_id ordinary_authority live_authority installed_model_sha256 postgres_before unrelated_containers preservation_file_metadata'.split())
ADDED_KEYS={'preservation_schema_version','volume_objects','database_fingerprint'}
class ImportRefused(ValueError):pass
def require(ok,reason):
 if not ok:raise ImportRefused(reason)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def parse(raw):
 require(isinstance(raw,bytes) and len(raw)<=4*1024*1024,'BOUNDED_ORIGINAL_JSON_REQUIRED')
 def pairs(values):
  d={}
  for k,v in values:require(k not in d,'DUPLICATE_ORIGINAL_JSON_KEY');d[k]=v
  return d
 try:
  value=json.loads(raw,object_pairs_hook=pairs,parse_constant=lambda _: (_ for _ in ()).throw(ImportRefused('NONFINITE_JSON')))
 except (ValueError,UnicodeError):raise ImportRefused('INVALID_ORIGINAL_JSON') from None
 require(isinstance(value,dict),'ORIGINAL_OBJECT_REQUIRED');return value

def verified_import_policy(raw,signature,external_public_key,expected_hash,expected_key_fingerprint):
 require(re.fullmatch('[a-f0-9]{64}',expected_hash or '') is not None and re.fullmatch('[a-f0-9]{64}',expected_key_fingerprint or '') is not None,'INDEPENDENT_IMPORT_PINS_REQUIRED')
 require(sha(raw)==expected_hash,'IMPORT_POLICY_HASH_MISMATCH')
 der=subprocess.run(['openssl','pkey','-pubin','-outform','DER'],input=external_public_key,capture_output=True,check=True,timeout=10).stdout
 require(sha(der)==expected_key_fingerprint,'IMPORT_AUTHORITY_PIN_MISMATCH')
 with tempfile.TemporaryDirectory(prefix='darshan-import-policy-') as t:
  t=Path(t);(t/'policy').write_bytes(raw);(t/'signature').write_bytes(signature);(t/'key').write_bytes(external_public_key)
  r=subprocess.run(['openssl','dgst','-sha256','-verify',str(t/'key'),'-signature',str(t/'signature'),str(t/'policy')],capture_output=True,timeout=10)
  require(r.returncode==0,'IMPORT_POLICY_SIGNATURE_INVALID')
 return parse(raw)

def plan_import(*,package,original_blobs,current_snapshot,current_metadata,policy_raw,policy_signature,external_public_key,expected_policy_hash,expected_key_fingerprint,now=None):
 policy=verified_import_policy(policy_raw,policy_signature,external_public_key,expected_policy_hash,expected_key_fingerprint)
 required={'schema_version','kind','site','environment','transaction_id','from_release','to_release','original_hashes','allowed_added_fields','authorization_ref','valid_until'}
 require(set(policy)==required and type(policy['schema_version']) is int and policy['schema_version']==1 and policy['kind']=='LEGACY_PRE_FENCE_IMPORT','UNKNOWN_IMPORT_POLICY_SCHEMA')
 require(policy['environment']=='staging','LEGACY_IMPORT_IS_STAGING_ONLY_UNTIL_QUALIFIED')
 require(isinstance(policy['authorization_ref'],str) and bool(policy['authorization_ref']),'IMPORT_AUTHORIZATION_REQUIRED')
 now=now or datetime.datetime.now(datetime.timezone.utc);end=datetime.datetime.fromisoformat(policy['valid_until'])
 require(now.tzinfo is not None and end.tzinfo is not None and now<=end,'IMPORT_APPROVAL_EXPIRED')
 require(set(policy['allowed_added_fields'])==ADDED_KEYS and len(policy['allowed_added_fields'])==len(ADDED_KEYS),'IMPORT_SCHEMA_EXTENSION_MUST_BE_EXACT')
 require(set(original_blobs)=={'journal','preservation','metadata'},'EXACT_ORIGINAL_RECORDS_REQUIRED')
 package=Path(package)
 models={'site_model':(package/'SINGLE_VM.json').read_bytes(),'replacement_contract':(package/'REPLACEMENT.json').read_bytes(),'package_manifest':(package/'checksums/PACKAGE_SHA256SUMS.txt').read_bytes()}
 hashes={k:sha(v) for k,v in {**original_blobs,**models}.items()}
 require(hashes==policy['original_hashes'],'ORIGINAL_RECORD_OR_PACKAGE_CHANGED')
 # Reuse existing original-package verifier with an independently pinned signer.
 verify_package(package,hashes['package_manifest'],expected_key_fingerprint)
 journal=parse(original_blobs['journal']);baseline=parse(original_blobs['preservation']);metadata=parse(original_blobs['metadata'])
 checksum=journal.pop('sha256',None)
 require(sha(json.dumps(journal,sort_keys=True,separators=(',',':')).encode())==checksum,'ORIGINAL_JOURNAL_CHECKSUM_INVALID')
 require(journal.get('phase')=='FAILED_PRE_DATABASE' and not journal.get('last_effect') and journal.get('database_mutation_started') is False and journal.get('database_split') is None and journal.get('metadata_committed') is False,'NOT_A_PROVEN_PRE_FENCE_JOURNAL')
 identity=journal.get('identity',{});contract=parse(models['replacement_contract']);model=parse(models['site_model'])
 expected={'transaction_id':policy['transaction_id'],'site':policy['site'],'from_release':policy['from_release'],'to_release':policy['to_release'],'contract_sha256':sha(models['replacement_contract'])}
 require(identity==expected and contract.get('transaction_id')==policy['transaction_id'] and model.get('site')==policy['site'] and model.get('release')==policy['to_release'] and model.get('environment')==policy['environment'] and model.get('installation_scope')=='fresh-replacement','ORIGINAL_IDENTITY_OR_OPERATION_MISMATCH')
 authorization=contract.get('authorization',{})
 require(contract.get('environment')=='staging' and contract.get('from_release')==policy['from_release'] and model.get('from_release')==policy['from_release'] and
         authorization.get('application_database_reinitialization') is True and authorization.get('dedicated_valkey_application_cache_reset') is True and
         authorization.get('delete_volume_objects') is False and authorization.get('reset_pki_trust_or_windows_profiles') is False and authorization.get('production_activation') is False,
         'ORIGINAL_EXPLICIT_RESET_AUTHORIZATION_REQUIRED')
 require(metadata.get('phase')=='PREPARED' and metadata.get('transaction_id')==policy['transaction_id'] and metadata.get('site')==policy['site'],'ORIGINAL_METADATA_NOT_PREPARED')
 files=metadata.get('files')
 require(isinstance(files,dict) and set(files)=={'model','manager','release'} and all(isinstance(v,dict) and all(isinstance(v.get(k),str) and re.fullmatch('[a-f0-9]{64}',v[k]) for k in ('old_sha256','new_sha256')) for v in files.values()),'COMPLETE_ORIGINAL_METADATA_HASHES_REQUIRED')
 require(type(baseline.get('old_database_oid')) is int and baseline['old_database_oid']>0,'ORIGINAL_DATABASE_IDENTITY_REQUIRED')
 require(current_metadata.get('phase')=='PREPARED' and current_metadata.get('fenced') is False and current_metadata.get('files')==metadata.get('files') and all(current_metadata.get('actual_sha256',{}).get(k)==v.get('old_sha256') for k,v in metadata.get('files',{}).items()) and set(metadata.get('files',{}))=={'model','manager','release'},'CURRENT_METADATA_OR_FENCE_CHANGED')
 require(set(baseline)==LEGACY_KEYS and set(current_snapshot)==LEGACY_KEYS|ADDED_KEYS,'UNKNOWN_OR_INCOMPLETE_PRESERVATION_SCHEMA')
 require_same(baseline,{k:current_snapshot[k] for k in baseline})
 require(type(current_snapshot['preservation_schema_version']) is int and current_snapshot['preservation_schema_version']==1,'UNKNOWN_PRESERVATION_VERSION')
 require(volume_identity(current_snapshot['volume_objects'])==canonical_preservation({'volume_objects':current_snapshot['volume_objects']})['volume_objects'] and len(current_snapshot['volume_objects'])==6,'COMPLETE_NEW_VOLUME_OBSERVATIONS_REQUIRED')
 db=current_snapshot['database_fingerprint']
 require(isinstance(db,dict) and db.get('status')=='PASS' and type(db.get('comparison_version')) is int and db.get('comparison_version')==1 and db.get('database',{}).get('oid')==baseline['old_database_oid'] and all(re.fullmatch('[a-f0-9]{64}',db.get(k,'')) for k in ('schema_sha256','ledger_sha256','fingerprint_sha256')),'COMPLETE_NEW_SCHEMA_LEDGER_OBSERVATIONS_REQUIRED')
 # This is an immutable, non-activating plan, not a producer of runtime proof.
 return {'status':'PASS','scope':'LEGACY_IMPORT_PLAN_ONLY','comparison_version':1,'identity':expected,'original_hashes':hashes,'policy_sha256':expected_policy_hash,'authorization_ref':policy['authorization_ref'],'legacy_known_fields_equal':True,'new_complete_snapshot_sha256':complete_digest(current_snapshot),'newly_bound_observations':sorted(ADDED_KEYS),'historical_added_field_values':'UNKNOWN_NOT_CLAIMED','required_next_gate':'ACTUAL_PRE_FENCE_NO_EFFECTS_READMISSION','runtime_actions_enabled':False}

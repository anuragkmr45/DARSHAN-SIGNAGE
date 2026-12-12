"""Authenticated, locked import of legacy pre-fence journals.

No source snapshot/journal is written or reset. Added v1 observations are bound at
readmission time under an independently signed explicit import policy; they are
never misrepresented as observations of the historical deployment. A returned
plan cannot authorize runtime effects; the existing engine must re-prove its
actual no-effects baseline while holding its lifecycle lock.
"""
import base64,datetime,hashlib,json,os,re,stat,subprocess,tempfile,uuid
from pathlib import Path
from preservation import canonical_preservation,complete_digest,require_same,volume_identity
from single_vm_update import verify_package
from database_fingerprint import COMPARISON_VERSION as DATABASE_COMPARISON_VERSION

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

def plan_import(*,package,original_blobs,current_snapshot,current_metadata,policy_raw,policy_signature,external_public_key,expected_policy_hash,expected_key_fingerprint,expected_package_key_fingerprint=None,now=None):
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
 verify_package(package,hashes['package_manifest'],expected_package_key_fingerprint or expected_key_fingerprint)
 journal=parse(original_blobs['journal']);baseline=parse(original_blobs['preservation']);metadata=parse(original_blobs['metadata'])
 checksum=journal.pop('sha256',None)
 require(sha(json.dumps(journal,sort_keys=True,separators=(',',':')).encode())==checksum,'ORIGINAL_JOURNAL_CHECKSUM_INVALID')
 require(journal.get('phase')=='FAILED_PRE_DATABASE' and not journal.get('last_effect') and journal.get('database_mutation_started') is False and journal.get('database_split') is None and journal.get('metadata_committed') is False,'NOT_A_PROVEN_PRE_FENCE_JOURNAL')
 identity=journal.get('identity',{});contract=parse(models['replacement_contract']);model=parse(models['site_model'])
 expected={'transaction_id':policy['transaction_id'],'site':policy['site'],'from_release':policy['from_release'],'to_release':policy['to_release'],'contract_sha256':sha(models['replacement_contract'])}
 require(identity==expected and contract.get('transaction_id')==policy['transaction_id'] and contract.get('site')==policy['site'] and model.get('site')==policy['site'] and model.get('release')==policy['to_release'] and model.get('environment')==policy['environment'] and model.get('installation_scope')=='fresh-replacement','ORIGINAL_IDENTITY_OR_OPERATION_MISMATCH')
 authorization=contract.get('authorization',{})
 require(contract.get('environment')=='staging' and contract.get('from_release')==policy['from_release'] and model.get('from_release')==policy['from_release'] and
         authorization.get('application_database_reinitialization') is True and authorization.get('dedicated_valkey_application_cache_reset') is True and
         authorization.get('delete_volume_objects') is False and authorization.get('reset_pki_trust_or_windows_profiles') is False and authorization.get('production_activation') is False,
         'ORIGINAL_EXPLICIT_RESET_AUTHORIZATION_REQUIRED')
 require(metadata.get('phase')=='PREPARED' and metadata.get('transaction_id')==policy['transaction_id'] and metadata.get('site')==policy['site'],'ORIGINAL_METADATA_NOT_PREPARED')
 files=metadata.get('files')
 require(isinstance(files,dict) and set(files)=={'model','manager','release'} and all(isinstance(v,dict) and type(v.get('old_mode')) is int and 0<=v['old_mode']<=0o777 and all(isinstance(v.get(k),str) and re.fullmatch('[a-f0-9]{64}',v[k]) for k in ('old_sha256','new_sha256')) for v in files.values()),'COMPLETE_ORIGINAL_METADATA_HASHES_REQUIRED')
 require(type(baseline.get('old_database_oid')) is int and baseline['old_database_oid']>0,'ORIGINAL_DATABASE_IDENTITY_REQUIRED')
 require(all(baseline.get(k)==v for k,v in {'site':policy['site'],'transaction_id':policy['transaction_id'],'release':policy['to_release'],'from_release':policy['from_release']}.items()),'ORIGINAL_SNAPSHOT_IDENTITY_CHANGED')
 require(not journal.get('effect_receipts') and not journal.get('continuation_parent') and not journal.get('legacy_import'),'ORIGINAL_EFFECT_OR_CONTINUATION_MARKERS_PRESENT')
 summary={key:baseline[key] for key in ('old_database_oid','valkey_db_index','old_media_instance','preservation_sha256')}
 require(journal.get('preservation')==summary and
         baseline['preservation_sha256']==sha(json.dumps({'hashes':baseline['preservation_file_hashes'],'metadata':baseline['preservation_file_metadata']},sort_keys=True,separators=(',',':')).encode()),'ORIGINAL_PRESERVATION_JOURNAL_BINDING_CHANGED')
 require(journal.get('new_model_sha256')==metadata['files']['model']['new_sha256']==hashes['site_model'],'ORIGINAL_METADATA_CANDIDATE_MODEL_CHANGED')
 require(current_metadata.get('phase')=='PREPARED' and current_metadata.get('fenced') is False and current_metadata.get('files')==metadata.get('files') and all(current_metadata.get('actual_sha256',{}).get(k)==v.get('old_sha256') for k,v in metadata.get('files',{}).items()) and set(metadata.get('files',{}))=={'model','manager','release'},'CURRENT_METADATA_OR_FENCE_CHANGED')
 require(current_metadata.get('actual_modes')=={key:item['old_mode'] for key,item in files.items()},'CURRENT_METADATA_MODE_CHANGED')
 require(set(baseline)==LEGACY_KEYS and set(current_snapshot)==LEGACY_KEYS|ADDED_KEYS,'UNKNOWN_OR_INCOMPLETE_PRESERVATION_SCHEMA')
 require_same(baseline,{k:current_snapshot[k] for k in baseline})
 require(type(current_snapshot['preservation_schema_version']) is int and current_snapshot['preservation_schema_version']==1,'UNKNOWN_PRESERVATION_VERSION')
 require(volume_identity(current_snapshot['volume_objects'])==canonical_preservation({'volume_objects':current_snapshot['volume_objects']})['volume_objects'] and len(current_snapshot['volume_objects'])==6,'COMPLETE_NEW_VOLUME_OBSERVATIONS_REQUIRED')
 db=current_snapshot['database_fingerprint']
 require(isinstance(db,dict) and db.get('status')=='PASS' and type(db.get('comparison_version')) is int and db.get('comparison_version')==DATABASE_COMPARISON_VERSION and db.get('database',{}).get('oid')==baseline['old_database_oid'] and all(re.fullmatch('[a-f0-9]{64}',db.get(k,'')) for k in ('schema_sha256','ledger_sha256','fingerprint_sha256')),'COMPLETE_NEW_SCHEMA_LEDGER_OBSERVATIONS_REQUIRED')
 # This is an immutable, non-activating plan, not a producer of runtime proof.
 return {'status':'PASS','scope':'LEGACY_IMPORT_PLAN_ONLY','comparison_version':1,'identity':expected,'original_hashes':hashes,'policy_sha256':expected_policy_hash,'authorization_ref':policy['authorization_ref'],'legacy_known_fields_equal':True,'new_complete_snapshot_sha256':complete_digest(current_snapshot),'newly_bound_observations':sorted(ADDED_KEYS),'historical_added_field_values':'UNKNOWN_NOT_CLAIMED','required_next_gate':'ACTUAL_PRE_FENCE_NO_EFFECTS_READMISSION','runtime_actions_enabled':False}

EXTENSION_NAME='legacy-import.v1.json'
CHILD_NAME='continuation.v1.json'
IMPLEMENTATION_FILES=('legacy_import.py','database_fingerprint.py','replacement_control.py','replacement_host.py',
 'replacement_actuation.py','replacement_transaction.py','update_metadata.py','preservation.py')

def implementation_hashes():
 root=Path(__file__).resolve().parent
 return {name:sha((root/name).read_bytes()) for name in IMPLEMENTATION_FILES}

def protected_read(path,maximum=4*1024*1024):
 """Read state without following links; also used by the active-child reader."""
 path=Path(path).absolute()
 for ancestor in (path,*path.parents):require(not ancestor.is_symlink(),'LINKED_IMPORT_INPUT')
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
 try:
  info=os.fstat(fd)
  require(stat.S_ISREG(info.st_mode) and info.st_uid==os.geteuid() and info.st_nlink==1 and not info.st_mode&0o077 and info.st_size<=maximum,'UNSAFE_IMPORT_RECORD')
  with os.fdopen(os.dup(fd),'rb') as stream:raw=stream.read(maximum+1)
  require(len(raw)<=maximum,'IMPORT_RECORD_TOO_LARGE');return raw
 finally:os.close(fd)

def immutable_record(path,value):
 """Create once and fsync. A retry may reuse identical observations only."""
 raw=(json.dumps(value,sort_keys=True,indent=2,allow_nan=False)+'\n').encode()
 require(len(raw)<=4*1024*1024,'IMPORT_RECORD_TOO_LARGE')
 path=Path(path).absolute()
 for directory in (path.parent,*path.parent.parents):require(not directory.is_symlink(),'LINKED_IMPORT_DIRECTORY')
 info=path.parent.stat()
 require(info.st_uid==os.geteuid() and stat.S_ISDIR(info.st_mode) and not info.st_mode&0o077,'PRIVATE_IMPORT_DIRECTORY_REQUIRED')
 if path.exists() or path.is_symlink():
  require(protected_read(path)==raw,'EXISTING_IMPORT_RECORD_DIFFERS');return {'path':str(path),'sha256':sha(raw)}
 temporary=path.with_name('.legacy-import-'+uuid.uuid4().hex)
 fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o400)
 try:
  view=memoryview(raw)
  while view:
   count=os.write(fd,view);require(count>0,'IMPORT_RECORD_SHORT_WRITE');view=view[count:]
  os.fchmod(fd,0o400);os.fsync(fd)
 finally:os.close(fd)
 require(not path.exists() and not path.is_symlink(),'IMPORT_RECORD_PUBLISHED_CONCURRENTLY')
 os.rename(temporary,path)
 fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:os.fsync(fd)
 finally:os.close(fd)
 return {'path':str(path),'sha256':sha(raw)}

def load_extension(binding,*,state,identity,package):
 """Validate the immutable observation extension, never use it as a PASS flag."""
 state,package=Path(state).absolute(),Path(package).absolute()
 require(isinstance(binding,dict) and set(binding)=={'path','sha256'} and binding['path']==str(state/EXTENSION_NAME),'CANONICAL_IMPORT_BINDING_REQUIRED')
 raw=protected_read(binding['path']);require(sha(raw)==binding['sha256'],'IMPORTED_EXTENSION_CHANGED')
 info=Path(binding['path']).stat(follow_symlinks=False)
 require(not info.st_mode&0o222,'IMMUTABLE_IMPORT_RECORD_REQUIRED')
 value=parse(raw)
 require(value.get('schema_version')==1 and type(value['schema_version']) is int and value.get('kind')=='LEGACY_PRE_FENCE_OBSERVATION_EXTENSION' and value.get('identity')==identity and value.get('historical_added_field_values')=='UNKNOWN_NOT_CLAIMED' and value.get('runtime_actions_enabled') is False,'IMPORTED_EXTENSION_CONTEXT_CHANGED')
 require(value.get('implementation_sha256')==implementation_hashes(),'IMPORTED_IMPLEMENTATION_CHANGED')
 require(re.fullmatch('[a-f0-9]{64}',value.get('controller_manifest_sha256','')) is not None,'IMPORTED_CONTROLLER_MANIFEST_REQUIRED')
 source_manifest=Path(__file__).resolve().parent/'checksums/PACKAGE_SHA256SUMS.txt'
 if source_manifest.exists():
  require(not source_manifest.is_symlink() and sha(source_manifest.read_bytes())==value['controller_manifest_sha256'],
          'IMPORTED_CONTROLLER_MANIFEST_CHANGED')
 originals=value.get('original_hashes',{})
 for name in ('journal','preservation','metadata'):
  try:archived=base64.b64decode(value['original_'+name+'_base64'],validate=True)
  except (ValueError,KeyError):raise ImportRefused('IMPORTED_ORIGINAL_ARCHIVE_INVALID') from None
  require(sha(archived)==originals.get(name),'IMPORTED_ORIGINAL_ARCHIVE_CHANGED')
 require(sha(protected_read(state/'journal.json'))==originals.get('journal') and sha(protected_read(state/'preservation.json'))==originals.get('preservation'),'IMPORTED_ORIGINAL_RECORD_CHANGED')
 require(all(sha((package/name).read_bytes())==originals.get(key) for key,name in [('site_model','SINGLE_VM.json'),('replacement_contract','REPLACEMENT.json'),('package_manifest','checksums/PACKAGE_SHA256SUMS.txt')]),'IMPORTED_PACKAGE_BINDING_CHANGED')
 baseline=value.get('complete_snapshot')
 require(isinstance(baseline,dict) and set(baseline)==LEGACY_KEYS|ADDED_KEYS and complete_digest(baseline)==value.get('complete_snapshot_sha256'),'IMPORTED_BASELINE_CHANGED')
 require_same(parse(protected_read(state/'preservation.json')),{k:baseline[k] for k in LEGACY_KEYS})
 return value

def locked_readmission(engine,*,policy_raw,policy_signature,external_public_key,expected_policy_hash,expected_key_fingerprint,expected_package_key_fingerprint,now=None):
 """Reuse the exact legacy observation contract while the caller holds both locks."""
 require(re.fullmatch('[a-f0-9]{64}',expected_package_key_fingerprint or '') is not None,'INDEPENDENT_ORIGINAL_PACKAGE_PIN_REQUIRED')
 host=engine.host;state=Path(host.state).absolute()
 require(engine.path==state/'journal.json','ORIGINAL_PARENT_JOURNAL_REQUIRED')
 require(re.fullmatch('[a-f0-9]{64}',getattr(host,'controller_manifest_sha256','')) is not None,'VERIFIED_OUTER_CONTROLLER_MANIFEST_REQUIRED')
 require(host.held,'GLOBAL_IMPORT_LOCK_REQUIRED')
 engine.publisher._select(engine.site)
 originals={'journal':protected_read(engine.path),'preservation':protected_read(state/'preservation.json'),'metadata':protected_read(engine.publisher.record)}
 metadata=engine.publisher.status(engine.site)
 metadata['actual_modes']={key:engine.publisher._read(path)[1] for key,path in engine.publisher.targets.items()}
 snapshot=host.observe_legacy_import()
 plan=plan_import(package=host.package,original_blobs=originals,current_snapshot=snapshot,current_metadata=metadata,policy_raw=policy_raw,policy_signature=policy_signature,external_public_key=external_public_key,expected_policy_hash=expected_policy_hash,expected_key_fingerprint=expected_key_fingerprint,expected_package_key_fingerprint=expected_package_key_fingerprint,now=now)
 require(plan['identity']==engine.identity,'IMPORT_ENGINE_IDENTITY_CHANGED')
 # Bind all original raw bytes, including the original metadata record, without
 # changing the publisher's durable preparation/recovery protocol.
 value={'schema_version':1,'kind':'LEGACY_PRE_FENCE_OBSERVATION_EXTENSION','identity':dict(engine.identity),'original_hashes':plan['original_hashes'],'controller_manifest_sha256':host.controller_manifest_sha256,'implementation_sha256':implementation_hashes(),'policy_sha256':expected_policy_hash,'policy_authority_sha256':expected_key_fingerprint,'package_authority_sha256':expected_package_key_fingerprint,'authorization_ref':plan['authorization_ref'],'policy_raw_base64':base64.b64encode(policy_raw).decode(),'policy_signature_base64':base64.b64encode(policy_signature).decode(),'policy_public_key_base64':base64.b64encode(external_public_key).decode(),'complete_snapshot':canonical_preservation(snapshot),'complete_snapshot_sha256':complete_digest(snapshot),'newly_bound_observations':sorted(ADDED_KEYS),'historical_added_field_values':'UNKNOWN_NOT_CLAIMED','runtime_actions_enabled':False,'scope':'LOCKED_READMISSION_OBSERVATIONS_ONLY'}
 value.update({'original_'+name+'_base64':base64.b64encode(blob).decode() for name,blob in originals.items()})
 binding=immutable_record(state/EXTENSION_NAME,value)
 load_extension(binding,state=state,identity=engine.identity,package=host.package)
 host.legacy_import_binding=binding
 return {'legacy_import':binding,'complete_snapshot':value['complete_snapshot']}

def import_continuation(engine,*,policy_raw,policy_signature,external_public_key,expected_policy_hash,expected_key_fingerprint,expected_package_key_fingerprint,now=None):
 """The engine holds both existing locks before observing or admitting state.

 The only writes are the separate immutable extension, child journal and parent
 authority sidecar. Effects still require a separately invoked engine.apply().
 """
 require(re.fullmatch('[a-f0-9]{64}',expected_package_key_fingerprint or '') is not None,'INDEPENDENT_ORIGINAL_PACKAGE_PIN_REQUIRED')
 host=engine.host;state=Path(host.state).absolute()
 require(engine.path==state/'journal.json','ORIGINAL_PARENT_JOURNAL_REQUIRED')
 require(re.fullmatch('[a-f0-9]{64}',getattr(host,'controller_manifest_sha256','')) is not None,'VERIFIED_OUTER_CONTROLLER_MANIFEST_REQUIRED')
 def admission():
  return locked_readmission(engine,policy_raw=policy_raw,policy_signature=policy_signature,external_public_key=external_public_key,expected_policy_hash=expected_policy_hash,expected_key_fingerprint=expected_key_fingerprint,expected_package_key_fingerprint=expected_package_key_fingerprint,now=now)['legacy_import']
 return engine.fork_pre_fence_continuation(state/CHILD_NAME,admission=admission)

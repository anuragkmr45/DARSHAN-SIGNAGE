"""Owned files and injected process/DB adapters; actual target lifecycle NOT RUN."""
import copy,json,os
from pathlib import Path
import tempfile,types,unittest,subprocess,sys
from unittest.mock import patch
import deployment.linux as linux
from deployment.contract.site import canonical_sha256,ContractError

def write(path,data,mode=0o600):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True,mode=0o700);path.write_bytes(data);path.chmod(mode)

def volume(name):return {'Name':name,'Driver':'local','Mountpoint':'/fixture/'+name,'CreatedAt':'2026-01-01T00:00:00Z','Scope':'local','Labels':{},'Options':None}

class LinuxEffects(unittest.TestCase):
 def setUp(self):
    self.tmp=tempfile.TemporaryDirectory(prefix='darshan-linux-SIMULATED-');self.addCleanup(self.tmp.cleanup)
    self.root=Path(self.tmp.name);self.root.chmod(0o700)
    self.host=linux.LinuxExecutionHost.__new__(linux.LinuxExecutionHost);h=self.host
    h.site='fixture';h.address='10.0.0.7';h.state=self.root/'state';h.state.mkdir(mode=0o700)
    h.new=self.root/'new';h.old=self.root/'old';h.package=self.root/'package'
    h.new.mkdir(mode=0o700);h.old.mkdir(mode=0o700);h.package.mkdir(mode=0o700)
    h.held=True;h.original_operation='reset';h.intent={'action':'reset','transaction_id':'fixture-tx','from_release':'old'}
    h.descriptor={'site':'fixture','environment':'staging','release':'new','hosts':[{'id':'linux','platform':'linux','addresses':['10.0.0.7','10.0.0.9']}],
        'volumes':['v'+str(i) for i in range(6)],'policy':{'reset_scope':{'database':'customdb','cache':{'index':4}}}}
    h.execution={'backup_mode':'EXTERNAL_SIDECAR','recovery_requests':{},'cache_snapshot_bounds':{'max_keys':100,'max_payload_bytes':100000}}
    h.contract={};h.write=write;h._required=linux.require;h._read_protected=lambda p,**kw:Path(p).read_bytes();h._save_protected=write
    h.model={'site':'fixture','environment':'staging','release':'new','volumes':h.descriptor['volumes']}
    h._owned=lambda rows:rows
    h._docker=lambda:[]
    h._baseline=lambda:{'files':{},'file_roots':[],'volume_objects':[],'containers':[],'unrelated_containers':[]}
    self.reader=patch.object(linux,'read',side_effect=lambda p,*a,**kw:Path(p).read_bytes());self.reader.start();self.addCleanup(self.reader.stop)
 def test_partial_preexisting_named_volume_is_observed_and_fresh_refused(self):
    h=self.host;h.old=None;h._files=lambda roots,**kwargs:{}
    calls=[]
    def command(args,**kwargs):
        calls.append(args)
        if str(args[0])=='bash' and str(args[1]).endswith('/check-host.sh'):
            self.assertEqual(args[2],'--model');return ''
        if args[:4]==['docker','volume','ls','-q']:return 'v2\n'
        if args[:3]==['docker','volume','inspect']:return json.dumps([volume('v2')])
        raise AssertionError(args)
    h.command=command
    snapshot=h._snapshot();self.assertEqual(len(snapshot['volume_objects']),1)
    h._snapshot=lambda:snapshot
    with self.assertRaisesRegex(ContractError,'FRESH_RESOURCES_ALREADY_EXIST'):h.prepare_execution('fresh')
    self.assertFalse((h.state/'baseline.json').exists())
 def test_full_preservation_tree_detects_added_file(self):
    h=self.host;path=h.old/'secrets/key';write(path,b'original')
    baseline={'files':h._files([h.old]),'file_roots':[str(h.old)],'volume_objects':[],'containers':[],'unrelated_containers':[]}
    h._baseline=lambda:baseline;self.assertTrue(h._preserve())
    write(h.old/'secrets/unsigned-extra',b'drift')
    with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):h._preserve()
 def test_only_exact_owned_guard_is_permitted_in_original_directory(self):
    h=self.host;directory=self.root/'unit.service.d';directory.mkdir(mode=0o700)
    baseline={'files':h._files([directory]),'file_roots':[str(directory)],'volume_objects':[],'containers':[],'unrelated_containers':[]};h._baseline=lambda:baseline
    h._guard(directory/'90-deployment.conf',b'[Service]\n# exact owned guard\n')
    self.assertTrue(h._preserve())
    write(directory/'90-deployment.conf',b'drift',0o644)
    with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):h._preserve()
 def test_streamed_preservation_includes_large_original_file(self):
    p=self.host.old/'image.tar';write(p,b'a'*(4*1024*1024+17))
    self.assertEqual(self.host._files([p])[str(p)]['sha256'],linux.sha(p.read_bytes()))
 def test_database_identity_comes_from_authenticated_data_configuration(self):
    h=self.host;h._environment=lambda role,root=None:{'POSTGRES_DB':'customdb','POSTGRES_USER':'serviceowner'}
    self.assertEqual(h._application_identity(),('customdb','serviceowner'))
    h.descriptor['policy']['reset_scope']['database']='wrong'
    with self.assertRaisesRegex(ContractError,'RESET_DATABASE_CONFIG'):h._application_identity()
 def test_reset_sql_uses_original_owner_and_binds_metadata_split(self):
    h=self.host;baseline={'database':{'database':{'oid':123,'name':'customdb','owner':'serviceowner'}}};h._baseline=lambda:baseline
    captured=[];bindings=[]
    h._recovery=lambda phase,operation:None
    def pg(text,database):
        captured.append((text,database))
        if 'ACTUAL' not in text and 'json_agg' in text:
            suffix=linux.sha(h.intent['transaction_id'].encode())[:16]
            return json.dumps({'databases':[{'name':'darshan_retired_'+suffix,'oid':123,'owner':'serviceowner','allow':False},{'name':'customdb','oid':456,'owner':'serviceowner','allow':True}]})
        return json.dumps({'status':'PASS','retired_oid':123,'new_oid':456})
    h._pg=pg
    h.publisher=types.SimpleNamespace(bind_replacement_databases=lambda site,receipt:bindings.append((site,receipt)))
    result=h._reset('RESET_DATABASE',{'operation':'reset'})
    self.assertIn('\\set expected_owner serviceowner\n',captured[0][0]);self.assertIn('\\set app_db customdb\n',captured[0][0]);self.assertEqual(captured[0][1],'postgres')
    self.assertEqual(result['database_split']['old_oid'],123);self.assertEqual(bindings[0][1]['new_oid'],456)
 def cache(self):
    h=self.host;engine='sha256:'+'a'*64
    h._baseline=lambda:{'containers':[{'role':'valkey','service':'valkey','image_id':engine}]}
    h._docker=lambda:[{'role':'valkey','service':'valkey','image_id':engine,'status':'running'}]
    def environment(role,root=None):
        return {'VALKEY_URL_FILE':'/run/secrets/valkey-url','VALKEY_PRIVATE_HOST':'valkey.fixture'} if role=='backend' else {'VALKEY_PRIVATE_HOST':'valkey.fixture','VALKEY_BIND_ADDRESS':'10.0.0.9','VALKEY_HOST_PORT':'6379'}
    h._environment=environment
    write(h.new/'backend/secrets/valkey-url',b'rediss://user:fixture-password@valkey.fixture:6379/4')
    write(h.new/'valkey/tls/ca.crt',b'fixture certificate; TLS not run')
    return h
 def test_cache_reset_uses_protected_paths_and_approved_non_cms_ip(self):
    h=self.cache();calls=[]
    def reset(contract,url):
        body=json.loads(Path(contract).read_bytes());calls.append(body)
        self.assertEqual(Path(contract).stat().st_mode&0o777,0o600);self.assertEqual(Path(url).stat().st_mode&0o777,0o600)
        self.assertEqual(body['expected_ip'],'10.0.0.9');self.assertEqual(body['expected_host'],'valkey.fixture')
        return {'status':'PASS','database':4,'after_keys':0,'other_database_indexes_reset':False}
    h._load_module=lambda *args:types.SimpleNamespace(reset_application_cache=reset)
    self.assertEqual(h._reset('RESET_CACHE',{})['after_keys'],0);self.assertEqual(len(calls),1)
 def test_cache_snapshot_is_durable_before_reset_database(self):
    h=self.cache();snapshot=types.SimpleNamespace(snapshot_application_cache=lambda contract,url,path:{'status':'PASS','snapshot_sha256':'b'*64})
    h._load_module=lambda *args:snapshot
    result=h._reset('BACKUP_CACHE',{})
    self.assertEqual(result['cache_snapshot']['snapshot_sha256'],'b'*64)
    self.assertTrue((h.state/'valkey-before-reset.receipt.json').is_file())
 def test_cache_snapshot_refuses_changed_engine_or_index(self):
    h=self.cache();h._docker=lambda:[{'role':'valkey','service':'valkey','image_id':'sha256:'+'f'*64,'status':'running'}]
    h._load_module=lambda *args:types.SimpleNamespace()
    with self.assertRaisesRegex(ContractError,'VALKEY_ENGINE_CHANGED'):h._cache_inputs()
    write(h.new/'backend/secrets/valkey-url',b'rediss://user:fixture-password@valkey.fixture:6379/5')
    with self.assertRaisesRegex(ContractError,'DATABASE_INDEX_CHANGED'):h._cache_inputs()
 def recovery(self):
    h=self.host;h.intent['action']='resume';h.original_operation='update'
    context={'site':h.site,'environment':'staging','operation':'update','data_mode':'keep-data','release':'new','descriptor_sha256':canonical_sha256(h.descriptor)}
    body=json.dumps({'context':context,'backup_mode':'EXTERNAL_SIDECAR'}).encode();path=self.root/'recovery.json';write(path,body)
    h.execution['recovery_requests']={'update':{'path':str(path),'sha256':linux.sha(body)}}
    h._environment=lambda *args:{'BACKUP_MODE':'EXTERNAL_SIDECAR'}
    return h,path
 def test_resumed_operation_recovery_binds_exact_request_bytes(self):
    h,path=self.recovery();captured=[]
    def verifier(request):captured.append(request);return {'status':'PASS','checkpoint':{'fixture':'bound'}}
    with patch.object(linux,'verify_recovery_preflight',side_effect=verifier):
        h._recovery('before-interruption');self.assertEqual(captured[0]['context']['operation'],'update')
        path.write_bytes(path.read_bytes()+b' ')
        with self.assertRaisesRegex(ContractError,'SIGNED_RECOVERY_REQUEST_CHANGED'):h._recovery('before-mutation')
    self.assertEqual(len(captured),1)
 def test_role_exports_descriptor_and_recovery_request_to_canonical_guard(self):
    h,path=self.recovery();h._authenticate_role=lambda *args:None;calls=[]
    h.command=lambda args,**kwargs:(calls.append((args,kwargs)) or '')
    h._role(h.new,'backend','./upgrade.sh')
    env=calls[0][1]['env'];self.assertEqual(env['DARSHAN_RECOVERY_PREFLIGHT_REQUEST'],str(path));self.assertEqual(env['DARSHAN_SITE_DESCRIPTOR_SHA256'],canonical_sha256(h.descriptor));self.assertEqual(env['DARSHAN_DEPLOYMENT_ENVIRONMENT'],'staging')
 def test_stage_rejects_literal_restart_policy_before_any_role_creation(self):
    h=self.host;h.trust={'trust_anchor_path':str(self.root/'anchor')};write(self.root/'anchor',b'fixturekey')
    h._guard=lambda *args,**kw:None;h._authenticate_role=lambda *args:None;h.payload=lambda name:h.package/name
    h.execution.update(archives={r:r+'.tgz' for r in linux.ROLES},installer='installer')
    for role in linux.ROLES:(h.new/role).mkdir(mode=0o700)
    h.command=lambda *args,**kw:json.dumps({'services':{'api':{'restart':'unless-stopped'}}})
    h._role=lambda *args:(_ for _ in ()).throw(AssertionError('Role creation forbidden before restart fence validation'))
    with self.assertRaisesRegex(ContractError,'RESTART_OVERRIDE_UNSUPPORTED'):h._stage()
 def test_update_migration_recovery_never_infers_safe_inverse_from_equal_schema(self):
    h=self.host;h.signed_names=set();h._quiesce=lambda root:(_ for _ in ()).throw(AssertionError('No interruption without an approved strategy'))
    with self.assertRaisesRegex(ContractError,'SIGNED_FORWARD_RECOVERY_STRATEGY_REQUIRED'):h.recover_execution({'operation':'update','database_mutation_started':True})
 def test_readonly_enrichment_preserves_coverage_and_never_constructs_state(self):
    inventory={'coverage_complete':False,'host_matches':True,'installed_release':'old','blockers':['ORIGINAL_BLOCKER']}
    with patch.object(linux.LinuxExecutionHost,'__init__',side_effect=AssertionError('No mutable host constructor allowed')):
        result=linux.inspect_linux_admission(package_path=self.host.package,intent=self.host.intent,descriptor=self.host.descriptor,
            inventory=inventory,trust_receipt={})
    self.assertEqual(result,inventory);self.assertIsNot(result,inventory)
 def test_readonly_enrichment_does_not_clear_unrelated_blockers(self):
    write(self.host.package/'site/execution.json',b'{}')
    inventory={'coverage_complete':True,'host_matches':True,'installed_release':'old','classification':'UNMANAGED_INCONSISTENT','blockers':['UNSAFE_INSTALLED_FILE']}
    with patch.object(linux.os,'geteuid',return_value=0),patch.object(linux.subprocess,'run',side_effect=AssertionError('Refuse before any command')):
        result=linux.inspect_linux_admission(package_path=self.host.package,intent=self.host.intent,descriptor=self.host.descriptor,
            inventory=inventory,trust_receipt={})
    self.assertIn('UNSAFE_INSTALLED_FILE',result['blockers']);self.assertEqual(result['linux_admission']['status'],'BLOCKED')
 def test_password_input_is_ready_before_interruption_and_reused_without_prompt(self):
    h=self.host;h.execution['acceptance_password_file']=None
    with patch.object(linux.os,'isatty',return_value=False):
        with self.assertRaisesRegex(ContractError,'BEFORE_INTERRUPTION'):h._prepare_passwords('update')
    import getpass
    with patch.object(linux.os,'isatty',return_value=True),patch.object(getpass,'getpass',return_value='fixture-only-secret'):
        h._prepare_passwords('update')
    path=h.state/'acceptance-input.v1';self.assertEqual(path.stat().st_mode&0o777,0o600)
    with patch.object(linux.os,'isatty',return_value=False),patch.object(getpass,'getpass',side_effect=AssertionError('Retained input must not prompt')):
        h._prepare_passwords('update')
 def test_external_sidecar_old_role_dispatch_is_refused_before_quiesce(self):
    h=self.host;h.original_operation='update';write(h.new/'backend/recovery-preflight.sh',b'#!/bin/sh\n# obsolete application-offhost-only role\n')
    with self.assertRaisesRegex(ContractError,'MODE_DISPATCH_PREFLIGHT_REQUIRED'):h._backend_preflight_closure()
 def test_native_short_child_has_durable_terminal_receipt_and_clean_environment(self):
    h=self.host;h._mkdir=lambda path:Path(path).mkdir(mode=0o700,parents=True,exist_ok=True)
    script='import os;print("clean" if not any(k in os.environ for k in ("BASH_ENV","PYTHONPATH","LD_PRELOAD","DOCKER_HOST")) else "unsafe")'
    output=h.command([sys.executable,'-c',script],env={'BASH_ENV':'/untrusted','PYTHONPATH':'/untrusted','LD_PRELOAD':'/untrusted','DOCKER_HOST':'tcp://untrusted','DARSHAN_DEPLOYMENT_ENVIRONMENT':'staging'})
    self.assertEqual(output.strip(),'clean')
    results=list((h.state/'commands').glob('*/result.json'));self.assertEqual(len(results),1)
    self.assertEqual(json.loads(results[0].read_bytes())['exit'],0)
 def test_fast_exited_child_without_proc_entry_is_completed_not_replayed(self):
    h=self.host;h._mkdir=lambda path:Path(path).mkdir(mode=0o700,parents=True,exist_ok=True)
    native=subprocess.Popen
    def exited(*args,**kwargs):
        child=native(*args,**kwargs);child.wait(timeout=5);return child
    def missing(path,*args,**kwargs):raise FileNotFoundError('Exited fixture has no proc entry')
    with patch.object(linux.subprocess,'Popen',side_effect=exited),patch.object(Path,'read_text',missing):
        self.assertEqual(h.command(['/bin/true']),'')
    process=list((h.state/'commands').glob('*/process.json'))[0]
    self.assertTrue(json.loads(process.read_bytes())['already_exited'])
 def test_missing_live_child_identity_stays_uncertain_without_terminal_receipt(self):
    h=self.host;h._mkdir=lambda path:Path(path).mkdir(mode=0o700,parents=True,exist_ok=True)
    child=types.SimpleNamespace(pid=12345,poll=lambda:None)
    with patch.object(linux.subprocess,'Popen',return_value=child),patch.object(Path,'read_text',side_effect=FileNotFoundError('No process identity')):
        with self.assertRaisesRegex(ContractError,'IDENTITY_UNCERTAIN_NO_REPLAY'):h.command(['/bin/true'])
    self.assertEqual(list((h.state/'commands').glob('*/result.json')),[])
 def test_canonical_legacy_retirement_proves_configuration_without_remote_calls(self):
    h=self.host;root=self.root/'cms';root.mkdir(mode=0o700)
    env=b'COMPOSE_PROJECT_NAME=darshan-pxe-drdo-cms\nBACKEND_PRIVATE_HOST=remote.fixture\nAPI_HOST_PORT=3000\n'
    nginx=b'proxy_pass https://remote.fixture:3000/api/v1/;\nproxy_pass https://remote.fixture:3000/socket.io/;\nproxy_ssl_verify on;\nproxy_ssl_server_name on;\nproxy_ssl_name remote.fixture;\nproxy_ssl_trusted_certificate /etc/nginx/tls/transport-ca.crt;\n'
    for name,data in (('.env.production',env),('nginx/default.conf',nginx),('tls/transport-ca.crt',b'fixture CA bytes'),('docker-compose.yml',b'fixture signed scope')):write(root/name,data)
    row={'id':'a'*64,'name':'darshan-pxe-drdo-cms-cms-1','image_id':'sha256:'+'b'*64,'project':'darshan-pxe-drdo-cms','service':'cms','working_dir':str(root),'config_files':str(root/'docker-compose.yml'),
        'mounts':[{'Source':str(root/'nginx/default.conf'),'Destination':'/etc/nginx/conf.d/default.conf','RW':False},{'Source':str(root/'tls'),'Destination':'/etc/nginx/tls','RW':False}],
        'restart_policy':{'Name':'unless-stopped','MaximumRetryCount':0},'status':'running','exit_code':0}
    binding={'endpoint':'https://remote.fixture:3000','tls_server_name':'remote.fixture','env_file':str(root/'.env.production'),'nginx_file':str(root/'nginx/default.conf'),'ca_file':str(root/'tls/transport-ca.crt'),'ca_sha256':linux.sha(b'fixture CA bytes')}
    files=h._files([root/'.env.production',root/'nginx/default.conf',root/'tls/transport-ca.crt',root/'docker-compose.yml'])
    execution={'schema_version':2,'runtime_profile':linux.RUNTIME_PROFILE,**{key:h.descriptor[key] for key in ('site','environment','release')},'descriptor_sha256':canonical_sha256(h.descriptor),
        'legacy':{'project':'darshan-pxe-drdo-cms','containers':[row],'files':files,'backend_binding':binding}}
    body=json.dumps(execution).encode();write(h.package/'site/execution.json',body)
    manifest=(linux.sha(body)+'  site/execution.json\n').encode();write(h.package/'checksums/PACKAGE_SHA256SUMS.txt',manifest)
    trust={'status':'PASS','descriptor_sha256':canonical_sha256(h.descriptor),'manifest_sha256':linux.sha(manifest)}
    inventory={'coverage_complete':True,'host_matches':True,'classification':'UNMANAGED_INCONSISTENT','blockers':['PRIOR_STATE_REQUIRES_CORROBORATION'],'volumes_present':[],'installed_model':None}
    def local_units(args,**kwargs):
        self.assertEqual(args[:2],['systemctl','list-unit-files'])
        return types.SimpleNamespace(returncode=0,stdout=b'',stderr=b'')
    with patch.object(linux.os,'geteuid',return_value=0),patch.object(linux.LinuxExecutionHost,'_docker',return_value=[row]),patch.object(linux.subprocess,'run',side_effect=local_units):
        result=linux.inspect_legacy_admission(package_path=h.package,intent={**h.intent,'action':'legacy-cms'},descriptor=h.descriptor,inventory=inventory,trust_receipt=trust)
    self.assertEqual(result['classification'],'LEGACY_CMS');self.assertEqual(result['blockers'],[])
    self.assertIn('NO_REMOTE_HEALTH',result['legacy_cms']['verification_scope'])
    with patch.object(linux.os,'geteuid',return_value=0),patch.object(linux.subprocess,'run',return_value=types.SimpleNamespace(returncode=0,stdout=b'darshan-cms.service enabled enabled\n',stderr=b'')):
        refused=linux.inspect_legacy_admission(package_path=h.package,intent={**h.intent,'action':'legacy-cms'},descriptor=h.descriptor,inventory=inventory,trust_receipt=trust)
    self.assertEqual(refused['linux_admission']['status'],'BLOCKED');self.assertNotEqual(refused['classification'],'LEGACY_CMS')
 def cohort_receipt(self,completed=True):
    h=self.host;h.original_operation='update'
    item={'id':'a'*64,'name':'owned-api','role':'backend','service':'api','image_id':'sha256:'+'b'*64,
        'mounts':[{'Type':'bind','Source':'/original/a','Destination':'/a','RW':False},{'Type':'bind','Source':'/original/b','Destination':'/b','RW':False}]}
    baseline={'files':{},'file_roots':[],'volume_objects':[],'containers':[],'unrelated_containers':[]};h._baseline=lambda:baseline
    receipt={'status':'PASS','step':'STAGE_ROLES','transaction_id':'fixture-tx','detail':{},'post_owned_containers':[copy.deepcopy(item)],'post_owned_authority':{},'post_authority_outbox':{}}
    receipt['sha256']=canonical_sha256(receipt);write(h.state/'steps/STAGE_ROLES.json',json.dumps(receipt).encode())
    record={'operation':'update','baseline_sha256':linux.complete_digest(baseline),'completed_steps':['STAGE_ROLES'] if completed else [],'effect_receipts':{'EXEC_STAGE_ROLES':receipt} if completed else {},'last_effect':'EXEC_STAGE_ROLES'}
    h._docker=lambda:[item];return h,item,record
 def test_post_step_mount_reordering_passes_but_image_id_and_mount_drift_refuse(self):
    h,item,record=self.cohort_receipt();item['mounts'].reverse();self.assertTrue(h.revalidate_execution(record))
    for field,value in (('id','c'*64),('image_id','sha256:'+'d'*64)):
        prior=item[field];item[field]=value
        with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):h.revalidate_execution(record)
        item[field]=prior
    item['mounts'][0]['Source']='/changed'
    with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):h.revalidate_execution(record)
 def test_pending_terminal_host_receipt_precedes_engine_done(self):
    h,item,record=self.cohort_receipt(completed=False)
    self.assertTrue(h.revalidate_execution(record))
    item['id']='f'*64
    with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):h.revalidate_execution(record)
 def test_new_authority_identity_is_bound_after_each_step(self):
    h,item,record=self.cohort_receipt();h._authority_snapshot=lambda:{'new-authority':{'sha256':'changed'}}
    with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):h.revalidate_execution(record)
 def test_existing_outbox_leaves_are_immutable_while_new_outputs_are_allowed(self):
    h=self.host;outbox=self.root/'outbox';write(outbox/'old.json',b'old immutable proof')
    before=h._files([outbox],include_outputs=True);write(outbox/'new.json',b'new proof output')
    h._preserve_outbox(before)
    write(outbox/'old.json',b'changed proof')
    with self.assertRaisesRegex(ValueError,'PRESERVATION_CHANGED'):h._preserve_outbox(before)
 def test_already_ended_media_requires_actual_pending_zero_database_barrier(self):
    h=self.host;managed='0e972444-ffca-4d3f-8a6e-b0fda660c2d0';node='c3a70363-b514-4798-9431-0a032000c8da';epoch='40fb31ed-39ea-4976-abb2-30d0e30ddb28';witness='17fbeb3e-9f42-4f9e-8514-3e7a6222cd7d'
    cid='a'*64;image='sha256:'+'b'*64
    active=Path('/etc/darshan/sites/fixture/live/host/active.env')
    active_raw=('DARSHAN_MEDIA_CONTAINER_ID='+cid+'\nDARSHAN_MEDIA_IMAGE_ID='+image+'\nDARSHAN_MEDIA_NODE_INSTANCE_ID='+managed+'\n').encode()
    proof={'managed_instance_id':managed,'node_instance_id':node,'authority_epoch':epoch,'witness_id':witness};body=json.dumps(proof).encode()
    outbox=active.parent/'witness-outbox';records={str(active):active_raw,str(Path('/etc/darshan/media-watchdog')/(managed+'.env')):active_raw,
        str(outbox/(managed+'.json')):body,str(outbox/(managed+'.ack')):json.dumps({'witness_id':witness,'body_sha256':linux.sha(body)}).encode(),
        '/etc/darshan/sites/fixture/live/backend/authority.json':json.dumps({'epoch_id':epoch}).encode()}
    row={'Id':cid,'Image':image,'Config':{'Labels':{'com.docker.compose.project':'darshan-fixture-media','com.docker.compose.project.working_dir':str(h.old/'media')}},'State':{'Running':False}}
    h.command=lambda *args,**kw:json.dumps([row]);h._application_identity=lambda:('customdb','serviceowner');calls=[];h._role=lambda *args:calls.append(args)
    observed={**proof,'proof_body_sha256':linux.sha(body),'observed_dead_at':'2026-12-11T00:00:00Z','accepting_new_runs':False,'pending_runs':0,'pending_admissions':0}
    def pg(sql,database):
        self.assertIn('READ ONLY',sql)
        for relation in ('live_media_nodes','live_media_death_witnesses','live_runs','live_admissions'):self.assertIn('public.'+relation,sql)
        return json.dumps(observed)
    h._pg=pg;native_exists=Path.exists
    with patch.object(Path,'exists',lambda p:True if p==active else native_exists(p)),patch.object(linux,'read',side_effect=lambda p,**kw:records[str(p)]):
        observed['pending_admissions']=1
        with self.assertRaisesRegex(ContractError,'DATABASE_RETIREMENT_BARRIER'):h._retire_media(h.old)
        self.assertEqual(calls,[])
        observed['pending_admissions']=0;h._retire_media(h.old)
    self.assertEqual(calls,[(h.old,'backend','./live-runtime.sh','disable')])
 def test_configured_mount_identity_rejects_foreign_source_and_access(self):
    h=self.host;service={'volumes':[{'type':'bind','source':'/approved','target':'/inside','read_only':True}],'tmpfs':['/tmp:mode=1777']}
    row={'mounts':[{'Type':'bind','Source':'/approved','Destination':'/inside','RW':False,'Propagation':'rprivate'}]}
    h._verify_configured_mounts(service,{},row)
    row['mounts'][0]['Source']='/foreign'
    with self.assertRaisesRegex(ContractError,'BIND_SOURCE_CHANGED'):h._verify_configured_mounts(service,{},row)
    row['mounts'][0].update(Source='/approved',RW=True)
    with self.assertRaisesRegex(ContractError,'TYPE_OR_ACCESS_CHANGED'):h._verify_configured_mounts(service,{},row)
 def test_completed_catalog_receipt_is_bound_to_exact_original_transaction(self):
    h=self.host;identity={'site':'fixture','transaction_id':'fixture-tx','from_release':'old','to_release':'new','contract_sha256':'a'*64}
    fp={'status':'PASS','schema_sha256':'b'*64,'ledger_sha256':'c'*64}
    receipt={'status':'PASS','step':'VERIFY_COHORT','transaction_id':'fixture-tx','detail':{'database_fingerprint':fp}};receipt['sha256']=canonical_sha256(receipt)
    record={'phase':'EXECUTION_COMPLETE','identity':identity,'completed_steps':['VERIFY_COHORT'],'effect_receipts':{'EXEC_VERIFY_COHORT':receipt}}
    record['sha256']=canonical_sha256(record);journal=json.dumps(record).encode()
    selected={'phase':'EXECUTION_COMPLETE','identity':identity,'transaction_id':'fixture-tx','checksum_verified':True,'ownership_verified':True,'original_package_verified':True,
        'environment':'staging','original_manifest_sha256':'d'*64,'operation':'reset','journal_sha256':linux.sha(journal)}
    inventory={'journals':[selected]};trust={'manifest_sha256':'d'*64};root=Path('/var/lib/darshan/single-vm/fixture/lifecycle-transactions/fixture-tx')
    inputs={str(root/'journal.json'):journal,str(root/'steps/VERIFY_COHORT.json'):json.dumps(receipt).encode()}
    with patch.object(linux,'read',side_effect=lambda path,**kw:inputs[str(path)]):
        self.assertEqual(linux.completed_catalog_receipt(inventory,h.intent,h.descriptor,trust,'a'*64),fp)
        h.intent['from_release']='other';self.assertIsNone(linux.completed_catalog_receipt(inventory,h.intent,h.descriptor,trust,'a'*64))
        h.intent['from_release']='old';selected['journal_sha256']='0'*64
        with self.assertRaisesRegex(ContractError,'JOURNAL_BINDING_CHANGED'):linux.completed_catalog_receipt(inventory,h.intent,h.descriptor,trust,'a'*64)
 def test_all_incoming_image_references_are_checked_before_any_load(self):
    h=self.host;image='sha256:'+'a'*64
    for role in linux.ROLES:write(h.new/role/'images/IMAGE_MANIFEST.tsv',('fixture.tar\tshared/image:tag\t'+image+'\tamd64\tlinux\tsha256:'+'b'*64+'\n').encode())
    calls=[];existing=[{'Id':image,'RepoTags':['shared/image:tag'],'RepoDigests':[]}]
    def command(args,**kwargs):
        calls.append(args)
        return image+'\n' if args[:3]==['docker','image','ls'] else json.dumps(existing)
    h.command=command
    with patch.object(linux,'inspect_image_archive',side_effect=lambda path,ref,config,**kwargs:{ref:kwargs['expected_native_id']}):
        self.assertEqual(h._preflight_image_references(),{'shared/image:tag':image})
        existing[0]['Id']='sha256:'+'c'*64
        with self.assertRaisesRegex(ContractError,'REFERENCE_COLLISION_BEFORE_LOAD'):h._preflight_image_references()
    self.assertFalse(any('load' in args for args in calls))
 def test_reset_recovery_resumes_proven_inverse_without_sql_or_old_media_replay(self):
    h=self.host;calls=[];old_uuid='0e972444-ffca-4d3f-8a6e-b0fda660c2d0';fresh_uuid='c3a70363-b514-4798-9431-0a032000c8da'
    services=[('data','postgres'),('valkey','valkey'),('backend','api'),('backend','worker'),('cms','cms'),('media','media'),('observability','prometheus')]
    original_rows=[{'id':format(i+1,'064x'),'name':role+'-'+service,'role':role,'service':service,'image_id':'sha256:'+'b'*64,'working_dir':str(h.old/role),
        'restart_policy':{'Name':'no' if role=='media' else 'unless-stopped','MaximumRetryCount':0},'mounts':[],'status':'running','exit_code':0,
        **({'live_runtime_enabled':True} if role=='backend' else {})} for i,(role,service) in enumerate(services)]
    current=copy.deepcopy(original_rows)
    for row in current:row['working_dir']=str(h.new/row['role']);row['restart_policy']={'Name':'no','MaximumRetryCount':0}
    fingerprint={'status':'PASS','database':{'oid':123,'name':'customdb','owner':'serviceowner'},'schema_sha256':'a'*64,'ledger_sha256':'b'*64}
    baseline={'database':fingerprint,'containers':original_rows,'media_binding':{'managed_instance_id':old_uuid}}
    h._baseline=lambda:baseline;h._docker=lambda:current;h._database=lambda:copy.deepcopy(fingerprint);h._preserve=lambda:True
    h._recovery=lambda *args:None;h._quiesce=lambda root:calls.append('contain-candidate');h._verify_database_pair=lambda *args:calls.append('readback-pair')
    h._role=lambda *args:calls.append('prepare-old-'+args[1])
    def start(role,file,*args):
        calls.append('old-'+role+'-'+file)
        for row in current:row['working_dir']=str(h.old/row['role'])
    h._rollback_entry=start
    h._health=lambda root:{'status':'PASS','database_fingerprint':copy.deepcopy(fingerprint),'cohort_sha256':linux.complete_digest(current)}
    media={'managed_instance_id':fresh_uuid,'container_id':format(6,'064x'),'image_id':'sha256:'+'b'*64,'release':'old','pin_sha256':'c'*64};h._media_binding=lambda:media
    def policy(cid,value):
        calls.append('restore-policy')
        next(row for row in current if row['id']==cid)['restart_policy']=dict(value)
    h._restore_policy=policy
    split={'old_oid':123,'new_oid':456,'retired_database':'retired_fixture','new_database':'customdb','failed_database':'failed_fixture'}
    write(h.state/'database-split.json',json.dumps(split).encode())
    original_cache=b'fixture scoped old cache';write(h.state/'valkey-before-reset.v1.json',original_cache)
    backup={'status':'PASS','snapshot_sha256':linux.sha(original_cache)};write(h.state/'valkey-before-reset.receipt.json',json.dumps(backup).encode())
    def snapshot(contract,url,path):
        calls.append('snapshot-failed-cache');write(path,b'fixture failed candidate cache')
        return {'status':'PASS','snapshot_sha256':linux.sha(Path(path).read_bytes())}
    def reset(*args):calls.append('clear-approved-cache');return {'status':'PASS','after_keys':0}
    def restore(*args):calls.append('restore-old-cache');return {'status':'PASS','snapshot_sha256':backup['snapshot_sha256'],'logical_contents_verified':True,'absolute_expiry_verified':True}
    h._cache_inputs=lambda **kwargs:(types.SimpleNamespace(snapshot_application_cache=snapshot,reset_application_cache=reset,restore_application_cache=restore),h.state/'contract',h.state/'url')
    def pg(text,database):
        calls.append('inverse-sql');output=json.dumps({'status':'PASS','restored_oid':123,'retained_failed_oid':456})
        directory=h.state/'commands'/('f'*32);write(directory/'intent.json',json.dumps({'stdin_sha256':linux.sha(text.encode())}).encode())
        write(directory/'stdout',output.encode());write(directory/'stderr',b'')
        terminal=json.dumps({'exit':0,'stdout_sha256':linux.sha(output.encode()),'stderr_sha256':linux.sha(b'')}).encode();write(directory/'result.json',terminal)
        h.last_command_receipt={'path':str(directory/'result.json'),'sha256':linux.sha(terminal)};return output
    h._pg=pg;metadata={'phase':'PREPARED','fenced':True};proofs=[]
    def publish(site,receipt):proofs.append(receipt);metadata.update(phase='REPLACEMENT_RESTORED',fenced=False)
    h.publisher=types.SimpleNamespace(status=lambda site:metadata,bind_replacement_databases=lambda *args:calls.append('bind-oids'),restore_after_replacement_recovery=publish)
    record={'operation':'reset','database_mutation_started':True,'baseline_sha256':linux.complete_digest(baseline),'effect_receipts':{'EXEC_BACKUP_CACHE':{'detail':{'cache_snapshot':backup}}}}
    native_hash=linux.file_sha
    with patch.object(linux,'file_sha',side_effect=lambda path,owner:native_hash(Path(path),os.geteuid())):
        result=h._recover_reset(record);self.assertTrue(result['job_storage_preserved']);self.assertEqual(result['actual_job_execution_acceptance'],'NOT RUN')
        self.assertTrue(h.verify_recovery_receipt(result,record))
        (h.state/'steps/RECOVERY.json').unlink() # Owned fixture: crash before terminal effect publication.
        probe=h.reconcile_execution_step('RECOVERY',record);self.assertEqual(probe['outcome'],'RESUMABLE');self.assertTrue(h.verify_recovery_progress(probe['progress'],record))
        h._recover_reset(record)
        self.assertEqual(calls.count('inverse-sql'),1);self.assertEqual(calls.count('clear-approved-cache'),1);self.assertEqual(calls.count('restore-old-cache'),1)
        self.assertEqual(calls.count('old-media-start.sh'),1);self.assertEqual(proofs[0],proofs[1])
        (h.state/'steps/RECOVERY.json').unlink();(h.state/'reset-old-cohort.receipt.json').unlink()
        self.assertEqual(h.reconcile_execution_step('RECOVERY',record)['outcome'],'AMBIGUOUS')
        with self.assertRaisesRegex(ContractError,'START_OUTCOME_UNKNOWN_NO_REPLAY'):h._recover_reset(record)
 def test_pre_sql_managed_recovery_reuses_old_cohort_without_sql_or_cache_mutation(self):
    h=self.host;h.original_operation='update';calls=[];old_uuid='0e972444-ffca-4d3f-8a6e-b0fda660c2d0';fresh_uuid='c3a70363-b514-4798-9431-0a032000c8da'
    fingerprint={'status':'PASS','database':{'oid':123,'name':'customdb','owner':'serviceowner'}}
    baseline={'database':fingerprint,'media_binding':{'managed_instance_id':old_uuid},'containers':[]};h._baseline=lambda:baseline;h._database=lambda:copy.deepcopy(fingerprint)
    h._pg=lambda *args:(_ for _ in ()).throw(AssertionError('No inverse SQL before database mutation'))
    h._cache_inputs=lambda *args,**kw:(_ for _ in ()).throw(AssertionError('No cache clear/restore before SQL'))
    h._quiesce=lambda root:calls.append(('contain',root))
    h._restore_original_policies=lambda rows:calls.append(('policies',rows))
    metadata={'phase':'PREPARED','fenced':True}
    def publish(site,started):
        self.assertFalse(started);metadata.update(phase='RESTORED',fenced=False);calls.append(('old-metadata',site))
    h.publisher=types.SimpleNamespace(status=lambda site:metadata,restore_before_migration=publish)
    def old_cohort(binding,prefix,original):
        self.assertEqual(prefix,'pre-sql');self.assertEqual(original,fingerprint)
        path=h.state/'pre-sql-old-cohort.receipt.json'
        if not path.exists():
            calls.append(('shared-original-cohort-with-fresh-media',fresh_uuid))
            write(h.state/'pre-sql-old-start.intent.json',json.dumps(binding).encode())
            write(path,json.dumps(dict(binding,media_binding={'managed_instance_id':fresh_uuid},command_receipts=[])).encode())
        return json.loads(path.read_bytes()),[]
    h._restore_original_cohort=old_cohort
    record={'operation':'update','database_mutation_started':False,'baseline_sha256':linux.complete_digest(baseline)}
    result=h.recover_execution(record);self.assertFalse(result['sql_inverse_performed']);self.assertFalse(result['cache_reset_or_restore_performed'])
    self.assertEqual(result['managed_media_instance'],fresh_uuid);self.assertTrue(h.verify_recovery_receipt(result,record))
    (h.state/'steps/RECOVERY.json').unlink() # Owned fixture: terminal journal handoff interruption.
    probe=h.reconcile_execution_step('RECOVERY',record);self.assertEqual(probe['outcome'],'RESUMABLE');self.assertTrue(h.verify_recovery_progress(probe['progress'],record))
    h.recover_execution(record)
    self.assertEqual(calls.count(('shared-original-cohort-with-fresh-media',fresh_uuid)),1)
    self.assertEqual(calls.count(('contain',h.old)),1);self.assertEqual(calls.count(('contain',h.new)),1)

if __name__=='__main__':unittest.main()

"""Execute real Ubuntu bootstrap on temporary RSA-signed source fixtures.
No service/DB/install effects. A passing query is not deployment qualification.
"""
import hashlib,json,os,shutil,subprocess,tempfile,unittest,uuid
from pathlib import Path
from deployment.contract.tests.fixtures import descriptor
ROOT=Path(__file__).resolve().parents[2]
class PublicCommand(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(prefix='darshan-public-command-test-');self.addCleanup(self.temp.cleanup)
  self.base=Path(self.temp.name);self.package=self.base/'package';self.package.mkdir()
  for directory in ('contract','discovery'):
   for p in (ROOT/'deployment'/directory).rglob('*.py'):
    if 'tests' in p.parts:continue
    dest=self.package/'runtime/deployment'/directory/p.relative_to(ROOT/'deployment'/directory);dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(p,dest)
  shutil.copyfile(ROOT/'deployment/main.py',self.package/'runtime/deployment/main.py')
  shutil.copyfile(ROOT/'deployment/capabilities.py',self.package/'runtime/deployment/capabilities.py')
  script=self.package/'runtime/scripts/single-vm/inspect-single-vm.py';script.parent.mkdir(parents=True);shutil.copyfile(ROOT/'scripts/single-vm/inspect-single-vm.py',script)
  (self.package/'site').mkdir();(self.package/'site/descriptor.json').write_text(json.dumps(descriptor()))
  (self.package/'fixture-run.json').write_text(json.dumps({'run':uuid.uuid4().hex,'scope':'isolated signed test fixture only'}))
  (self.package/'checksums').mkdir();self.key=self.base/'private.key';self.pub=self.base/'external-public.pem'
  self.run_(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',str(self.key)])
  self.key.chmod(0o600);self.run_(['openssl','pkey','-in',str(self.key),'-pubout','-out',str(self.pub)]);self.pub.chmod(0o644)
  der=self.run_(['openssl','pkey','-pubin','-in',str(self.pub),'-outform','DER']).stdout
  self.pin=hashlib.sha256(der).hexdigest()
  self.manifest=self.package/'checksums/PACKAGE_SHA256SUMS.txt'
  self.manifest.write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.relative_to(self.package).as_posix()+'\n' for p in sorted(self.package.rglob('*')) if p.is_file()))
  self.hash=hashlib.sha256(self.manifest.read_bytes()).hexdigest()
  self.run_(['openssl','dgst','-sha256','-sign',str(self.key),'-out',str(self.package/'checksums/PACKAGE_SHA256SUMS.sig'),str(self.manifest)])
  anchor=Path('/var/lib/darshan/deployment-deliveries') if os.geteuid()==0 else Path.home()/'.cache/darshan/verified-deliveries'
  self.seal=anchor/self.hash
  def cleanup():
   if self.seal.exists() and self.seal.name==self.hash:shutil.rmtree(self.seal)
   for p in anchor.glob('.partial-*'):
    # Never remove another test/run's partial delivery.
    if (p/'site/descriptor.json').exists() and not (p/'checksums/PACKAGE_SHA256SUMS.txt').exists():pass
  self.addCleanup(cleanup)
 def run_(self,args):return subprocess.run(args,check=True,capture_output=True)
 def command(self,action='status',extra=()):
  return subprocess.run(['bash',str(ROOT/'deployment/deploy.sh'),'--package',str(self.package),'--expected-manifest-sha256',self.hash,'--trust-anchor',str(self.pub),'--trust-anchor-sha256',self.pin,'--operation',action,*extra],capture_output=True,text=True,timeout=60)
 def test_real_entrypoint_status_verifies_before_readonly_discovery(self):
  r=self.command();self.assertIn(r.returncode,(0,2),r.stdout+r.stderr)
  result=json.loads(r.stdout);self.assertTrue(self.seal.exists());self.assertFalse(result['runtime_actions_enabled']);self.assertEqual(result['desktop_playback'],'NOT RUN')
  self.assertEqual(result['public_command'],'deploy.sh')
  self.assertEqual(result['scope'],'PURE_OPERATION_ADMISSION')
  self.assertNotIn('error_class',result)
 def test_missing_explicit_operation_and_trust_is_structured_block(self):
  r=subprocess.run(['bash',str(ROOT/'deployment/deploy.sh')],capture_output=True,text=True)
  self.assertEqual(r.returncode,2);self.assertEqual(json.loads(r.stdout)['status'],'BLOCKED')
 def test_manifest_tamper_does_not_import_code(self):
  sentinel=self.base/'untrusted-executed'
  (self.package/'runtime/deployment/__init__.py').write_text('from pathlib import Path\nPath('+repr(str(sentinel))+').touch()\n')
  r=self.command();self.assertEqual(r.returncode,2);self.assertIn('PACKAGE_CLOSURE_MISMATCH',r.stdout);self.assertFalse(sentinel.exists())
 def test_cached_extra_init_is_rejected_before_import(self):
  r=self.command();self.assertIn(r.returncode,(0,2),r.stdout+r.stderr)
  sentinel=self.base/'cached-untrusted-executed'
  p=self.seal/'runtime/deployment/__init__.py';p.write_text('from pathlib import Path\nPath('+repr(str(sentinel))+').touch()\n');p.chmod(0o600)
  r=self.command();self.assertEqual(r.returncode,2);self.assertTrue('SEALED_PACKAGE_CLOSURE_MISMATCH' in r.stdout or 'UNSAFE_SEALED_ENTRY' in r.stdout,r.stdout);self.assertFalse(sentinel.exists())
 def test_wrong_independent_pin_and_in_package_key_rejected(self):
  good=self.pin;self.pin='0'*64;r=self.command();self.assertEqual(r.returncode,2);self.assertIn('KEY_PIN_MISMATCH',r.stdout)
  self.pin=good;self.pub=self.package/'supplied-public.pem';self.pub.write_text('not trusted')
  r=self.command();self.assertIn('EXTERNAL_TRUST_ANCHOR_REQUIRED',r.stdout)
 def test_reset_without_explicit_scope_is_blocked_before_discovery(self):
  r=self.command('reset',('--authorization-ref','staging/reset-approval','--from-release','release-01','--transaction-id','fixture-reset'))
  self.assertEqual(r.returncode,2);self.assertIn('RESET',r.stdout);self.assertFalse(json.loads(r.stdout)['runtime_actions_enabled'])
 def candidate_package(self,include_controller=True):
  from deployment.tests.test_staging_candidate import descriptor as candidate_descriptor,contract
  (self.package/'site/descriptor.json').write_text(json.dumps(candidate_descriptor()))
  (self.package/'site/staging-candidate.json').write_text(json.dumps(contract()))
  if include_controller:shutil.copyfile(ROOT/'deployment/staging_candidate.py',self.package/'runtime/deployment/staging_candidate.py')
  self.manifest.write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.relative_to(self.package).as_posix()+'\n' for p in sorted(self.package.rglob('*')) if p.is_file() and p not in (self.manifest,self.package/'checksums/PACKAGE_SHA256SUMS.sig')))
  self.hash=hashlib.sha256(self.manifest.read_bytes()).hexdigest()
  self.run_(['openssl','dgst','-sha256','-sign',str(self.key),'-out',str(self.package/'checksums/PACKAGE_SHA256SUMS.sig'),str(self.manifest)])
 def test_signed_candidate_routes_to_collection_gate_not_normal_mutation(self):
  self.candidate_package()
  r=self.command('resume',('--scope-id','r2-resume'))
  self.assertEqual(r.returncode,2,r.stdout+r.stderr)
  result=json.loads(r.stdout)
  self.assertEqual(result['reason'],'STAGING_OPERATION_ADMISSION_RECORDS_REQUIRED')
  self.assertFalse(result['runtime_actions_enabled'])
  self.assertTrue(result['requires_new_immutable_candidate'])
  self.assertNotIn('inventory',result)
 def test_signed_candidate_without_controller_cannot_fall_through(self):
  self.candidate_package(include_controller=False)
  r=self.command('resume',('--scope-id','r2-resume'))
  self.assertEqual(r.returncode,2,r.stdout+r.stderr)
  self.assertEqual(json.loads(r.stdout)['reason'],'STAGING_CANDIDATE_CONTROLLER_CLOSURE_REQUIRED')
 def test_signed_v2_r2_scope_requires_normal_authorization_before_mutation_import(self):
  from deployment.tests.test_staging_supersession_candidate import inputs
  d,c=inputs()
  (self.package/'site/descriptor.json').write_text(json.dumps(d))
  (self.package/'site/staging-candidate.json').write_text(json.dumps(c))
  (self.package/'site/r2-supersession.json').write_text('{}')
  c['runtime_contract']['sha256']=hashlib.sha256(b'{}').hexdigest()
  (self.package/'site/staging-candidate.json').write_text(json.dumps(c))
  shutil.copyfile(ROOT/'deployment/staging_candidate.py',self.package/'runtime/deployment/staging_candidate.py')
  self.manifest.write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.relative_to(self.package).as_posix()+'\n' for p in sorted(self.package.rglob('*')) if p.is_file() and p not in (self.manifest,self.package/'checksums/PACKAGE_SHA256SUMS.sig')))
  self.hash=hashlib.sha256(self.manifest.read_bytes()).hexdigest()
  self.run_(['openssl','dgst','-sha256','-sign',str(self.key),'-out',str(self.package/'checksums/PACKAGE_SHA256SUMS.sig'),str(self.manifest)])
  scope=c['operation_scopes'][0]
  r=self.command('resume',('--scope-id',scope['id'],'--transaction-id',scope['transaction_id'],
      '--from-release',scope['from_release'],'--authorization-ref','wrong'))
  self.assertEqual(r.returncode,2,r.stdout+r.stderr)
  value=json.loads(r.stdout)
  self.assertEqual(value['status'],'BLOCKED');self.assertFalse(value['runtime_actions_enabled'])
  self.assertEqual(value['reason'],'SITE_ENVIRONMENT_ACTION_AUTHORIZATION_REQUIRED')
if __name__=='__main__':unittest.main()

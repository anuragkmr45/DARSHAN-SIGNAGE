"""Real fixture RSA verification/copy; no imports of delivered code or target calls."""
import hashlib
from pathlib import Path
import subprocess,tempfile,unittest
HERE=Path(__file__).resolve().parent
SOURCE=(HERE/'start-replacement.sh').read_text().split("<<'PY'\n",1)[1].split('\nPY\n',1)[0]
class Launcher(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name);self.src=self.root/'source';self.src.mkdir(mode=0o700)
  self.key=self.root/'fixture.key';self.pub=self.root/'fixture.pem'
  subprocess.run(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',str(self.key)],check=True,capture_output=True)
  self.key.chmod(0o600)
  subprocess.run(['openssl','pkey','-in',str(self.key),'-pubout','-out',str(self.pub)],check=True,capture_output=True)
  self.ns={'__name__':'isolated_fixture_not_main'};exec(compile(SOURCE,'trusted-inline-launcher','exec'),self.ns)
  der=subprocess.check_output(['openssl','pkey','-pubin','-in',str(self.pub),'-outform','DER'])
  self.ns['PIN']=hashlib.sha256(der).hexdigest()
  for name in ['replacement_control.py','replacement_host.py','replacement_actuation.py','replacement_transaction.py','legacy_import.py','preservation.py','database_fingerprint.py','update_metadata.py','single_vm_update.py','SINGLE_VM.json','REPLACEMENT.json','trust/release-signing.pem']:
   p=self.src/name;p.parent.mkdir(mode=0o700,exist_ok=True);p.write_bytes(self.pub.read_bytes() if name.endswith('.pem') else b'NEVER IMPORT OR EXECUTE THIS FIXTURE\n')
  (self.src/'checksums').mkdir(mode=0o700)
  manifest=''.join(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.relative_to(self.src).as_posix()+'\n' for p in sorted(self.src.rglob('*')) if p.is_file())
  self.manifest=self.src/'checksums/PACKAGE_SHA256SUMS.txt';self.manifest.write_text(manifest)
  self.hash=hashlib.sha256(self.manifest.read_bytes()).hexdigest()
  subprocess.run(['openssl','dgst','-sha256','-sign',str(self.key),'-out',str(self.src/'checksums/PACKAGE_SHA256SUMS.sig'),str(self.manifest)],check=True)
 def seal(self):return self.ns['seal'](self.src,self.hash,self.root/'deliveries')
 def test_copies_authenticated_bytes_and_reuses_only_verified_cache(self):
  dest=self.seal();self.assertEqual((dest/'replacement_control.py').read_bytes(),(self.src/'replacement_control.py').read_bytes())
  (self.src/'replacement_control.py').write_text('tampered source is never imported')
  self.assertEqual(self.seal(),dest)
  (dest/'replacement_control.py').write_text('tampered protected cache')
  with self.assertRaisesRegex(RuntimeError,'PAYLOAD_HASH_MISMATCH'):self.seal()
 def test_rejects_modified_import_before_publishing_delivery(self):
  (self.src/'replacement_host.py').write_text('untrusted import')
  with self.assertRaisesRegex(RuntimeError,'PAYLOAD_HASH_MISMATCH'):self.seal()
  self.assertFalse((self.root/'deliveries'/self.hash).exists())
 def test_rejects_link_and_wrong_independent_key(self):
  p=self.src/'replacement_host.py';p.unlink();p.symlink_to(self.src/'replacement_control.py')
  with self.assertRaisesRegex(RuntimeError,'LINKED_PAYLOAD'):self.seal()
  self.ns['PIN']='0'*64
  with self.assertRaisesRegex(RuntimeError,'SIGNING_KEY_MISMATCH'):self.seal()
 def test_import_forwarding_is_exact_and_cannot_override_controller_arguments(self):
  header=(HERE/'start-replacement.sh').read_text().split('source_dir=',1)[0]
  script='id(){ echo 0; };\n'+header+'\nprintf "%s\\n" "$operation" "$manifest" "${bindings[@]}"\n'
  pins=['--original-manifest-sha256','b'*64,'--import-policy','/protected/policy',
        '--import-signature','/protected/signature','--import-public-key','/protected/key',
        '--import-policy-sha256','c'*64,'--import-authority-sha256','d'*64,
        '--original-package-authority-sha256','e'*64]
  result=subprocess.run(['bash','-c',script,'fixture','import-legacy','a'*64,*pins],capture_output=True,text=True)
  self.assertEqual(result.returncode,0,result.stderr)
  self.assertEqual(result.stdout.splitlines(),['import-legacy','a'*64,*pins])
  for args in (['--package','/untrusted'],['--import-policy','relative'],
               ['--original-manifest-sha256','b'*64,'--original-manifest-sha256','b'*64],
               ['--import-authority-sha256','invalid'],['--import-signature']):
   result=subprocess.run(['bash','-c',script,'fixture','import-legacy','a'*64,*args],capture_output=True)
   self.assertEqual(result.returncode,2,args)
  result=subprocess.run(['bash','-c',script,'fixture','apply','a'*64,'--import-policy','/protected/policy'],capture_output=True)
  self.assertEqual(result.returncode,2)
if __name__=='__main__':unittest.main()

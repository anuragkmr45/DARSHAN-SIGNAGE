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
  for name in ['replacement_control.py','replacement_host.py','replacement_actuation.py','replacement_transaction.py','update_metadata.py','single_vm_update.py','SINGLE_VM.json','REPLACEMENT.json','trust/release-signing.pem']:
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
if __name__=='__main__':unittest.main()

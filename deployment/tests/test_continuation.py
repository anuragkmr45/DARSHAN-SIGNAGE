"""Current outer binding tests; owned RSA files, no staging or runtime calls."""
import copy,hashlib,json,subprocess,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import deployment.continuation as c
from deployment.contract.site import canonical_sha256,ContractError
from legacy_import import ADDED_KEYS

def raw(value):return json.dumps(value,sort_keys=True).encode()
def sha(value):return hashlib.sha256(value).hexdigest()
def cmd(args):return subprocess.run(list(map(str,args)),capture_output=True,check=True)
class ContinuationBinding(unittest.TestCase):
 def setUp(self):
    self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.package=Path(self.tmp.name)
    (self.package/'site').mkdir();(self.package/'checksums').mkdir()
    self.key=self.package/'fixture-private';pub=self.package/'site/import-authority.pem'
    cmd(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',self.key]);cmd(['openssl','pkey','-in',self.key,'-pubout','-out',pub])
    pin=sha(cmd(['openssl','pkey','-pubin','-in',pub,'-outform','DER']).stdout)
    self.descriptor={'site':c.SITE,'environment':'staging','release':c.RELEASE}
    self.intent={**self.descriptor,'action':'resume','transaction_id':c.TRANSACTION}
    hashes={key:'a'*64 for key in ('journal','preservation','metadata','site_model','replacement_contract','package_manifest')}
    policy={'schema_version':1,'kind':'LEGACY_PRE_FENCE_IMPORT',**self.descriptor,'transaction_id':c.TRANSACTION,'from_release':c.OLD,
        'to_release':c.RELEASE,'original_hashes':hashes,'allowed_added_fields':sorted(ADDED_KEYS),'authorization_ref':'FIXTURE_ONLY','valid_until':'2027-01-01T00:00:00+00:00'}
    (self.package/'site/import-policy.json').write_bytes(raw(policy));cmd(['openssl','dgst','-sha256','-sign',self.key,'-out',self.package/'site/import-policy.sig',self.package/'site/import-policy.json'])
    state=Path('/var/lib/darshan/single-vm')/c.SITE/'replacement-transactions'/c.TRANSACTION
    self.config={'schema_version':1,'kind':'R2_PRE_FENCE_CONTINUATION',**self.descriptor,'transaction_id':c.TRANSACTION,'from_release':c.OLD,
        'original_manifest_sha256':'a'*64,'original_package_key_sha256':c.PIN,'original_state_path':str(state),
        'original_package_path':str(state/('package-'+'a'*64)),'original_hashes':hashes,'import_policy':{
            'path':'site/import-policy.json','signature_path':'site/import-policy.sig','public_key_path':'site/import-authority.pem','sha256':sha(raw(policy)),'authority_sha256':pin}}
    self.reader=patch.object(c.control.host_module,'read',side_effect=lambda p,**kw:Path(p).read_bytes());self.reader.start();self.addCleanup(self.reader.stop)
 def bind(self):
    (self.package/'site/continuation.json').write_bytes(raw(self.config))
    paths=sorted((self.package/'site').iterdir());manifest=''.join(sha(p.read_bytes())+'  '+p.relative_to(self.package).as_posix()+'\n' for p in paths).encode()
    (self.package/'checksums/PACKAGE_SHA256SUMS.txt').write_bytes(manifest)
    trust={'status':'PASS','manifest_sha256':sha(manifest),'descriptor_sha256':canonical_sha256(self.descriptor)}
    return c.continuation_binding(self.package,self.intent,self.descriptor,trust)
 def test_signed_current_binding_keeps_original_manifest_and_policy_separate(self):
    config,values=self.bind();self.assertEqual(config['transaction_id'],c.TRANSACTION)
    self.assertEqual(sha(values['path']),config['import_policy']['sha256'])
    self.assertEqual(config['original_manifest_sha256'],'a'*64)
 def test_wrong_transaction_or_original_path_is_refused_before_controller(self):
    self.config['original_package_path']='/tmp/arbitrary-code'
    with self.assertRaisesRegex(ContractError,'CANONICAL_ORIGINAL_R2_PATHS'):self.bind()
    self.config['original_package_path']=str(Path(self.config['original_state_path'])/('package-'+'a'*64));self.intent['transaction_id']='other'
    with self.assertRaisesRegex(ContractError,'EXACT_R2_CONTINUATION_CONTEXT'):self.bind()
 def test_production_cannot_import_r2(self):
    self.descriptor['environment']=self.intent['environment']=self.config['environment']='production'
    with self.assertRaisesRegex(ContractError,'EXACT_R2_CONTINUATION_CONTEXT'):self.bind()
 def test_unsigned_or_changed_policy_input_cannot_select_code(self):
    self.config['import_policy']['path']='/tmp/unsigned-policy'
    with self.assertRaisesRegex(ContractError,'MANIFESTED_IMPORT_POLICY_INPUTS'):self.bind()
 def test_import_authority_pin_is_independent_and_checked(self):
    self.config['import_policy']['authority_sha256']='0'*64
    with self.assertRaisesRegex(ValueError,'IMPORT_AUTHORITY_PIN_MISMATCH'):self.bind()
if __name__=='__main__':unittest.main()

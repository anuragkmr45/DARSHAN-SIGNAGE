import importlib.util
from pathlib import Path
import unittest
spec=importlib.util.spec_from_file_location('mapping',Path(__file__).with_name('normalize-host-mappings.py'));module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
TEXT='services:\n  api:\n    extra_hosts:\n      - "${DATA_PRIVATE_HOST}:${DATA_BIND_ADDRESS}"\n      - "${VALKEY_PRIVATE_HOST}:${VALKEY_BIND_ADDRESS}"\n    image: fixture\n'
class MappingTests(unittest.TestCase):
 def test_single_ip_needs_no_mapping(self):
  env={k:'192.168.128.74' for k in ['DATA_PRIVATE_HOST','DATA_BIND_ADDRESS','VALKEY_PRIVATE_HOST','VALKEY_BIND_ADDRESS']}
  self.assertIn('extra_hosts: []\n    image:',module.normalize(TEXT,env))
 def test_distinct_dns_names_keep_explicit_same_ip_routes(self):
  env={'DATA_PRIVATE_HOST':'data.site','DATA_BIND_ADDRESS':'192.168.128.74','VALKEY_PRIVATE_HOST':'valkey.site','VALKEY_BIND_ADDRESS':'192.168.128.74'}
  text=module.normalize(TEXT,env);self.assertIn('"data.site:192.168.128.74"',text);self.assertIn('"valkey.site:192.168.128.74"',text)
 def test_duplicate_alias_is_only_written_once(self):
  env={'DATA_PRIVATE_HOST':'Same.site','DATA_BIND_ADDRESS':'192.168.128.74','VALKEY_PRIVATE_HOST':'same.site','VALKEY_BIND_ADDRESS':'192.168.128.74'}
  self.assertEqual(module.normalize(TEXT,env).count('"same.site:192.168.128.74"'),1)
 def test_conflicting_alias_rejected(self):
  env={'DATA_PRIVATE_HOST':'same.site','DATA_BIND_ADDRESS':'192.168.128.74','VALKEY_PRIVATE_HOST':'same.site','VALKEY_BIND_ADDRESS':'192.168.128.75'}
  with self.assertRaisesRegex(ValueError,'Conflicting'):module.normalize(TEXT,env)
 def test_missing_mapping_input_rejected(self):
  with self.assertRaisesRegex(ValueError,'Missing host mapping'):module.normalize(TEXT,{})
if __name__=='__main__':unittest.main(verbosity=2)

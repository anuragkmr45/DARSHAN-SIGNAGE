import importlib.util
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('compact',Path(__file__).parents[1]/'compact_transfer.py')
c=importlib.util.module_from_spec(spec); spec.loader.exec_module(c)

class CompactSafety(unittest.TestCase):
    def test_paths(self):
        for name in ['../escape','/absolute','C:/ads','a\\b','a//b','a/CON.txt','a/name.','a/../b','a:b']:
            with self.subTest(name=name),self.assertRaises(ValueError): c.safe(name)
        self.assertEqual(c.safe('runtime/media/watchdog@.service'),'runtime/media/watchdog@.service')
    def test_mapping(self):
        def mapping(paths):
            return {'kind':c.KIND,'expandedDirectory':'kit','files':[{'path':p,'sha256':'a'*64,'bytes':1,'mode':0o600} for p in paths]}
        c.validate_mapping(mapping(['one/file','two/file']))
        for paths in [['A','a'],['a','a/b'],['a/b','A']]:
            with self.subTest(paths=paths),self.assertRaises(ValueError):c.validate_mapping(mapping(paths))
    def test_no_links(self):
        import tempfile,os
        with tempfile.TemporaryDirectory() as d:
            p=Path(d);(p/'a').write_text('test');os.link(p/'a',p/'b')
            with self.assertRaises(ValueError):c.files(p)
if __name__=='__main__':unittest.main()

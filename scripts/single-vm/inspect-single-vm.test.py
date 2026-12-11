import contextlib, hashlib, importlib.util, io, json, pathlib, subprocess, tempfile, unittest
from unittest.mock import patch
HERE=pathlib.Path(__file__).resolve().parent
class InspectorTests(unittest.TestCase):
    def setUp(self):
        spec=importlib.util.spec_from_file_location('inspector',HERE/'inspect-single-vm.py')
        self.m=importlib.util.module_from_spec(spec)
        with patch('subprocess.run',side_effect=AssertionError('import must not inspect')):spec.loader.exec_module(self.m)
    def test_import_has_no_inspection(self):self.assertTrue(callable(self.m.main))
    def test_hash_records_no_content(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'private';p.write_text('disposable-secret')
            v=self.m.digest(p);self.assertEqual(v['sha256'],hashlib.sha256(p.read_bytes()).hexdigest());self.assertNotIn('disposable-secret',str(v));self.assertEqual(p.read_text(),'disposable-secret')
    def test_symlink_not_followed(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'linked';p.symlink_to('/etc/passwd');self.assertTrue(self.m.digest(p)['linked']);self.assertIsNone(self.m.text(p))
    def test_failed_command_does_not_expose_output(self):
        with patch('subprocess.run',return_value=subprocess.CompletedProcess([],1,'secret-output','secret-error')):
            v=self.m.command(['dummy']);self.assertEqual(v['stdout'],'');self.assertNotIn('secret',str(v))
    def test_oversized_success_is_marked_truncated(self):
        with patch('subprocess.run',return_value=subprocess.CompletedProcess([],0,'x'*100001,'')):
            v=self.m.command(['dummy']);self.assertTrue(v['truncated']);self.assertEqual(len(v['stdout']),100000)
    def test_bad_site_model_and_container_response_preserve_inventory(self):
        for response in [{'exit':0,'stdout':'null','truncated':False},{'exit':0,'stdout':'{truncated','truncated':True},{'exit':1,'stdout':'','error':'failed'}]:
            with self.subTest(response=response),tempfile.TemporaryDirectory() as d:
                root=pathlib.Path(d)
                site=root/'opt/darshan/single-vm/fixture';site.mkdir(parents=True)
                (site/'SINGLE_VM.json').write_text('"scalar"')
                def path(value):return root/str(value).lstrip('/')
                def command(args):
                    if args[:3]==['docker','ps','-aq']:return {'exit':0,'stdout':'abcdefabcdef\n'}
                    if args[:2]==['docker','inspect']:
                        self.assertIn('--format',args)
                        self.assertNotIn('.Config.Env',args[3]);self.assertNotIn('.State.Health.Log',args[3])
                        return response
                    return {'exit':0,'stdout':''}
                capture=io.StringIO()
                with patch.object(self.m,'P',side_effect=path),patch.object(self.m,'command',side_effect=command),contextlib.redirect_stdout(capture):self.m.main()
                v=json.loads(capture.getvalue());self.assertEqual(len(v['inspection_errors']),1)
                self.assertTrue(v['installed_sites'][0]['files'][0]['parse_error']);self.assertEqual(v['containers'],[])
    def test_missing_file_reported(self):self.assertIn('error',self.m.digest(pathlib.Path('/nonexistent-darshan-inventory-fixture')))
if __name__=='__main__':unittest.main()

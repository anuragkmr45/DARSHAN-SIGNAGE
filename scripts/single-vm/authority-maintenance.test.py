#!/usr/bin/env python3
"""Maintenance helper policy with explicit host/Docker fixture adapters."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

class MaintenanceMountTests(unittest.TestCase):
    def test_one_shot_rw_only_for_quiesced_mutations(self):
        with tempfile.TemporaryDirectory(prefix='darshan-authority-maintenance-') as name:
            root=Path(name);(root/'bin').mkdir()
            shutil.copyfile(Path(__file__).with_name('authority-maintenance.sh'),root/'authority-maintenance.sh')
            (root/'.env.production').write_text('SITE_NAME=qa-authority-mount-fixture\n')
            def executable(name,source):
                p=root/'bin'/name;p.write_text(source);p.chmod(0o700)
            executable('id','#!/bin/sh\necho 0\n')
            executable('install','#!/bin/sh\nexit 0\n')
            executable('docker','''#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
args=sys.argv[1:]
if 'ps' in args:
    if os.environ.get('WRITERS_RUNNING')=='yes':print('owned-running-api')
elif 'run' in args:
    files=[args[i+1] for i,x in enumerate(args) if x=='-f']
    assert len(files)==2
    override=json.loads(Path(files[1]).read_text())
    Path(os.environ['TRACE']).write_text(json.dumps({'args':args,'override':override,'temporary':files[1]}))
else:raise SystemExit('Unexpected Docker action')
''')
            env={**os.environ,'PATH':str(root/'bin')+':'+os.environ['PATH'],'TRACE':str(root/'record.json')}
            for action in ['write','reconcile','check']:
                result=subprocess.run(['bash',str(root/'authority-maintenance.sh'),action,'--maintenance-confirmed'],env=env,capture_output=True,text=True)
                self.assertEqual(result.returncode,0,result.stderr)
                record=json.loads((root/'record.json').read_text());mount=record['override']['services']['api']['volumes'][0]
                self.assertEqual(mount['target'],'/run/darshan-authority')
                self.assertEqual(mount['source'],'/etc/darshan/sites/qa-authority-mount-fixture/ordinary-authority')
                self.assertEqual(mount['read_only'],action=='check')
                self.assertFalse(Path(record['temporary']).exists())
            (root/'record.json').unlink()
            denied=subprocess.run(['bash',str(root/'authority-maintenance.sh'),'write','--maintenance-confirmed'],env={**env,'WRITERS_RUNNING':'yes'},capture_output=True,text=True)
            self.assertNotEqual(denied.returncode,0);self.assertIn('Stop both API and worker',denied.stderr)
            self.assertFalse((root/'record.json').exists())

if __name__=='__main__':unittest.main()

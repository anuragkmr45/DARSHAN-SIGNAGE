#!/usr/bin/env python3
"""Execute real preflight control flow with explicit Docker/host fixture adapters."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

class MediaPreflightTests(unittest.TestCase):
    def test_image_loading_does_not_require_runtime_identity_but_activation_does(self):
        with tempfile.TemporaryDirectory(prefix='darshan-media-preflight-') as name:
            root=Path(name); (root/'bin').mkdir(); (root/'images').mkdir()
            shutil.copyfile(Path(__file__).with_name('preflight.sh'),root/'preflight.sh')
            (root/'images/fixture.tar').write_bytes(b'fixture')
            (root/'.env.production').write_text('PRIVATE_ROOT='+str(root/'private')+'\nMEDIA_MIN_FREE_DISK_BYTES=1\n')
            def script(path,body):
                path.write_text('#!/bin/sh\n'+body+'\n');path.chmod(0o700)
            script(root/'verify-role.sh','exit 0')
            script(root/'bin/id','echo 0')
            script(root/'bin/docker','echo "'+str(root)+'"')
            script(root/'bin/findmnt','echo tmpfs')
            env={**os.environ,'PATH':str(root/'bin')+':'+os.environ['PATH']}
            def run(*args):return subprocess.run(['bash',str(root/'preflight.sh'),*args],env=env,capture_output=True,text=True)
            load=run('image-load');self.assertEqual(load.returncode,0,load.stderr)
            self.assertFalse((root/'private').exists())
            activation=run();self.assertNotEqual(activation.returncode,0)
            self.assertIn('Media private input must be UID1000',activation.stderr)
            self.assertEqual(run('unexpected').returncode,2)
            (root/'.env.production').write_text('PRIVATE_ROOT='+str(root/'private')+'\nMEDIA_MIN_FREE_DISK_BYTES=999999999999999\n')
            self.assertNotEqual(run('image-load').returncode,0)

if __name__=='__main__':unittest.main()

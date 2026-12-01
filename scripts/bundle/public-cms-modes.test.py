#!/usr/bin/env python3
"""Real container UID read permissions, with TLS modes left untouched."""
from pathlib import Path
import os,subprocess,tempfile,unittest
SCRIPT=Path(__file__).resolve().parent/'set-public-cms-modes.sh'
class PublicCmsModes(unittest.TestCase):
 def test_actual_nginx_uid_can_read_assets_but_modes_outside_www_unchanged(self):
  with tempfile.TemporaryDirectory() as directory:
   root=Path(directory);web=root/'www';(web/'assets').mkdir(parents=True)
   (root/'tls').mkdir();key=root/'tls/server.key';key.write_text('fixture');key.chmod(0o600)
   for f in (web/'index.html',web/'assets/app.js'):f.write_text('public fixture');f.chmod(0o640)
   for d in (web,web/'assets'):d.chmod(0o750)
   cmd=['docker','run','--rm','--user','101:101','--mount',f'type=bind,src={web},dst=/public,readonly','--entrypoint','sh','nginx:1.27-alpine','-ec','cat /public/index.html /public/assets/app.js >/dev/null']
   self.assertNotEqual(subprocess.run(cmd,capture_output=True).returncode,0)
   subprocess.run(['bash',str(SCRIPT),str(web)],check=True)
   subprocess.run(cmd,check=True)
   self.assertEqual(key.stat().st_mode&0o777,0o600)
 def test_linked_tree_is_refused_without_changing_external_file(self):
  with tempfile.TemporaryDirectory() as directory:
   root=Path(directory);web=root/'www';web.mkdir();(web/'index.html').write_text('fixture')
   external=root/'private';external.write_text('fixture');external.chmod(0o600);(web/'linked').symlink_to(external)
   self.assertNotEqual(subprocess.run(['bash',str(SCRIPT),str(web)],capture_output=True).returncode,0)
   self.assertEqual(external.stat().st_mode&0o777,0o600)
if __name__=='__main__':unittest.main()

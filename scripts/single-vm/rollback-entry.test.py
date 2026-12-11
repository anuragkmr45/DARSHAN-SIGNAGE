"""Render retained canonical scripts; config-only Compose, no service changes."""
import importlib.util
import json
from pathlib import Path
import subprocess,tempfile,unittest
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('rollback_render',HERE/'render-rollback-entry.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
OLD=Path('/home/hexmon/.local/share/darshan-production-packaging/single-vm-20261201-d6f3b2e/target/bundles/pxe-drdo-single/2026-12-02-3e8604b-single-vm/production')
class Rollback(unittest.TestCase):
 def test_actual_retained_entry_guards_and_final_override(self):
  for role in ('data','valkey','backend','cms','media','observability'):
   for filename in (('start.sh','live-runtime.sh') if role=='backend' else ('start.sh',)):
    with self.subTest(role=role,filename=filename),tempfile.TemporaryDirectory() as d:
     source=(OLD/role/filename).read_text();before=(OLD/role/filename).read_bytes();override=Path(d)/'restart-no.json'
     cmd=['docker','compose','--env-file',str(OLD/role/'.env.production'),'-f',str(OLD/role/'docker-compose.yml')]
     if filename=='live-runtime.sh':cmd+=['-f',str(OLD/role/'docker-compose.live.yml')]
     def config(args):
      r=subprocess.run(args+['config','--format','json'],capture_output=True,text=True)
      self.assertEqual(r.returncode,0,r.stderr);return json.loads(r.stdout)
     original=config(cmd);override.write_text(json.dumps({'services':{name:{'restart':'no'} for name in original['services']}}))
     after=config(cmd+['-f',str(override)])
     self.assertEqual(set(original['services']),set(after['services']))
     for v in after['services'].values():self.assertEqual(v.pop('restart'),'no')
     for v in original['services'].values():v.pop('restart',None)
     self.assertEqual(original,after)
     rendered=m.render(source,OLD/role,override)
     for guard in ['./verify-role.sh','./preflight.sh','acquire_deployment_lock','require_prepared_host','./compatibility-check.sh','production:preflight:sso','./wait-ready.sh','darshan-media-watchdog@']:
      if guard in source:self.assertIn(guard,rendered)
     for line in rendered.splitlines():
      if 'docker compose' in line:
       self.assertIn(str(override),line)
       self.assertIn(m.PREFIX,line)
     self.assertEqual(subprocess.run(['bash','-n'],input=rendered,text=True,capture_output=True).returncode,0)
     self.assertEqual((OLD/role/filename).read_bytes(),before)
 def test_unknown_compose_form_and_linklike_path_refused(self):
  with self.assertRaisesRegex(ValueError,'UNKNOWN_OLD_COMPOSE_INVOCATION'):
   m.render('#!/usr/bin/env bash\nset -euo pipefail\ndocker compose up -d\n',Path('/fixed/role'),Path('/protected/no.json'))
  with self.assertRaisesRegex(ValueError,'FIXED_ABSOLUTE_ADAPTER_PATHS_REQUIRED'):
   m.render('#!/usr/bin/env bash\nset -euo pipefail\n'+m.PREFIX+' up -d\n',Path('../role'),Path('/protected/no.json'))
if __name__=='__main__':unittest.main()

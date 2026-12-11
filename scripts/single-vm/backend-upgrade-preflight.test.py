"""Generated canonical upgrade admission; explicit command fixtures, no services."""
import os
from pathlib import Path
import subprocess,tempfile,unittest
ROOT=Path(__file__).resolve().parents[2]
SOURCE=(ROOT/'scripts/bundle/assemble-runtime-bundle.sh').read_text()
FUNCTION=SOURCE[SOURCE.index('write_backend_lifecycle_scripts() {'):SOURCE.index('\nwrite_stop_script() {')]
class UpgradeAdmission(unittest.TestCase):
 def test_sidecar_dispatch_and_final_gate_are_before_any_database_mutation(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);(p/'bin').mkdir();trace=p/'trace'
   def exe(name,body):
    f=p/name;f.write_text('#!/usr/bin/env bash\nset -euo pipefail\n'+body);f.chmod(0o700)
   gen=subprocess.run(['bash','-c',FUNCTION+'\nwrite_backend_lifecycle_scripts "$1" .env.production true','generate',str(p)],capture_output=True,text=True,env={**os.environ,'PLATFORM_ROOT':str(ROOT)})
   self.assertEqual(gen.returncode,0,gen.stderr)
   for f in p.glob('*.sh'):f.chmod(0o700)
   self.assertTrue((p/'deployment/recovery/preflight.py').is_file())
   self.assertFalse((p/'deployment/recovery/producer.py').exists())
   (p/'.env.production').write_text('BACKUP_MODE=EXTERNAL_SIDECAR\nSITE_NAME=fixture\nDARSHAN_RELEASE_ID=new\nINITIAL_ADMIN_EMAIL=fixture@example.invalid\nDARSHAN_RECOVERY_PREFLIGHT_REQUEST=/fixture/approved-request.json\nDARSHAN_DEPLOYMENT_ENVIRONMENT=staging\nDARSHAN_SITE_DESCRIPTOR_SHA256='+'d'*64+'\n')
   (p/'deployment-control.sh').write_text('acquire_deployment_lock(){ :; }\nrequire_prepared_host(){ :; }\nmark_active_release(){ :; }\n')
   exe('bin/docker','printf "docker %s\\n" "$*" >> "$TRACE"\n')
   exe('bin/python3','''printf 'python %s\\n' "$*" >> "$TRACE"
if [[ "${REJECT_FINAL:-}" == yes && "$*" == *before-mutation* ]]; then exit 2; fi
printf '{"status":"PASS","phase":"before-interruption","checkpoint":{"schema_version":1,"binding_sha256":"fixture"}}\\n'
''')
   for script in ('verify-role.sh','compatibility-check.sh','load-images.sh','wait-dependencies.sh','wait-ready.sh','health-check.sh'):
    exe(script,':\n')
   exe('deployment-state.sh','printf "state %s\\n" "$*" >> "$TRACE"\nif [[ "$1" == status ]]; then printf \'{"run":{"last_step":"BEGIN"}}\\n\'; fi\n')
   env={**os.environ,'PATH':str(p/'bin')+':'+os.environ['PATH'],'TRACE':str(trace)}
   result=subprocess.run(['bash',str(p/'upgrade.sh')],cwd=p,env=env,capture_output=True,text=True)
   self.assertEqual(result.returncode,0,result.stderr)
   log=trace.read_text();self.assertNotIn('production:verify-restore-evidence',log)
   self.assertIn('--expect-environment staging',log);self.assertIn('--expect-operation update',log)
   self.assertLess(log.index('before-interruption'),log.index(' stop api worker'))
   self.assertLess(log.index('before-mutation'),log.index('production:db:migrate'))
   trace.unlink()
   result=subprocess.run(['bash',str(p/'adopt-existing.sh'),'--ticket','fixture-ticket'],cwd=p,env=env,capture_output=True,text=True)
   self.assertNotEqual(result.returncode,0);self.assertIn('EXTERNAL_SIDECAR adoption is not qualified',result.stderr);self.assertFalse(trace.exists())
   result=subprocess.run(['bash',str(p/'upgrade.sh')],cwd=p,env={**env,'REJECT_FINAL':'yes'},capture_output=True,text=True)
   self.assertNotEqual(result.returncode,0);log=trace.read_text();self.assertIn(' stop api worker',log)
   self.assertNotIn('production:db:migrate',log)
   trace.unlink();(p/'.env.production').write_text('BACKUP_MODE=EXTERNAL_SIDECAR\nSITE_NAME=fixture\nDARSHAN_RELEASE_ID=new\n')
   result=subprocess.run(['bash',str(p/'upgrade-preflight.sh')],cwd=p,env=env,capture_output=True,text=True)
   self.assertNotEqual(result.returncode,0);self.assertNotIn('production:verify-restore-evidence',trace.read_text() if trace.exists() else '')

 def test_admission_is_reusable_and_upgrade_never_skips_it(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);(p/'bin').mkdir();trace=p/'trace'
   def exe(name,body):
    f=p/name;f.write_text('#!/usr/bin/env bash\nset -euo pipefail\n'+body);f.chmod(0o700)
   gen=subprocess.run(['bash','-c',FUNCTION+'\nwrite_backend_lifecycle_scripts "$1" .env.production true','generate',str(p)],capture_output=True,text=True,env={**os.environ,'PLATFORM_ROOT':str(ROOT)})
   self.assertEqual(gen.returncode,0,gen.stderr)
   for f in p.glob('*.sh'):f.chmod(0o700)
   (p/'evidence.json').write_text('{}');(p/'public.pem').write_text('fixture-key')
   (p/'.env.production').write_text('SITE_NAME=fixture\nDARSHAN_RELEASE_ID=new\nDARSHAN_BACKUP_MANIFEST='+str(p/'evidence.json')+'\nDARSHAN_RECOVERY_ATTESTATION_PUBLIC_KEY='+str(p/'public.pem')+'\nBACKUP_OFFHOST_DESTINATION=fixture\nBACKUP_OFFHOST_ENDPOINT=https://fixture.invalid\nBACKUP_INTERVAL_HOURS=24\nBACKUP_RETENTION_DAYS=30\nSIGNHEX_DEPLOYMENT_ID=fixture\n')
   (p/'deployment-control.sh').write_text('''acquire_deployment_lock(){
 if [[ "${FIXTURE_INHERITED_LOCK:-}" == yes ]]; then flock -n 9; else exec 9>"$FIXTURE_LOCK"; flock -n 9; export FIXTURE_INHERITED_LOCK=yes; fi
}
require_prepared_host(){ printf 'prepared\\n' >> "$TRACE"; }
mark_active_release(){ printf 'active\\n' >> "$TRACE"; }
''')
   exe('bin/stat','case "$2" in %u) echo 0;; %a) echo 600;; *) exit 2;; esac\n')
   exe('bin/docker','printf \'docker %s\\n\' "$*" >> "$TRACE"\nif [[ "$*" == *production:verify-restore-evidence* && "${REJECT_EVIDENCE:-}" == yes ]]; then exit 1; fi\n')
   exe('verify-role.sh','printf "verify-role\\n" >> "$TRACE"\n')
   exe('compatibility-check.sh','printf "compatibility\\n" >> "$TRACE"\n')
   exe('load-images.sh','printf "images\\n" >> "$TRACE"\n')
   exe('wait-dependencies.sh','printf "dependencies\\n" >> "$TRACE"\n')
   exe('deployment-state.sh','printf "state %s\\n" "$*" >> "$TRACE"\nif [[ "$1" == status ]]; then printf \'{"run":{"last_step":"BACKEND_READY"}}\\n\'; fi\n')
   env={**os.environ,'PATH':str(p/'bin')+':'+os.environ['PATH'],'TRACE':str(trace),'FIXTURE_LOCK':str(p/'role.lock')}
   for script in ['upgrade-preflight.sh','upgrade.sh']:
    if trace.exists():trace.unlink()
    r=subprocess.run(['bash',str(p/script)],cwd=p,env=env,capture_output=True,text=True)
    self.assertEqual(r.returncode,0,r.stderr)
    log=trace.read_text();self.assertIn('production:verify-restore-evidence',log)
    if script=='upgrade-preflight.sh':self.assertNotIn('state begin',log)
    else:self.assertLess(log.index('production:verify-restore-evidence'),log.index('state begin UPGRADE'))
   trace.unlink()
   r=subprocess.run(['bash',str(p/'upgrade.sh')],cwd=p,env={**env,'REJECT_EVIDENCE':'yes'},capture_output=True,text=True)
   self.assertNotEqual(r.returncode,0);self.assertNotIn('state begin',trace.read_text());self.assertNotIn(' stop ',trace.read_text())
   trace.unlink();(p/'evidence.json').unlink()
   r=subprocess.run(['bash',str(p/'upgrade-preflight.sh')],cwd=p,env=env,capture_output=True,text=True)
   self.assertNotEqual(r.returncode,0);self.assertNotIn('state begin',trace.read_text());self.assertNotIn(' stop ',trace.read_text())
if __name__=='__main__':unittest.main()

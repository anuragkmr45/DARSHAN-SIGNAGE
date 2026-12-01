#!/usr/bin/env python3
import pathlib,subprocess,tempfile,os,unittest
ROOT=pathlib.Path(__file__).resolve().parents[2]
SOURCE=(ROOT/'scripts/single-vm/recover-old-cms.sh').read_text()
FUNCTION=SOURCE.split('validate_recovery_container() {',1)[1].split('\n}\n',1)[0]
class RecoveryOwnership(unittest.TestCase):
 def test_partial_activation_is_allowed_only_for_exact_site_release_and_service(self):
  for case in ('valid','unrelated','stale-release','other-compose','unknown-service','valid-live','wrong-live-service','extra-live-file'):
   with self.subTest(case=case),tempfile.TemporaryDirectory() as d:
    p=pathlib.Path(d);fake=p/'docker';fake.write_text('''#!/usr/bin/env bash
if [[ "$1" == compose ]]; then printf '%s\\n' prometheus grafana api worker; exit; fi
case "$3" in
 *project.working_dir*) if [[ "$CASE" == stale-release ]]; then echo /opt/darshan/old/observability; else echo /opt/darshan/r1/$ROLE; fi ;;
 *project.config_files*) if [[ "$CASE" == other-compose ]]; then echo /tmp/unrelated.yml; elif [[ "$ROLE" == backend ]]; then
 printf '/opt/darshan/r1/backend/docker-compose.yml,/opt/darshan/r1/backend/docker-compose.live.yml'
 [[ "$CASE" != extra-live-file ]] || printf ',/tmp/injected.yml'; printf '\\n'
 else echo /opt/darshan/r1/observability/docker-compose.yml; fi ;;
 *compose.project*) if [[ "$CASE" == unrelated ]]; then echo darshan-other-observability; else echo darshan-fixture-$ROLE; fi ;;
 *compose.service*) if [[ "$CASE" == unknown-service ]]; then echo rogue; elif [[ "$ROLE" == backend && "$CASE" != wrong-live-service ]]; then echo api; else echo prometheus; fi ;;
esac
''');fake.chmod(0o755)
    r=subprocess.run(['bash','-eu','-o','pipefail','-c','site=fixture; release=r1; validate_recovery_container() {'+FUNCTION+'\n}\nvalidate_recovery_container abcdefabcdef "$ROLE"'],env={**os.environ,'PATH':d+':'+os.environ['PATH'],'CASE':case,'ROLE':'backend' if 'live' in case else 'observability'},capture_output=True)
    self.assertEqual(r.returncode==0,case in ('valid','valid-live'),r.stderr)
if __name__=='__main__':unittest.main()

"""Canonical Compose restart fencing without creating any service/container."""
from pathlib import Path
import os,re,subprocess,tempfile,unittest
ROOT=Path(__file__).resolve().parents[2]
class RestartPolicy(unittest.TestCase):
 def test_every_generated_restart_policy_preserves_default_and_can_be_fenced(self):
  source=(ROOT/'scripts/bundle/assemble-runtime-bundle.sh').read_text()
  policies=re.findall(r'^\s+restart: (.+)$',source,re.M)
  self.assertGreater(len(policies),20)
  self.assertTrue(all(p in ('${DARSHAN_UPDATE_RESTART_POLICY:-unless-stopped}','"no"',"'no'",'no') for p in policies),policies)
 def test_native_compose_interpolation_no_does_not_change_default_or_media_policy(self):
  with tempfile.TemporaryDirectory() as tmp:
   path=Path(tmp)/'compose.yml';path.write_text('services:\n  api:\n    image: approved-local-image:only\n    restart: ${DARSHAN_UPDATE_RESTART_POLICY:-unless-stopped}\n  media:\n    image: approved-local-image:only\n    restart: "no"\n')
   import json
   for policy,wanted in ((None,'unless-stopped'),('no','no')):
    env={**os.environ};env.pop('DARSHAN_UPDATE_RESTART_POLICY',None)
    if policy:env['DARSHAN_UPDATE_RESTART_POLICY']=policy
    p=subprocess.run(['docker','compose','-f',str(path),'config','--format','json'],capture_output=True,text=True,env=env,check=True)
    data=json.loads(p.stdout);self.assertEqual(data['services']['api']['restart'],wanted);self.assertEqual(data['services']['media']['restart'],'no')
if __name__=='__main__':unittest.main()

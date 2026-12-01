#!/usr/bin/env python3
"""Execute the assembler's real chmod block, including PDF acceptance helper."""
import os,re,subprocess,tempfile,unittest
from pathlib import Path
SOURCE=(Path(__file__).resolve().parent/'assemble-runtime-bundle.sh').read_text()
BLOCK=SOURCE[SOURCE.index('if profile_enabled qa; then\n  chmod +x'):SOURCE.index('cat > "$BUNDLE_ROOT/CONFIGURATION_MANIFEST.json"')]
class RoleModes(unittest.TestCase):
 def test_generated_helpers_are_executable_for_both_profiles(self):
  with tempfile.TemporaryDirectory() as directory:
   root=Path(directory);env=dict(os.environ,OBSERVABILITY_PRIVATE_HOST='owned')
   refs=re.findall(r'"\$(\w+_DIR)/([^"\n]+)"',BLOCK)
   for variable,name in refs:
    folder=root/variable;folder.mkdir(exist_ok=True);env[variable]=str(folder)
    (folder/name).write_text('#!/bin/sh\nexit 0\n');(folder/name).chmod(0o644)
   # PDF is deliberately prepared independently of the chmod operand list.
   for profile in ('QA','PROD'):
    f=root/(profile+'_BACKEND_DIR')/'pdf-runtime-check.sh';f.write_text('#!/bin/sh\nexit 0\n');f.chmod(0o644)
   subprocess.run(['bash','-eu','-c','profile_enabled(){ return 0; }\n'+BLOCK],env=env,check=True)
   for profile in ('QA','PROD'):
    subprocess.run([str(root/(profile+'_BACKEND_DIR')/'pdf-runtime-check.sh')],check=True)
if __name__=='__main__':unittest.main()

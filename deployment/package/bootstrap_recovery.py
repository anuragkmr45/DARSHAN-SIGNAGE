"""Publish the narrow retained-database rollback adapter, not a new release."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

REPO=Path(__file__).resolve().parents[2]
def digest(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def build(output,key,public):
    out=Path(output).absolute()
    if out.exists() or out.is_symlink():raise ValueError('NEW_OUTPUT_REQUIRED')
    proof=json.loads((REPO/'outputs/bootstrap-recovery-20261212/LOCAL_TESTS.json').read_text())
    if proof['status']!='PASS' or proof['recovery_source_sha256']!=digest(REPO/'deployment/bootstrap_recovery.py'):
        raise ValueError('CURRENT_RECOVERY_TESTS_REQUIRED')
    if digest(REPO/'deployment/checker_correction.py')!='73ad7d626c8ed3b032cc4423e3034b818a670d5f1f2d80d0993a9d4d6a57b029':
        raise ValueError('ORIGINAL_LOADER_CHANGED')
    with tempfile.TemporaryDirectory(prefix='.recovery-',dir=out.parent) as tmp:
        root=Path(tmp)
        for name in ('bootstrap_recovery.py','checker_correction.py'):
            shutil.copyfile(REPO/'deployment'/name,root/name)
        runner=digest(root/'bootstrap_recovery.py')
        shell='''#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset PYTHONPATH PYTHONHOME BASH_ENV ENV
HERE="$(cd -- "$(dirname -- "$0")" && pwd -P)"
exec /usr/bin/python3 -I -B -c "$(cat <<'BOOTSTRAP'
import hashlib,os,stat,sys
from pathlib import Path
p=Path(sys.argv[1])/'bootstrap_recovery.py'
assert all(not x.is_symlink() for x in (p,*p.parents)), 'LINKED_RECOVERY_BOOTSTRAP'
fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
with os.fdopen(fd,'rb') as f:
 s=os.fstat(f.fileno());assert stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_size<1000000 and not s.st_mode&0o022,'UNSAFE_RECOVERY_BOOTSTRAP'
 data=f.read()
assert hashlib.sha256(data).hexdigest()=='@RUNNER@','RECOVERY_BOOTSTRAP_MISMATCH'
sys.argv=[str(p),*sys.argv[2:]]
exec(compile(data,str(p),'exec'),{'__name__':'__main__','__file__':str(p)})
BOOTSTRAP
)" "$HERE" "$@"
'''
        (root/'Recover-Staging.sh').write_text(shell.replace('@RUNNER@',runner))
        policy={'kind':'darshan.retained-database-recovery.20261212.v1','site':'pxe-drdo-single','environment':'staging',
            'address':'192.168.128.74','transaction_id':'replacement-20261212-580acf7-r2-successor',
            'original_manifest_sha256':'b99f0e1d6d79d97e06dfa58660d0882bd55234c664a111f501ca546fb696cc95',
            'nested_manifest_sha256':'2738ef6e9b38f738a8cdf61102209217f7ed38abfc9a88080b9b0f8f7c1fea1b',
            'allowed_phase':'RECOVERY_REQUIRED','last_effect':'BOOTSTRAP_FRESH_ROLES','old_oid':16384,'new_oid':74890,
            'operation':'restore-original-only','container_discovery':'full-id-listing-only-v1',
            'authorization_ref':'operator-chat:20261212-signed-recovery',
            'valid_until':'2026-12-18T23:59:59+05:30'}
        (root/'POLICY.json').write_text(json.dumps(policy,indent=2)+'\n')
        (root/'README.md').write_text('''# Exact-state staging recovery v2 — restores the PREVIOUS release

V2 corrects a reproduced discovery defect: docker ps -aq returns shortened IDs,
but the original actuator requires64hex. Only the six exact fixed-site role
listing commands gain --no-trunc. The original _inspect64hex check, exact
readback Id/name/image/mount/project checks and all other commands stay intact.
Original signed packages and V1 remain unchanged. No prefix expansion is used.

This is NOT a forward retry or a fix of the new release bootstrap. It admits
only replacement-20261212-580acf7-r2-successor / RECOVERY_REQUIRED /
BOOTSTRAP_FRESH_ROLES with original OID16384 retained and empty new OID74890,
the exact captured exit2/85-byte HostRefused stdout, original active supersession
authority, signed contracts, preserved security export, no app runtime started,
and the exact maintenance/restart fences. Actual state, not chat booleans, is read.

verify is read-only, including no command-log appends. It does NOT grant effects.
restore-original repeats admission under the ORIGINAL engine transaction/global
locks and saves the failed journal bytes as a new immutable evidence record.
It invokes the unchanged signed controller rollback: exact fencing, typed inverse
SQL/OID readback, both databases retained, original signed roles, fresh managed
Media (never restart the ended process), health and preservation, then metadata
and fence publication. No SQL/cache reset is replayed. It does NOT migrate down.
All existing ownership, TLS, authority, signature and recovery guards remain.
No original parent, archive, import extension or policy is replaced. The active
successor journal progresses normally; its original failed bytes remain saved.

The public key must already be independently installed at
/etc/darshan/trust/release-signing.pem, DER SHA256
7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c.
Compare the wrapper/manifest hashes to the separate operator-chat receipt before
executing anything. Transfer ALL seven files to a NEW root-owned 0700 directory,
files0600. Preserve the old image-checker corrections and complete FDE folder.

After verifying Recover-Staging.sh SHA256 independently:
sudo bash ./Recover-Staging.sh --package /var/lib/darshan/archive-first-deliveries/DARSHAN-pxe-drdo-SINGLE-VM-2026-12-12-580acf7-STAGING-PATCH --expected-manifest-sha256 <independent-receipt> --operation verify

ONLY after PASS and when restoring the previous release is intended, repeat with
--operation restore-original. Do not call the old apply path afterwards. On ANY
BLOCKED/failure/interruption, preserve outputs and STOP. This exact admission
adapter will refuse changed/mid-recovery phases; use recorded protected
phase-specific recovery review, never clear markers or replay SQL/NSIS/Compose.
Return the complete non-secret JSON output, not security packets/passwords.

Scope: staging only, operator approval through18December2026. No production GO.
PASS: local exact failure predicates/negative tests and signed bootstrap/closure.
SIMULATED: real owned journals/locks/metadata with injected host/database effects.
Existing native inverse-SQL and security-transfer evidence retains its original
scope. Actual staging recovery and visible playback: NOT RUN.
New-release bootstrap root cause/forward correction: unresolved. A successful
old-release recovery must NOT be reported as latest-patch acceptance.
''')
        for p in root.iterdir():p.chmod(0o500 if p.suffix=='.sh' else 0o400)
        manifest=root/'RECOVERY_SHA256SUMS.txt'
        manifest.write_text(''.join(digest(p)+'  '+p.name+'\n' for p in sorted(root.iterdir())))
        subprocess.run(['openssl','dgst','-sha256','-sign',str(key),'-out',str(root/'RECOVERY_SHA256SUMS.sig'),str(manifest)],check=True)
        subprocess.run(['openssl','dgst','-sha256','-verify',str(public),'-signature',str(root/'RECOVERY_SHA256SUMS.sig'),str(manifest)],capture_output=True,check=True)
        for p in root.iterdir():p.chmod(0o500 if p.suffix=='.sh' else 0o400)
        subprocess.run(['bash','-n',str(root/'Recover-Staging.sh')],check=True)
        os.rename(root,out)
    return {'status':'PASS','folder':str(out),'manifest_sha256':digest(out/'RECOVERY_SHA256SUMS.txt'),
        'bootstrap_sha256':digest(out/'Recover-Staging.sh'),'runner_sha256':runner,
        'source_commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=REPO,text=True).strip(),
        'source_dirty_at_build':bool(subprocess.check_output(['git','status','--porcelain','--',
            'deployment/bootstrap_recovery.py','deployment/checker_correction.py',
            'deployment/package/bootstrap_recovery.py'],cwd=REPO,text=True).strip()),
        'operation':'RESTORE_PREVIOUS_RELEASE_ONLY',
        'staging_recovery':'NOT RUN','new_patch_forward_recovery':'BLOCKED'}

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--output',required=True);p.add_argument('--signing-key',required=True);p.add_argument('--public-key',required=True)
    a=p.parse_args();print(json.dumps(build(a.output,a.signing_key,a.public_key),indent=2))

"""Build the narrow signed inspector correction, not another application release."""
import argparse,hashlib,importlib.util,json,os,shutil,subprocess,tempfile
from pathlib import Path
REPO=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('correction_protocol',REPO/'deployment/checker_correction.py')
c=importlib.util.module_from_spec(spec);spec.loader.exec_module(c)

def digest(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def build(original,output,key,public):
    original=Path(original).absolute();output=Path(output).absolute()
    if output.exists() or output.is_symlink():raise ValueError('NEW_IMMUTABLE_OUTPUT_REQUIRED')
    sums=original/'checksums/PACKAGE_SHA256SUMS.txt'
    c.require(digest(sums)==c.OUTER,'ORIGINAL_HANDOFF_MANIFEST_REQUIRED')
    c.crypto(['openssl','dgst','-sha256','-verify',str(public),'-signature',str(original/'checksums/PACKAGE_SHA256SUMS.sig'),str(sums)])
    entries={n:h for h,n in (line.split('  ',1) for line in sums.read_text().splitlines())}
    config=json.loads((original/'site/r2-supersession.json').read_text())
    c.require(digest(original/'site/r2-supersession.json')==entries['site/r2-supersession.json'],'ORIGINAL_SIGNED_SCOPE_REQUIRED')
    nested=original/config['new_package_path'];old=nested/'deployment/image_archive.py'
    c.require(digest(old)==entries[old.relative_to(original).as_posix()],'ORIGINAL_CHECKER_PIN_REQUIRED')
    c.require(digest(nested/'checksums/PACKAGE_SHA256SUMS.txt')==config['new_manifest_sha256'],'ORIGINAL_NESTED_PIN_REQUIRED')
    proof=json.loads((REPO/'outputs/image-checker-20261212/ALL_ARCHIVES.json').read_text())
    c.require(proof['status']=='PASS' and proof['uniqueImages']==13 and proof['roleArchiveOccurrences']==25 and proof['checkerSHA256']==digest(REPO/'deployment/image_archive.py'),'ACTUAL_SUPPLIED_ARCHIVE_TESTS_REQUIRED')
    c.require('Ran 24 tests' in (REPO/'outputs/image-checker-20261212/FINAL_FOCUSED.txt').read_text(),'FOCUSED_TESTS_REQUIRED')
    c.require((REPO/'outputs/image-checker-20261212/FINAL_FOCUSED.txt').read_text().rstrip().endswith('OK'),'FOCUSED_TESTS_FAILED')
    c.require(json.loads((REPO/'outputs/image-checker-20261212/NATIVE_DEPENDENCY.json').read_text())['status']=='PASS','NATIVE_DEPENDENCY_TEST_REQUIRED')
    c.require(json.loads((REPO/'outputs/image-checker-20261212/ORIGINAL_CONTROLLER_AUTH.json').read_text())['status']=='PASS','ACTUAL_ORIGINAL_CONTROLLER_AUTH_REQUIRED')
    for name in ('SUPPLIED_FILE_SIGNATURES.json','REUSED_WINDOWS.json'):
        c.require(json.loads((REPO/'outputs/image-checker-20261212'/name).read_text())['status']=='PASS','SIGNED_PAYLOAD_REUSE_CHECK_REQUIRED')
    with tempfile.TemporaryDirectory(prefix='.checker-correction-',dir=output.parent) as tmp:
        root=Path(tmp)
        shutil.copyfile(REPO/'deployment/checker_correction.py',root/'checker_correction.py')
        shutil.copyfile(REPO/'deployment/image_archive.py',root/'image_archive.py')
        runner=digest(root/'checker_correction.py')
        shell='''#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset PYTHONPATH PYTHONHOME BASH_ENV ENV
HERE="$(cd -- "$(dirname -- "$0")" && pwd -P)"
exec /usr/bin/python3 -I -B -c "$(cat <<'BOOTSTRAP'
import hashlib,os,stat,sys
from pathlib import Path
p=Path(sys.argv[1])/'checker_correction.py'
assert all(not x.is_symlink() for x in (p,*p.parents)), 'LINKED_CORRECTION_BOOTSTRAP'
fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
with os.fdopen(fd,'rb') as f:
 s=os.fstat(f.fileno());assert stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_size<1000000 and not s.st_mode&0o022,'UNSAFE_CORRECTION_BOOTSTRAP'
 data=f.read()
assert hashlib.sha256(data).hexdigest()=='@RUNNER_SHA256@','CORRECTION_BOOTSTRAP_MISMATCH'
sys.argv=[str(p),*sys.argv[2:]]
exec(compile(data,str(p),'exec'),{'__name__':'__main__','__file__':str(p)})
BOOTSTRAP
)" "$HERE" "$@"
'''
        (root/'Apply-Image-Checker.sh').write_text(shell.replace('@RUNNER_SHA256@',runner))
        policy={'kind':c.KIND,'original_outer_manifest_sha256':c.OUTER,'transaction_id':c.TX,
            'site':'pxe-drdo-single','environment':'staging','address':'192.168.128.74',
            'allowed_phase':'SUPERSESSION_PREPARING','corrected_checker_sha256':digest(root/'image_archive.py'),
            'original_checker_sha256':digest(old),'original_nested_manifest_sha256':config['new_manifest_sha256'],
            'original_records_modified':False,'changed_dependency':'deployment/image_archive.py',
            'allowed_operation':'resume-existing-r2-only','database_mutation_started':False,'metadata_committed':False,
            'last_effect':None,'authorization_ref':'operator-chat:staging-image-checker-20261212',
            'valid_until':'2026-12-18T23:59:59+05:30'}
        (root/'POLICY.json').write_text(json.dumps(policy,indent=2)+'\n')
        readme='''# Signed staging image-checker correction v2

Bootstrap v2 preserves terminal stdin for the original hidden local credential
prompt. Inspector, policy and lifecycle code are unchanged from v1.

Use alongside the existing complete FDE-v1 handoff. No EXE or image archive is
replaced/rebuilt. No blob format, target download or retransfer of images.

The original command does NOT support arbitrary checker-file replacement: its
sealed package, parent policy, immutable import extension and child identity
remain pinned. This separately signed v1 entry explicitly supplies only the
read-only inspector dependency to the unchanged authenticated Linux host class.
The inherited signed-membership/read checks, native/config IDs, every layer/blob
digest/size/diff-ID, exact closure, Docker reference-collision, host, migration,
recovery, permission, authority, watchdog and teardown guards stay active.
No class/function is patched globally. No signed artifact or implementation map
is rewritten. A separate immutable root-owned audit receipt saves the exact
preparing journal bytes and original/executed checker hashes before continuation.

Supported start ONLY:
- site pxe-drdo-single, VM192.168.128.74; exact successor transaction
  replacement-20261212-580acf7-r2-successor at SUPERSESSION_PREPARING;
- database_mutation_started=false, metadata_committed=false, last_effect=null,
  no effects receipts, no database split/effect sidecars, maintenance fence absent;
- original parent, snapshot, import extension, signed controller/policy and
  current complete preservation must revalidate under the original locks.
Target booleans from chat are not accepted as proof. No force/fresh/reset fallback.
The original pairing/security-retaining business reset authorization is unchanged.

## Commands in the VM (passwords in local sudo prompts only)

First independently compare Apply-Image-Checker.sh SHA256 and the correction
manifest SHA256 to the separate receipt. Then, from this correction directory:

```bash
PACKAGE='/var/lib/darshan/archive-first-deliveries/DARSHAN-pxe-drdo-SINGLE-VM-2026-12-12-580acf7-STAGING-PATCH'
CORRECTION_SHA256='<from-independent-receipt>'
sudo bash ./Apply-Image-Checker.sh --package "$PACKAGE" --expected-manifest-sha256 "$CORRECTION_SHA256" --operation verify
```

Verify authenticates the original kit, checks the actual archive metadata and
reads/revalidates the exact protected pre-effect state. No application effects.
Only after PASS, continue through the original engine with:

```bash
sudo bash ./Apply-Image-Checker.sh --package "$PACKAGE" --expected-manifest-sha256 "$CORRECTION_SHA256" --operation apply
```

The documented default package path is created by the existing FDE wrapper. If
it is absent, STOP and locate the already verified original working folder;
do not create a substitute or edit any manifest/record. If a non-default working
parent was originally used, supply that existing full signed folder instead.

Save command output, exit code and the emitted original/correction receipts.
After any interruption or unexpected phase, STOP. Do not blindly rerun apply,
restart ended Media, alter markers or recreate a journal. Use original signed
status/recovery procedures with protected phase-specific review. This entry is
not a generic post-effect recovery dispatcher. After server health succeeds,
use the unchanged original Windows update command/EXE from FDE-v1.

## Evidence and limits

PASS: all13 unique actual images; all25 physical image copies and seven supplied
role archives verified against signed manifests; unchanged full Windows EXE.
PASS: actual frozen host signed-module/owner guards plus real NGINX bytes in a
bounded, network-disabled disposable root container. PASS: exact old controller
loading and signed original payload/R2 bindings on Ubuntu, without target effects.
SIMULATED: original lifecycle continuation from exact preparing phase/transaction
through PREPARED and COMMITTED with injected host/DB effects, real private
journals/locks/metadata. Negative phase/effect/binding and archive guards tested.
Actual staging continuation/activation and desktop acceptance: NOT RUN.
Staging test correction only, valid through18December2026; no production GO.
Original image failures and harness failures are retained in repository evidence.

BuildKit legacy attestations are metadata, not runnable layers; omitted unknown
attestations are accepted only when explicitly bound to omitted non-native sibling
manifests. Native/unknown runnable omissions, wrong subjects, foreign layers,
extra tags/blobs and identity/digest/closure mismatches still refuse. Containerd
source repository labels are validated provenance, never imported deployment tags.
Reference: https://github.com/moby/buildkit/blob/master/docs/attestations/attestation-storage.md
'''
        (root/'README.md').write_text(readme)
        for p in root.iterdir():p.chmod(0o500 if p.suffix=='.sh' else 0o400)
        (root/'CORRECTION_SHA256SUMS.txt').write_text(''.join(digest(p)+'  '+p.name+'\n' for p in sorted(root.iterdir())))
        subprocess.run(['openssl','dgst','-sha256','-sign',str(key),'-out',str(root/'CORRECTION_SHA256SUMS.sig'),str(root/'CORRECTION_SHA256SUMS.txt')],check=True)
        (root/'CORRECTION_SHA256SUMS.txt').chmod(0o400);(root/'CORRECTION_SHA256SUMS.sig').chmod(0o400)
        manifest=digest(root/'CORRECTION_SHA256SUMS.txt');c.verify_correction(root,manifest,public)
        os.rename(root,output)
    return {'status':'PASS','folder':str(output),'bytes':sum(p.stat().st_size for p in output.iterdir()),
        'manifestSHA256':manifest,'bootstrapSHA256':digest(output/'Apply-Image-Checker.sh'),
        'checkerSHA256':digest(output/'image_archive.py'),'runnerSHA256':runner,
        'sourceCommit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=REPO,text=True).strip(),
        'originalHandoffPreserved':True,'originalRecordsModified':False,'applicationImagesRebuilt':False,
        'windowsRebuilt':False,'targetAcceptance':'NOT RUN','productionActivation':False}

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--original',required=True);p.add_argument('--output',required=True);p.add_argument('--signing-key',required=True);p.add_argument('--public-key',required=True);a=p.parse_args()
    print(json.dumps(build(a.original,a.output,a.signing_key,a.public_key),indent=2))

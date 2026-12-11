"""Prepare unsigned sidecar evidence; an independent authority signs separately."""
import argparse
import json
import os
from pathlib import Path
import sys

sys.dont_write_bytecode = True
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from deployment.recovery.crypto import EvidenceRefused, parse, read, signing_bytes
from deployment.recovery.evidence import prepare_unsigned_evidence


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('policy','context','artifact-root','backup-root','release-key','release-pin','policy-sha256','recovery-key','output'):
        parser.add_argument('--'+name,required=True)
    parser.add_argument('--observer-key',help='Only needed when signed policy requires a distinct observer; defaults to recovery key')
    args=parser.parse_args()
    try:
        policy=parse(read(args.policy));context=parse(read(args.context))
    except (EvidenceRefused,OSError,ValueError,TypeError):
        print(json.dumps({'status':'BLOCKED','reason':'SIGNED_POLICY_OR_SITE_CONTEXT_UNAVAILABLE','runtime_actions_enabled':False}));return 2
    result=prepare_unsigned_evidence(policy,args.artifact_root,args.backup_root,args.release_key,
        args.release_pin,args.policy_sha256,args.observer_key,args.recovery_key,expected_context=context)
    if result['status']!='READY_FOR_INDEPENDENT_SIGNATURE':
        print(json.dumps(result));return 2
    path=Path(args.output).absolute()
    if any(p.is_symlink() for p in (path,*path.parents)):
        print(json.dumps({'status':'BLOCKED','reason':'LINKED_PRODUCER_OUTPUT'}));return 2
    raw=signing_bytes(result['unsigned_evidence'])
    try:
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    except OSError:
        print(json.dumps({'status':'BLOCKED','reason':'PRODUCER_OUTPUT_MUST_BE_NEW_WRITABLE_REGULAR_PATH','runtime_actions_enabled':False}));return 2
    try:
        view=memoryview(raw)
        while view:
            count=os.write(fd,view)
            if count<=0:raise OSError('short evidence write')
            view=view[count:]
        os.fsync(fd)
    finally:os.close(fd)
    directory=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(directory)
    finally:os.close(directory)
    print(json.dumps({'status':'READY_FOR_INDEPENDENT_SIGNATURE','output':str(path),'runtime_actions_enabled':False}));return 0


if __name__=='__main__':raise SystemExit(main())

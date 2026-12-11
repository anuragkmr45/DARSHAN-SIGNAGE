#!/usr/bin/env bash
set -euo pipefail
[[ "$(id -u)" == 0 ]] || { echo 'Run with sudo after verifying this launcher hash.' >&2; exit 2; }
[[ $# -ge 2 ]] || { echo 'Usage: sudo bash start-replacement.sh <operation> <published-outer-manifest-sha256> [explicit original/import bindings]' >&2; exit 2; }
operation=$1; manifest=$2; shift 2
case "$operation" in prepare|apply|status|rollback|resume-publication|reconcile|import-legacy) ;; *) exit 2;; esac
[[ "$manifest" =~ ^[a-f0-9]{64}$ ]] || exit 2
declare -a bindings=()
declare -A seen=()
while [[ $# -gt 0 ]]; do
  [[ $# -ge 2 ]] || exit 2
  case "$1" in
    --original-manifest-sha256) [[ "$2" =~ ^[a-f0-9]{64}$ ]] || exit 2;;
    --import-policy-sha256|--import-authority-sha256|--original-package-authority-sha256)
      [[ "$operation" == import-legacy && "$2" =~ ^[a-f0-9]{64}$ ]] || exit 2;;
    --import-policy|--import-signature|--import-public-key)
      [[ "$operation" == import-legacy && "$2" == /* ]] || exit 2;;
    *) exit 2;;
  esac
  [[ -z "${seen[$1]+present}" ]] || exit 2
  seen[$1]=1; bindings+=("$1" "$2"); shift 2
done
source_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
# Isolated Python imports only the system standard library here. No delivered
# Python module is imported until every signed byte is in protected storage.
delivery="$(python3 -I - "$source_dir" "$manifest" <<'PY'
import hashlib,json,os
from pathlib import Path
import re,shutil,stat,subprocess,sys,uuid
PIN='7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c'

def require(value,reason):
    if not value:raise RuntimeError(reason)
def read(path,limit=4194304):
    path=Path(path)
    for parent in (path,*path.parents):require(not parent.is_symlink(),'LINKED_INPUT')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        info=os.fstat(fd);require(stat.S_ISREG(info.st_mode) and info.st_size<=limit,'REGULAR_BOUNDED_INPUT_REQUIRED')
        with os.fdopen(os.dup(fd),'rb') as f:data=f.read(limit+1)
        require(len(data)<=limit,'INPUT_TOO_LARGE');return data
    finally:os.close(fd)
def sync(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def safe_directory(path):
    path=Path(path)
    if not path.exists():safe_directory(path.parent);path.mkdir(mode=0o700);sync(path.parent)
    info=path.stat(follow_symlinks=False)
    require(stat.S_ISDIR(info.st_mode) and info.st_uid==os.geteuid() and not info.st_mode&0o022 and not path.is_symlink(),'UNSAFE_DELIVERY_DIRECTORY')
def seal(source,expected,anchor):
    source,anchor=Path(source),Path(anchor)
    manifest=read(source/'checksums/PACKAGE_SHA256SUMS.txt')
    require(hashlib.sha256(manifest).hexdigest()==expected,'MANIFEST_HASH_MISMATCH')
    public=read(source/'trust/release-signing.pem',65536)
    der=subprocess.run(['openssl','pkey','-pubin','-outform','DER'],input=public,capture_output=True,check=True).stdout
    require(hashlib.sha256(der).hexdigest()==PIN,'SIGNING_KEY_MISMATCH')
    signature=read(source/'checksums/PACKAGE_SHA256SUMS.sig',65536)
    # Verify exact already-read public bytes in an owned private temporary
    # directory; source path replacement cannot substitute manifest/key bytes.
    import tempfile
    with tempfile.TemporaryDirectory(prefix='darshan-verify-') as temp:
        temp=Path(temp);(temp/'key').write_bytes(public);(temp/'signature').write_bytes(signature);(temp/'manifest').write_bytes(manifest)
        verified=subprocess.run(['openssl','dgst','-sha256','-verify',str(temp/'key'),'-signature',str(temp/'signature'),str(temp/'manifest')],capture_output=True)
        require(verified.returncode==0,'SIGNATURE_INVALID')
    entries={}
    for line in manifest.decode().splitlines():
        match=re.fullmatch(r'([a-f0-9]{64})  (.+)',line);require(match is not None,'MALFORMED_MANIFEST')
        digest,name=match.groups();relative=Path(name)
        require(not relative.is_absolute() and '..' not in relative.parts and name not in entries and '\\' not in name,'UNSAFE_MANIFEST_PATH')
        entries[name]=digest
    require({'replacement_control.py','replacement_host.py','replacement_actuation.py','replacement_transaction.py','legacy_import.py','preservation.py','database_fingerprint.py','update_metadata.py','single_vm_update.py','SINGLE_VM.json','REPLACEMENT.json'}.issubset(entries),'REPLACEMENT_COMPONENTS_UNSIGNED')
    safe_directory(anchor)
    target=anchor/expected
    existing=target.exists();partial=target if existing else anchor/('.partial-'+uuid.uuid4().hex)
    if not existing:partial.mkdir(mode=0o700)
    require(not partial.is_symlink() and partial.stat().st_uid==os.geteuid() and not partial.stat().st_mode&0o077,'UNSAFE_SEALED_DELIVERY')
    for name,digest in entries.items():
        dest=partial/name
        if existing:
            raw_path=dest
            for parent in (dest,*dest.parents):
                if parent==anchor.parent:break
                info=parent.stat(follow_symlinks=False)
                require(not parent.is_symlink() and info.st_uid==os.geteuid() and not info.st_mode&0o022,'UNSAFE_EXISTING_DELIVERY')
        else:
            safe_directory(dest.parent);raw_path=source/name
        for parent in (raw_path,*raw_path.parents):require(not parent.is_symlink(),'LINKED_PAYLOAD')
        fd=os.open(raw_path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        out=None
        try:
            info=os.fstat(fd);require(stat.S_ISREG(info.st_mode) and info.st_nlink==1,'REGULAR_PAYLOAD_REQUIRED')
            if not existing:out=os.open(dest,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o750 if name.endswith('.sh') else 0o600)
            h=hashlib.sha256()
            while True:
                block=os.read(fd,1048576)
                if not block:break
                h.update(block)
                if out is not None:
                    view=memoryview(block)
                    while view:
                        count=os.write(out,view);require(count>0,'COPY_SHORT_WRITE');view=view[count:]
            require(h.hexdigest()==digest,'PAYLOAD_HASH_MISMATCH')
            if out is not None:os.fsync(out)
        finally:
            os.close(fd)
            if out is not None:os.close(out)
    for name,data in [('checksums/PACKAGE_SHA256SUMS.txt',manifest),('checksums/PACKAGE_SHA256SUMS.sig',signature)]:
        path=partial/name
        if existing:require(read(path)==data,'EXISTING_SIGNATURE_BINDING_CHANGED')
        else:
            safe_directory(path.parent)
            fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
            try:
                require(os.write(fd,data)==len(data),'SIGNATURE_SHORT_WRITE');os.fsync(fd)
            finally:os.close(fd)
    if not existing:
        for directory,_,_ in os.walk(partial,topdown=False):sync(directory)
        os.rename(partial,target);sync(anchor)
    return target
if __name__=='__main__':
    try:
        require(os.geteuid()==0,'ROOT_REQUIRED')
        anchor=Path('/var/lib/darshan/single-vm/pxe-drdo-single/deliveries')
        for parent in reversed(anchor.parents):safe_directory(parent)
        print(seal(sys.argv[1],sys.argv[2],anchor))
    except Exception as error:
        print('BLOCKED: '+(str(error) if isinstance(error,RuntimeError) else type(error).__name__),file=sys.stderr);raise SystemExit(2)
PY
)"
exec python3 -I "$delivery/replacement_control.py" "$operation" --package "$delivery" --manifest-sha256 "$manifest" "${bindings[@]}"

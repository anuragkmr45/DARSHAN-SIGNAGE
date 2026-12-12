#!/usr/bin/env bash
# Public Ubuntu entry point. Independently approve this bootstrap's hash BEFORE
# execution. Supplied package keys never establish first-use trust.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PYTHONDONTWRITEBYTECODE=1
unset PYTHONPATH PYTHONHOME BASH_ENV ENV
for tool in python3 openssl; do
  command -v "$tool" >/dev/null || { printf '{"status":"BLOCKED","reason":"BOOTSTRAP_PREREQUISITE_MISSING:%s","runtime_actions_enabled":false}\n' "$tool"; exit 2; }
done
exec python3 -I -B - "$@" <<'PY'
import argparse,hashlib,json,os,re,stat,subprocess,sys,tempfile,uuid
from pathlib import Path,PurePosixPath
class Parser(argparse.ArgumentParser):
 def error(self,message):
  print(json.dumps({'status':'BLOCKED','reason':'EXPLICIT_OPERATION_AND_TRUST_ARGUMENTS_REQUIRED','runtime_actions_enabled':False}));raise SystemExit(2)
p=Parser(description='Unified DARSHAN deployment bootstrap v1')
p.add_argument('--package',default=str(Path.cwd()))
p.add_argument('--expected-manifest-sha256',required=True)
p.add_argument('--trust-anchor',required=True)
p.add_argument('--trust-anchor-sha256',required=True)
p.add_argument('--operation',required=True,choices=('fresh','update','reset','legacy-cms','resume','recover','verify','status'))
a,rest=p.parse_known_args()
def require(ok,reason):
 if not ok:raise RuntimeError(reason)
def read(path,limit=8*1024*1024,protected=False):
 path=Path(path).absolute()
 require(all(not x.is_symlink() for x in (path,*path.parents)),'LINKED_BOOTSTRAP_INPUT')
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
 try:
  s=os.fstat(fd);require(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_size<=limit,'REGULAR_BOUNDED_BOOTSTRAP_INPUT_REQUIRED')
  if protected:require(s.st_uid in (0,os.geteuid()) and not s.st_mode&0o022,'PROTECTED_EXTERNAL_TRUST_REQUIRED')
  with os.fdopen(os.dup(fd),'rb') as f:data=f.read(limit+1)
  require(len(data)<=limit,'BOOTSTRAP_INPUT_TOO_LARGE');return data
 finally:os.close(fd)
def directory(path):
 path=Path(path)
 if not path.exists():directory(path.parent);path.mkdir(mode=0o700)
 for item in (path,*path.parents):
  s=item.stat(follow_symlinks=False)
  require(stat.S_ISDIR(s.st_mode) and not item.is_symlink() and s.st_uid in (0,os.geteuid()) and not s.st_mode&0o022,'UNSAFE_DELIVERY_DIRECTORY')
def sync(path):
 fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:os.fsync(fd)
 finally:os.close(fd)
def run(args,**kw):return subprocess.run(args,capture_output=True,check=True,timeout=30,**kw).stdout
try:
 require(re.fullmatch('[a-f0-9]{64}',a.expected_manifest_sha256) is not None and re.fullmatch('[a-f0-9]{64}',a.trust_anchor_sha256) is not None,'INDEPENDENT_PINS_REQUIRED')
 root=Path(a.package).absolute();key=Path(a.trust_anchor).absolute()
 require(not key.is_relative_to(root),'EXTERNAL_TRUST_ANCHOR_REQUIRED')
 public=read(key,65536,True)
 der=run(['openssl','pkey','-pubin','-outform','DER'],input=public)
 require(hashlib.sha256(der).hexdigest()==a.trust_anchor_sha256,'INDEPENDENT_KEY_PIN_MISMATCH')
 raw=read(root/'checksums/PACKAGE_SHA256SUMS.txt');sig=read(root/'checksums/PACKAGE_SHA256SUMS.sig',65536)
 require(hashlib.sha256(raw).hexdigest()==a.expected_manifest_sha256,'INDEPENDENT_MANIFEST_PIN_MISMATCH')
 with tempfile.TemporaryDirectory(prefix='darshan-bootstrap-verify-') as tmp:
  t=Path(tmp);(t/'key').write_bytes(public);(t/'manifest').write_bytes(raw);(t/'signature').write_bytes(sig)
  run(['openssl','dgst','-sha256','-verify',str(t/'key'),'-signature',str(t/'signature'),str(t/'manifest')])
 entries={}
 for line in raw.decode().splitlines():
  m=re.fullmatch(r'([a-f0-9]{64})  (.+)',line);require(m is not None,'INVALID_MANIFEST')
  h,name=m.groups();relative=PurePosixPath(name)
  require(not relative.is_absolute() and '..' not in relative.parts and str(relative)==name and '\\' not in name and name not in entries,'UNSAFE_MANIFEST_PATH')
  entries[name]=h
 require('runtime/deployment/main.py' in entries and 'site/descriptor.json' in entries,'UNIFIED_CONTROLLER_AND_DESCRIPTOR_REQUIRED')
 excluded={'checksums/PACKAGE_SHA256SUMS.txt','checksums/PACKAGE_SHA256SUMS.sig'}
 actual=set()
 for file in root.rglob('*'):
  require(not file.is_symlink(),'LINKED_PACKAGE_PAYLOAD')
  require(file.is_dir() or file.is_file(),'SPECIAL_PACKAGE_PAYLOAD')
  if file.is_file():actual.add(file.relative_to(root).as_posix())
 require(actual-excluded==set(entries),'PACKAGE_CLOSURE_MISMATCH')
 anchor=Path('/var/lib/darshan/deployment-deliveries') if os.geteuid()==0 else Path.home()/'.cache/darshan/verified-deliveries'
 directory(anchor);target=anchor/a.expected_manifest_sha256
 exists=target.exists();partial=target if exists else anchor/('.partial-'+uuid.uuid4().hex)
 if not exists:partial.mkdir(mode=0o700)
 directory(partial);require(partial.stat().st_uid==os.geteuid() and not partial.stat().st_mode&0o077,'PRIVATE_DELIVERY_REQUIRED')
 for name,expected in entries.items():
  source=root/name;dest=partial/name;h=hashlib.sha256()
  require(all(not x.is_symlink() for x in (source,*source.parents)),'LINKED_PACKAGE_PAYLOAD')
  if exists:source=dest
  directory(dest.parent)
  fd=os.open(source,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
  out=None
  try:
   s=os.fstat(fd);require(stat.S_ISREG(s.st_mode) and s.st_nlink==1,'REGULAR_PAYLOAD_REQUIRED')
   if exists:require(s.st_uid==os.geteuid() and not s.st_mode&0o022,'UNSAFE_SEALED_PAYLOAD')
   else:out=os.open(dest,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
   with os.fdopen(os.dup(fd),'rb') as f:
    for chunk in iter(lambda:f.read(1024*1024),b''):
     h.update(chunk)
     if out is not None:
      view=memoryview(chunk)
      while view:
       n=os.write(out,view);require(n>0,'SHORT_PAYLOAD_WRITE');view=view[n:]
   require(h.hexdigest()==expected,'PAYLOAD_HASH_MISMATCH:'+name)
   if out is not None:
    os.fchmod(out,0o750 if dest.suffix=='.sh' else 0o600);os.fsync(out)
  finally:
   os.close(fd)
   if out is not None:os.close(out)
 for name,data in [('checksums/PACKAGE_SHA256SUMS.txt',raw),('checksums/PACKAGE_SHA256SUMS.sig',sig)]:
  dest=partial/name;directory(dest.parent)
  if exists:require(read(dest)==data,'SEALED_SIGNATURE_CHANGED')
  else:
   fd=os.open(dest,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
   try:
    view=memoryview(data)
    while view:
     n=os.write(fd,view);require(n>0,'SHORT_SIGNATURE_WRITE');view=view[n:]
    os.fsync(fd)
   finally:os.close(fd)
 if not exists:
  for d,_,_ in os.walk(partial,topdown=False):sync(d)
  os.rename(partial,target);sync(anchor)
 # Check the *sealed* closure as well as the source on every invocation.
 # An unlisted __init__.py must never execute through Python import discovery.
 sealed=set()
 for file in target.rglob('*'):
  info=file.stat(follow_symlinks=False)
  require(not file.is_symlink() and info.st_uid==os.geteuid() and not info.st_mode&0o022,'UNSAFE_SEALED_ENTRY')
  require(stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink==1),'SPECIAL_SEALED_ENTRY')
  if stat.S_ISREG(info.st_mode):sealed.add(file.relative_to(target).as_posix())
 require(sealed==set(entries)|excluded,'SEALED_PACKAGE_CLOSURE_MISMATCH')
 # A signed staging-test delivery is not ordinary operation admission. Route
 # it through its stricter collection gate only AFTER sealing the full closure;
 # a user flag or unsigned file cannot choose a different execution engine.
 controller='runtime/deployment/main.py'
 if 'site/staging-candidate.json' in entries:
  controller='runtime/deployment/staging_candidate.py'
  require(controller in entries and 'runtime/deployment/contract/staging_candidate.py' in entries,'STAGING_CANDIDATE_CONTROLLER_CLOSURE_REQUIRED')
 argv=[sys.executable,'-I','-B',str(target/controller),'--package',str(target),'--expected-manifest-sha256',a.expected_manifest_sha256,'--trust-anchor',str(key),'--trust-anchor-sha256',a.trust_anchor_sha256,'--operation',a.operation,*rest]
 os.execv(sys.executable,argv)
except Exception as error:
 reason=str(error) if isinstance(error,RuntimeError) else type(error).__name__
 print(json.dumps({'status':'BLOCKED','reason':reason,'runtime_actions_enabled':False}));raise SystemExit(2)
PY

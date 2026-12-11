#!/usr/bin/env python3
"""Explicit, content-authenticated permission migration for pre-prepare R2 only.
No services, data, marker, journal or signed payload bytes are modified.
"""
import argparse, datetime, fcntl, grp, hashlib, json, os
from pathlib import Path
import re, socket, stat, subprocess
PIN='7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c'
SITE='pxe-drdo-single'
OLD='2026-12-02-3e8604b-single-vm'
NEW='2026-12-11-f3ceb27-single-vm-replacement'
TX='replacement-20261211-f3ceb27-r2'
ROLES=('data','valkey','backend','cms','media','observability')
def require(ok,reason):
 if not ok: raise RuntimeError(reason)
def checked(path, directory=False):
 path=Path(path)
 for parent in (path,*path.parents): require(not parent.is_symlink(),'LINKED_INPUT:'+str(parent))
 s=path.stat()
 require(s.st_uid==0 and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1),'UNSAFE_TYPE_OWNER_OR_LINK:'+str(path))
 return s
def sha(path):
 h=hashlib.sha256()
 with open(path,'rb') as f:
  for chunk in iter(lambda:f.read(1024*1024),b''):h.update(chunk)
 return h.hexdigest()
def role_plan(root,key):
 checked(root,True)
 manifest=root/'ROLE_MANIFEST.sha256'; signature=root/'ROLE_MANIFEST.sig'
 checked(manifest);checked(signature)
 subprocess.run(['openssl','dgst','-sha256','-verify',str(key),'-signature',str(signature),str(manifest)],check=True,stdout=subprocess.DEVNULL)
 raw=manifest.read_bytes();require(len(raw)<8*1024*1024,'MANIFEST_TOO_LARGE')
 files={manifest,signature};directories={root};seen=set()
 for line in raw.decode().splitlines():
  m=re.fullmatch(r'([a-f0-9]{64})  (?:\./)?(.+)',line);require(m is not None,'BAD_MANIFEST:'+str(manifest))
  expected,name=m.groups();relative=Path(name)
  require(not relative.is_absolute() and '..' not in relative.parts and name not in seen and '\\' not in name,'UNSAFE_MANIFEST_PATH')
  seen.add(name);p=root/relative;checked(p)
  require(sha(p)==expected,'CONTENT_MISMATCH:'+str(p));files.add(p)
  parent=p.parent
  while parent!=root:checked(parent,True);directories.add(parent);parent=parent.parent
 plan=[]
 for p in sorted(files|directories):
  s=checked(p,p in directories);mode=stat.S_IMODE(s.st_mode);new=mode&~0o022
  # Canonical verifier requires 0640 container secrets. Restore only this
  # declared contract, after authenticating bytes and root:docker ownership.
  if p in files and ('secrets' in p.relative_to(root).parts or 'worker-secrets' in p.relative_to(root).parts):
   require(s.st_gid==grp.getgrnam('docker').gr_gid,'SECRET_GROUP_NOT_DOCKER:'+str(p))
   require(mode in (0o600,0o640,0o660),'UNEXPECTED_SECRET_MODE:'+str(p));new=0o640
  if mode!=new:plan.append({'path':str(p),'before':format(mode,'04o'),'after':format(new,'04o'),'uid':s.st_uid,'gid':s.st_gid,'dev':s.st_dev,'ino':s.st_ino,'sha256':sha(p) if p in files else None})
 return plan

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--apply',action='store_true');args=ap.parse_args()
 require(os.geteuid()==0 and socket.gethostname()=='darshan-cms','FIXED_STAGING_ROOT_HOST_REQUIRED')
 addresses=json.loads(subprocess.check_output(['ip','-j','-4','address']))
 require(any(a.get('local')=='192.168.128.74' for i in addresses for a in i.get('addr_info',[])),'FIXED_STAGING_ADDRESS_REQUIRED')
 lock=os.open('/run/lock/darshan-single-vm-'+SITE+'.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
 try:
  checked('/run/lock/darshan-single-vm-'+SITE+'.lock');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  state=Path('/var/lib/darshan/single-vm')/SITE/'replacement-transactions'/TX
  checked(state,True)
  require(not state.stat().st_mode&0o077,'PRIVATE_TRANSACTION_STATE_REQUIRED')
  require(not (state/'journal.json').exists() and not (state/'preservation.json').exists(),'PREPARED_OR_MUTATED_TRANSACTION_REQUIRES_REVIEW')
  require(not Path('/var/lib/darshan/single-vm',SITE,'update-maintenance.json').exists(),'ACTIVE_MAINTENANCE_REQUIRES_REVIEW')
  marker=Path('/var/lib/darshan/single-vm')/SITE/'release';checked(marker)
  require(marker.read_text().strip()==OLD,'INSTALLED_RELEASE_CHANGED')
  key=Path('/etc/darshan/trust/release-signing.pem');s=checked(key);require(not s.st_mode&0o022,'UNSAFE_TRUST_KEY')
  der=subprocess.check_output(['openssl','pkey','-pubin','-in',str(key),'-outform','DER']);require(hashlib.sha256(der).hexdigest()==PIN,'TRUST_KEY_PIN_MISMATCH')
  plan=[]
  for release in (OLD,NEW):
   base=Path('/opt/darshan')/release;checked(base,True)
   for role in ROLES:
    root=base/role
    if root.exists():plan+=role_plan(root,key)
    else:require(release==NEW,'OLD_ROLE_MISSING:'+str(root))
  report={'status':'PASS','action':'APPLY' if args.apply else 'PLAN','scope':'Authenticated permissions only; no activation','changes':plan,'utc':datetime.datetime.now(datetime.timezone.utc).isoformat()}
  if args.apply:
   # Persist the complete before-image before the first chmod. Never replace it.
   receipt=state/('permission-migration-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')+'.json')
   fd=os.open(receipt,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
   with os.fdopen(fd,'w') as f:json.dump(report,f,indent=2);f.flush();os.fsync(f.fileno())
   for item in plan:
    p=Path(item['path']);s=checked(p,item['sha256'] is None)
    require((s.st_dev,s.st_ino,s.st_uid,s.st_gid,stat.S_IMODE(s.st_mode))==(item['dev'],item['ino'],item['uid'],item['gid'],int(item['before'],8)),'INPUT_CHANGED:'+str(p))
    if item['sha256'] is not None:require(sha(p)==item['sha256'],'CONTENT_CHANGED:'+str(p))
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
    try:
     actual=os.fstat(fd);require((actual.st_dev,actual.st_ino)==(s.st_dev,s.st_ino),'INPUT_REPLACED:'+str(p));os.fchmod(fd,int(item['after'],8));os.fsync(fd)
    finally:os.close(fd)
   report['receipt']=str(receipt)
  print(json.dumps(report,indent=2))
 finally:os.close(lock)
if __name__=='__main__':
 try:main()
 except Exception as e:print(json.dumps({'status':'BLOCKED','reason':str(e)}));raise SystemExit(2)

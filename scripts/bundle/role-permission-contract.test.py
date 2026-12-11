#!/usr/bin/env python3
"""Root-container installer regression: six roles x three caller umasks.
Real RSA signatures, transfer verification, extraction, ownership/mode checks.
Fixture role verifier; does not qualify actual target activation.
"""
import hashlib, io, json, os, importlib.util, shutil, contextlib, sys
from unittest.mock import patch
from pathlib import Path
import subprocess, tarfile, tempfile
SRC=Path('/source/scripts/bundle/install-signed-role.sh')
def run(args,**kw):return subprocess.run(list(map(str,args)),check=True,capture_output=True,**kw)
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def main():
 run(['groupadd','-g','1999','docker'])
 with tempfile.TemporaryDirectory() as tmp:
  t=Path(tmp);key=t/'key';pub=t/'pub'
  run(['openssl','genrsa','-out',key,'2048']);pub.write_bytes(run(['openssl','pkey','-in',key,'-pubout']).stdout);pub.chmod(0o644)
  spec=importlib.util.spec_from_file_location('permission_repair','/source/scripts/single-vm/repair-replacement-permissions.py')
  repair=importlib.util.module_from_spec(spec);spec.loader.exec_module(repair)
  results=[]
  for role in ('data','valkey','backend','cms','media','observability'):
   d=t/role;d.mkdir();(d/'secrets').mkdir();(d/'tls').mkdir()
   for name,mode in [('ordinary',0o664),('secrets/password',0o640),('tls/private.key',0o600),('run.sh',0o775)]:
    p=d/name;p.write_text('fixture only\n');p.chmod(mode)
   verifier=d/'verify-role.sh';verifier.write_text('''#!/bin/bash
set -euo pipefail
sha256sum -c ROLE_MANIFEST.sha256 >/dev/null
[[ $(stat -c %a secrets/password) == 640 ]]
[[ $(stat -c %a tls/private.key) == 600 ]]
[[ -x run.sh ]]
''');verifier.chmod(0o775)
   (d/'ROLE_MANIFEST.sha256').write_text(''.join(sha(p)+'  ./'+str(p.relative_to(d))+'\n' for p in sorted(d.rglob('*')) if p.is_file()))
   run(['openssl','dgst','-sha256','-sign',key,'-out',d/'ROLE_MANIFEST.sig',d/'ROLE_MANIFEST.sha256'])
   for p in [d,d/'secrets',d/'tls']:p.chmod(0o775)
   for p in [d/'ROLE_MANIFEST.sha256',d/'ROLE_MANIFEST.sig']:p.chmod(0o664)
   os.chown(d/'secrets/password',0,1999)
   migration=repair.role_plan(d,pub)
   assert any(x['path']==str(d/'ROLE_MANIFEST.sha256') for x in migration)
   assert all(int(x['after'],8)&0o022==0 for x in migration)
   (d/'ordinary').write_text('tampered')
   try:repair.role_plan(d,pub);raise AssertionError('Tamper was accepted')
   except RuntimeError as e:assert str(e).startswith('CONTENT_MISMATCH:')
   (d/'ordinary').write_text('fixture only\n')
   archive=t/(role+'.tgz')
   with tarfile.open(archive,'w:gz') as a:a.add(d,arcname=role)
   (t/'TRANSFER_MANIFEST.sha256').write_text(sha(archive)+'  '+archive.name+'\n')
   run(['openssl','dgst','-sha256','-sign',key,'-out',t/'TRANSFER_MANIFEST.sig',t/'TRANSFER_MANIFEST.sha256'])
   for mask in ('0002','0022','0077'):
    release=Path('/opt/darshan')/('permission-test-'+role+'-'+mask)
    env={**os.environ,'DARSHAN_RELEASE_TRUST_KEY':str(pub)}
    run(['bash','-c','umask "$1"; shift; exec bash "$@"','test',mask,SRC,'--archive',archive,'--role',role,'--release-root',release],env=env)
    installed=release/role
    for p in [installed,*installed.rglob('*')]:
     s=p.stat();assert s.st_uid==0 and s.st_gid==1999 and not s.st_mode&0o022,(p,oct(s.st_mode))
    assert (installed/'secrets/password').stat().st_mode&0o777==0o640
    # Actual separate non-root process in the intended group retains read access.
    def reader():os.setgroups([]);os.setgid(1999);os.setuid(1000)
    run(['cat',installed/'secrets/password'],preexec_fn=reader)
    assert (installed/'ordinary').read_bytes()==(d/'ordinary').read_bytes()
    results.append({'role':role,'umask':mask,'status':'PASS','container_group_read':'PASS'})
  assembler=Path('/source/scripts/bundle/assemble-runtime-bundle.sh').read_text()
  function=assembler[assembler.index('sign_role_manifest() {'):assembler.index('write_observability_images_readme() {')]
  for role in ('data','valkey','backend','cms','media','observability'):
   d=t/role
   run(['bash','-c',function+'\numask 0002; sign_role_manifest "$1"','canonical',d],env={**os.environ,'RELEASE_SIGNING_PRIVATE_KEY':str(key)})
   assert all(not p.stat().st_mode&0o022 for p in [d,*d.rglob('*')])
   assert (d/'ROLE_MANIFEST.sha256').stat().st_mode&0o777==0o640
   assert (d/'ROLE_MANIFEST.sig').stat().st_mode&0o777==0o640
   run(['openssl','dgst','-sha256','-verify',pub,'-signature',d/'ROLE_MANIFEST.sig',d/'ROLE_MANIFEST.sha256'])
  # End-to-end explicit migration in this disposable container filesystem.
  state=Path('/var/lib/darshan/single-vm')/repair.SITE/'replacement-transactions'/repair.TX
  state.mkdir(parents=True,mode=0o700);state.chmod(0o700)
  marker=state.parent.parent/'release';marker.write_text(repair.OLD)
  trusted=Path('/etc/darshan/trust/release-signing.pem');trusted.parent.mkdir(parents=True);shutil.copyfile(pub,trusted);trusted.chmod(0o644)
  repair.PIN=hashlib.sha256(run(['openssl','pkey','-pubin','-in',pub,'-outform','DER']).stdout).hexdigest()
  snapshots={}
  for release in (repair.OLD,repair.NEW):
   base=Path('/opt/darshan')/release;base.mkdir(parents=True)
   for role in repair.ROLES:
    root=base/role;shutil.copytree(t/role,root)
    for f in root.rglob('*'):
     os.chown(f,0,1999)
     if f.is_file():snapshots[str(f)]=sha(f)
    (root/'ordinary').chmod(0o664);(root/'ROLE_MANIFEST.sha256').chmod(0o664);root.chmod(0o775)
    (root/'secrets/password').chmod(0o600)
  actual_output=subprocess.check_output
  def output(args,**kw):
   if args[0]=='ip':return json.dumps([{'addr_info':[{'local':'192.168.128.74'}]}]).encode()
   return actual_output(args,**kw)
  with patch.object(repair.socket,'gethostname',return_value='darshan-cms'),patch.object(repair.subprocess,'check_output',side_effect=output):
   for apply in (False,True,False):
    out=io.StringIO()
    with patch.object(sys,'argv',['repair']+(['--apply'] if apply else [])),contextlib.redirect_stdout(out):repair.main()
    report=json.loads(out.getvalue());assert report['status']=='PASS'
    if apply:assert Path(report['receipt']).exists()
   assert report['changes']==[]
   for name,expected in snapshots.items():assert sha(Path(name))==expected
   (state/'journal.json').write_text('{}')
   with patch.object(sys,'argv',['repair','--apply']):
    try:repair.main();raise AssertionError('Journal guard did not block')
    except RuntimeError as e:assert str(e)=='PREPARED_OR_MUTATED_TRANSACTION_REQUIRES_REVIEW'
  print(json.dumps({'status':'PASS','permission_migration_roundtrip':'PASS','journalled_migration_rejected':'PASS','canonical_signing_all_six_roles':'PASS','cases':results,'scope':'Real installer with signed fixture roles; not deployment acceptance'},indent=2))
if __name__=='__main__':main()

#!/usr/bin/env python3
"""Validate existing Live private inputs offline; never provisions/rotates them."""
import base64, hashlib, json, os
from pathlib import Path
import re, stat, sys, uuid

def read(path, uid):
    for p in (path,*path.parents):
        if p.is_symlink():raise ValueError('LINKED_PRIVATE_INPUT')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=uid or s.st_mode&0o077 or s.st_nlink!=1:raise ValueError('UNSAFE_PRIVATE_INPUT')
        b=os.read(fd,65537)
        if len(b)>65536:raise ValueError('PRIVATE_INPUT_TOO_LARGE')
        return b
    finally:os.close(fd)

def validate(site, expected_epoch, expected_authority_sha256):
    if os.geteuid()!=0 or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}',site):raise ValueError('ROOT_SITE_REQUIRED')
    root=Path('/etc/darshan/sites')/site/'live'
    raw=read(root/'backend/authority.json',1000)
    if hashlib.sha256(raw).hexdigest()!=expected_authority_sha256:raise ValueError('AUTHORITY_BYTES_CHANGED')
    authority=json.loads(raw)
    if set(authority)!={'version','epoch_id','authority_secret'} or type(authority['version']) is not int or authority['version']!=1 or authority['epoch_id']!=expected_epoch:raise ValueError('AUTHORITY_IDENTITY_CHANGED')
    uuid.UUID(expected_epoch)
    secret=base64.b64decode(authority['authority_secret']+'=',altchars=b'-_',validate=True)
    if len(secret)!=32 or base64.urlsafe_b64encode(secret).decode().rstrip('=')!=authority['authority_secret']:raise ValueError('AUTHORITY_SECRET_INVALID')
    if raw!=read(root/'media/authority.json',1000):raise ValueError('MEDIA_AUTHORITY_DIFFERS')
    for name in ['control-secret','site-ca.crt']:
        if read(root/'backend'/name,1000)!=read(root/'media'/name,1000):raise ValueError('LIVE_INPUT_DIFFERS')
    witness=read(root/'backend/witness-secret',1000)
    if witness!=read(root/'host/witness-secret',0):raise ValueError('WITNESS_SECRET_DIFFERS')
    if read(root/'host/site-ca.crt',0)!=read(root/'backend/site-ca.crt',1000):raise ValueError('WITNESS_CA_DIFFERS')
    for b in [witness,read(root/'backend/control-secret',1000)]:
        if not 32<=len(b.strip())<=4096 or b'\n' in b.strip():raise ValueError('PRIVATE_SECRET_INVALID')
    return {'status':'PASS','scope':'Existing protected input identity only; runtime/Media readiness separately required','epoch':expected_epoch,'private_inputs_modified':False}

if __name__=='__main__':
    try:print(json.dumps(validate(*sys.argv[1:]),indent=2))
    except Exception as e:print(json.dumps({'status':'BLOCKED','reason':str(e) if isinstance(e,ValueError) else type(e).__name__}));sys.exit(2)

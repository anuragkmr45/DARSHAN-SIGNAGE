#!/usr/bin/env python3
"""Prepare/adopt only archived, demonstrably absent QA runtime handles. Starts no service."""
import argparse, datetime, hashlib, json, os, pathlib, re, shutil, subprocess
SITE=pathlib.Path('/etc/darshan/sites/owned-local-live-20261129')
RESUME=pathlib.Path('/tmp/darshan-live-resume-20261129')
ARCHIVE=pathlib.Path('/home/hexmon/.local/share/darshan-private-qa-20261129/closed-container-evidence')
PROOF=RESUME/'archived-stopped-ownership'
PLAN=RESUME/'archived-handle-reset-plan.private.json'
OWNER='site-time-local-live-20261129'
def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def private(p,value):
    p.write_text(json.dumps(value,indent=2)+'\n');p.chmod(0o600)
def identities():
    return {str(p.relative_to(SITE)):digest(p) for p in sorted((SITE/'private').rglob('*')) if p.is_file() and not p.is_symlink()}
def stage():
    PROOF.mkdir(mode=0o700,exist_ok=True);PROOF.chmod(0o700)
    records=[]
    for name in ['darshan-owned-live-api-20261129','darshan-owned-live-worker-20261129','darshan-owned-live-media-20261129']:
        source=ARCHIVE/(name+'.inspect.json');value=json.loads(source.read_text())
        assert value['Config']['Labels'].get('com.darshan.qa.owner')==OWNER and value['State']['Running'] is False
        target=PROOF/(value['Id']+'.json');shutil.copyfile(source,target);target.chmod(0o600)
        records.append({'id':value['Id'],'sha256':digest(target)})
    private(PROOF/'manifest.json',records);print(json.dumps({'status':'ARCHIVED_OWNERSHIP_STAGED','count':len(records)}))
def validate():
    assert os.geteuid()==0, 'Root QA helper required'
    state=SITE/'runtime-state.json';s=json.loads(state.read_text())
    assert s['status']=='STOPPED_EVIDENCE_RETAINED' and s['cleanup_complete'] is True
    rows=json.loads((PROOF/'manifest.json').read_text());proof={r['id']:r for r in rows}
    ids=s['containers'];assert ids and len(ids)==len(set(ids))
    # Successful full inventory distinguishes absent objects from unavailable Docker.
    existing=set(subprocess.check_output(['docker','container','ls','-aq','--no-trunc'],text=True).split())
    for cid in ids:
        assert re.fullmatch('[0-9a-f]{64}',cid) and cid not in existing and cid in proof
        p=PROOF/(cid+'.json');assert digest(p)==proof[cid]['sha256']
        info=json.loads(p.read_text());assert info['Id']==cid and info['State']['Running'] is False
        assert info['Config']['Labels'].get('com.darshan.qa.owner')==OWNER
    for process in s['host_processes']:
        p=pathlib.Path('/proc')/str(process['pid'])/'stat'
        if p.exists():
            ticks=p.read_text().split(') ',1)[1].split()[19]
            assert ticks!=str(process['start_ticks']), 'An exact old host process still exists'
    return s,{'runtime_state_sha256':digest(state),'proof_manifest_sha256':digest(PROOF/'manifest.json'),
              'old_container_ids':ids,'identity_file_sha256':identities(),'scope':'Prepare only; no authority/key/epoch/device/transport mutation; no service startup'}
def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['stage-archived-ownership','prepare-only','apply-prepared-stale-handles']);a=p.parse_args()
    if a.action=='stage-archived-ownership':stage();return
    s,plan=validate()
    if a.action=='prepare-only':
        assert not PLAN.exists(), 'Existing prepared plan must be reviewed, not overwritten'
        private(PLAN,plan);print(json.dumps({'status':'PREPARED_STALE_HANDLES_ONLY','old_containers_absent':len(plan['old_container_ids']),'identity_hashes':len(plan['identity_file_sha256']),'plan':str(PLAN)}));return
    assert json.loads(PLAN.read_text())==plan, 'Protected state/proof changed after preparation'
    stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    original=SITE/('runtime-state.before-resume-'+stamp+'.private.json');assert not original.exists();private(original,s)
    s.setdefault('resumed_archived_attempts',[]).append({'original_state':str(original),'sha256':digest(original),'removed_container_handles':list(s['containers']),'removed_host_process_handles':list(s['host_processes'])})
    s['containers']=[];s['host_processes']=[]
    for key in ['api_container_id','worker_container_id','media_container_id']:s[key]=None
    private(SITE/'runtime-state.json',s)
    assert identities()==plan['identity_file_sha256'], 'Private authority inputs unexpectedly changed'
    rr=pathlib.Path('/run/darshan-owned-local-live-20261129')
    if not rr.exists():rr.mkdir(mode=0o755)
    meta=rr.lstat();assert not rr.is_symlink() and meta.st_uid==0 and not meta.st_mode&0o022
    private(RESUME/'stale-handle-adoption-result.private.json',{'status':'ARCHIVED_STOPPED_HANDLES_CLEARED','original_state':str(original),'old_ids':plan['old_container_ids'],'identity_hashes_unchanged':True,'starts_services':False})
    print(json.dumps({'status':'ARCHIVED_STOPPED_HANDLES_CLEARED','identity_hashes_unchanged':True,'next':'Existing reset-stopped-attempt, then source refresh only after committed source freeze; transports independently coordinated'}))
if __name__=='__main__':main()

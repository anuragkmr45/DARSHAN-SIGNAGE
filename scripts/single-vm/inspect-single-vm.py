#!/usr/bin/env python3
"""Read-only DARSHAN inventory. No environment/secret values or mutations."""
import datetime, hashlib, json, os, pathlib, re, shutil, subprocess
P = pathlib.Path

def command(args):
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=25)
        return {'exit': p.returncode, 'stdout': p.stdout[:100000] if p.returncode == 0 else '', 'error': 'command failed' if p.returncode else None, 'truncated': len(p.stdout)>100000}
    except (OSError, subprocess.TimeoutExpired) as e:
        return {'exit': None, 'error': type(e).__name__}

def digest(p):
    if p.is_symlink(): return {'path': str(p), 'linked': True}
    try:
        st = p.stat()
        x = {'path': str(p), 'uid': st.st_uid, 'gid': st.st_gid, 'mode': oct(st.st_mode & 0o7777), 'bytes': st.st_size}
        if p.is_file() and st.st_size < 10_000_000:
            with p.open('rb') as f:
                h=hashlib.sha256()
                for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
                x['sha256']=h.hexdigest()
        return x
    except OSError as e: return {'path':str(p), 'error':type(e).__name__}

def text(p):
    try:
        if p.is_symlink(): return None
        return p.read_text().strip()
    except OSError: return None

def main():
    result = {'schema_version':1, 'scope':'READ_ONLY; no package staging or activation', 'utc':datetime.datetime.now(datetime.timezone.utc).isoformat(), 'hostname':command(['hostname']), 'uid':os.geteuid(), 'os':text(P('/etc/os-release')), 'disk':command(['df','-h','/','/opt','/var/lib/docker']), 'memory':command(['free','-h']), 'cpu':os.cpu_count(), 'docker_version':command(['docker','version','--format','{{.Server.Version}}']), 'compose_version':command(['docker','compose','version'])}
    result['installed_sites'] = []
    for root in (P('/var/lib/darshan/single-vm'), P('/opt/darshan/single-vm')):
        if not root.exists(): continue
        for site in sorted(root.iterdir()):
            if site.is_symlink() or not site.is_dir(): continue
            item = {'directory':digest(site), 'files':[]}
            for name in ('release','SINGLE_VM.json','ordinary-authority.json','manage-single-vm.sh','install-finalized','backend-installed','live-provisioned'):
                p = site/name
                if not p.exists(): continue
                rec = digest(p)
                if name == 'release': rec['release'] = text(p)
                if name == 'SINGLE_VM.json':
                    try:
                        v=json.loads(text(p));
                        if not isinstance(v,dict):raise ValueError('Site model is not an object')
                        rec['model']={k:v.get(k) for k in ('schema_version','site','release','source_commit','packager_commit','address','volumes','installation_scope')}
                    except (ValueError,TypeError): rec['parse_error']=True
                item['files'].append(rec)
            result['installed_sites'].append(item)
    result['containers']=[]
    result['inspection_errors']=[]
    ids=command(['docker','ps','-aq','--filter','label=com.docker.compose.project'])
    for cid in ids.get('stdout','').splitlines():
        if not re.fullmatch('[a-f0-9]{12,64}',cid): continue
        # Omit environment values and unbounded health logs at the Docker boundary.
        fmt='{"Id":{{json .Id}},"Name":{{json .Name}},"Image":{{json .Image}},"Config":{"Image":{{json .Config.Image}},"Labels":{{json .Config.Labels}}},"State":{"Status":{{json .State.Status}},"Running":{{json .State.Running}},"StartedAt":{{json .State.StartedAt}},"FinishedAt":{{json .State.FinishedAt}},"Health":{"Status":{{with index .State "Health"}}{{json (index . "Status")}}{{else}}null{{end}}}},"Mounts":{{json .Mounts}},"HostConfig":{"PortBindings":{{json .HostConfig.PortBindings}}}}'
        c=command(['docker','inspect','--format',fmt,cid])
        if c['exit'] != 0 or c.get('truncated'):
            result['inspection_errors'].append({'id':cid,'reason':'INSPECT_FAILED_OR_TRUNCATED'})
            continue
        try:
            x=json.loads(c['stdout'])
            if not isinstance(x,dict):raise ValueError('Not an object')
        except (ValueError,TypeError):
            result['inspection_errors'].append({'id':cid,'reason':'INSPECT_JSON_INVALID'})
            continue
        labels=x.get('Config',{}).get('Labels',{}) or {};project=labels.get('com.docker.compose.project','')
        if 'darshan' not in project.lower(): continue
        state=x.get('State',{})
        result['containers'].append({'id':x['Id'],'name':x['Name'],'image_id':x['Image'],'image_ref':x.get('Config',{}).get('Image'),'state':{k:state.get(k) for k in ('Status','Running','StartedAt','FinishedAt')},'health':state.get('Health',{}).get('Status'),'project':project,'service':labels.get('com.docker.compose.service'),'working_dir':labels.get('com.docker.compose.project.working_dir'),'config_files':labels.get('com.docker.compose.project.config_files'),'mounts':[{k:m.get(k) for k in ('Type','Name','Source','Destination','RW')} for m in x.get('Mounts',[])],'ports':x.get('HostConfig',{}).get('PortBindings')})
    result['release_directories']=[]
    for release in sorted(P('/opt/darshan').glob('*')):
        if release.is_symlink() or not release.is_dir() or release.name=='single-vm': continue
        roles=[]
        for role in ('data','valkey','backend','cms','media','observability','recovery'):
            d=release/role
            if not d.is_dir() or d.is_symlink(): continue
            files=[]
            for name in ('.env.production','ROLE_MANIFEST.sha256','COMPATIBILITY.json','docker-compose.yml','upgrade.sh','deploy.sh','start.sh','stop.sh','health-check.sh'):
                f=d/name
                if f.exists():files.append(digest(f))
            for folder in ('certs','tls'):
                for f in sorted((d/folder).rglob('*')):
                    if f.is_file():
                        entry=digest(f)
                        if f.suffix in ('.crt','.pem') and not f.is_symlink():
                            v=command(['openssl','x509','-in',str(f),'-noout','-sha256','-fingerprint','-dates'])
                            if v['exit']==0:entry['public_certificate']=v['stdout']
                        files.append(entry)
            roles.append({'role':role,'files':files})
        if roles:result['release_directories'].append({'directory':str(release),'roles':roles,'note':'Presence alone is not installed/running proof; correlate markers, systemd and container mounts'})
    result['service_units']=command(['systemctl','list-units','--all','--no-pager','--plain','--no-legend','darshan*'])
    result['unit_properties']=[]
    for line in result['service_units'].get('stdout','').splitlines():
        name=line.split()[0] if line.split() else ''
        if re.fullmatch(r'darshan[\w@.\-]+\.service',name):result['unit_properties'].append(command(['systemctl','show',name,'-p','Id','-p','ActiveState','-p','SubState','-p','FragmentPath','-p','MainPID']))
    result['trust']=digest(P('/etc/darshan/trust/release-signing.pem'))
    print(json.dumps(result,indent=2))

if __name__ == '__main__': main()

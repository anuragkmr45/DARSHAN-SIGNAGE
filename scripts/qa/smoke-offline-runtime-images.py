#!/usr/bin/env python3
"""Bounded actual-image smokes. No build/download, production writes or source mounts."""
import argparse, hashlib, json, os, pathlib, subprocess, time, urllib.error, urllib.parse, urllib.request, uuid
ROOT = pathlib.Path(__file__).resolve().parents[2]
OWNER = 'offline-runtime-image-smoke-resume-v1'

def command(args, timeout=30):
    p = subprocess.run(list(map(str, args)), capture_output=True, timeout=timeout)
    if p.returncode:
        raise RuntimeError('Owned command failed: ' + str(args[0]) + ' ' + p.stderr.decode(errors='replace')[:1000])
    return p.stdout.decode().strip()

def digest(data): return hashlib.sha256(data).hexdigest()

def request(url):
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            return response.status, response.read(), dict(response.headers)
    except urllib.error.HTTPError as error:
        return error.code, error.read(), dict(error.headers)

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--cms', action='store_true', required=True)
    ap.add_argument('--output', type=pathlib.Path, required=True)
    ap.add_argument('--backend-url', required=True)
    ap.add_argument('--backend-ca', type=pathlib.Path, required=True)
    ap.add_argument('--backend-tls-name', help='Actual verified certificate DNS SAN, separate from routing IP')
    ap.add_argument('--minio-port', type=int, default=32778)
    args = ap.parse_args()
    if args.output.exists(): raise ValueError('Existing evidence preserved; choose new owned output')
    parsed = urllib.parse.urlparse(args.backend_url)
    if parsed.scheme != 'https' or parsed.username or parsed.password or not parsed.hostname or parsed.path not in ('', '/'):
        raise ValueError('Actual credential-free owned HTTPS backend origin required')
    if not args.backend_ca.is_file(): raise ValueError('Actual public fixture CA required')
    args.output.mkdir(mode=0o700, parents=True)
    image_record = json.loads((ROOT / 'qa-artifacts/site-time-final-2026-11-29/affected-runtime-images-313b406.json').read_text())
    image = image_record['images']['cms']['image_id']
    actual = json.loads(command(['docker','image','inspect',image]))[0]
    if actual['Id'] != image or actual['Config']['Entrypoint'] != ['/docker-entrypoint.sh']:
        raise ValueError('Actual packaged CMS image/entrypoint differs')
    config = {'cms': {'environment': {'name':'native-site-time-qa','deploymentId':'native-qa-799185dba76e','cmsId':'owned-image-smoke'},'api':{'baseUrl':args.backend_url},'realtime':{'socketBaseUrl':args.backend_url,'socketTransports':['websocket']},'diagnostics':{'showEnvironmentIdentity':True}}}
    config_path = args.output / 'app-config.json'; config_path.write_text(json.dumps(config,indent=2)+'\n')
    results = {'schema_version':1,'owner':OWNER,'source_commit':image_record['source_commit'],'image_id':image,'scope':'Actual existing CMS image entrypoint, static bytes/cache/MIME and real HTTPS upstream proxy. No browser UI/fleet/site deployment or backend-image qualification.','cases':[],'containers':[],'builds':False,'downloads':False,'backend_route':args.backend_url,'backend_tls_name':args.backend_tls_name or parsed.hostname}
    def save():
        p=args.output/'result.json';p.write_text(json.dumps(results,indent=2)+'\n');p.chmod(0o600)
    def check(name, condition):
        results['cases'].append({'name':name,'status':'PASS' if condition else 'FAIL'});save()
        if not condition: raise AssertionError(name)
    def run_profile(ca, trusted):
        name='darshan-image-cms-smoke-'+uuid.uuid4().hex[:10]
        argv=['docker','run','--pull=never','-d','--name',name,'--label','com.darshan.qa.owner='+OWNER,'--restart=no','--memory=96m','--cpus=.25','--pids-limit=64','--read-only','--tmpfs','/var/cache/nginx:mode=0755,size=16m','--tmpfs','/var/run:mode=0755,size=4m','--tmpfs','/etc/nginx/conf.d:mode=0755,size=4m','--publish','127.0.0.1::80','--mount','type=bind,source='+str(ca.resolve())+',target=/etc/darshan/transport-ca.crt,readonly','--mount','type=bind,source='+str(config_path.resolve())+',target=/usr/share/nginx/html/config/app-config.json,readonly']
        for k,v in {'BACKEND_HOST':parsed.hostname,'BACKEND_PORT':str(parsed.port or 443),'BACKEND_PRIVATE_HOST':args.backend_tls_name or parsed.hostname,'MINIO_HOST':parsed.hostname,'MINIO_PORT':str(args.minio_port),'GRAFANA_HOST':'127.0.0.1','GRAFANA_PORT':'3000'}.items():argv+=['--env',k+'='+v]
        cid=command(argv+[image]);record={'id':cid,'name':name,'profile':'trusted-owned-CA' if trusted else 'untrusted-system-CA','ca_sha256':digest(ca.read_bytes())};results['containers'].append(record);save()
        try:
            origin=None
            for _ in range(50):
                info=json.loads(command(['docker','inspect',cid]))[0]
                if not info['State']['Running']: raise RuntimeError('Actual nginx entrypoint exited')
                bindings=info['NetworkSettings']['Ports'].get('80/tcp')
                if bindings:
                    origin='http://127.0.0.1:'+bindings[0]['HostPort']
                    try:
                        if request(origin+'/')[0]==200:break
                    except (OSError,urllib.error.URLError):pass
                time.sleep(.2)
            if not origin: raise RuntimeError('No actual owned nginx listener')
            effective=command(['docker','exec',cid,'nginx','-T'])
            check(record['profile']+': HTTPS verification enabled',effective.count('proxy_ssl_verify on;')==2)
            check(record['profile']+': actual HTTPS backend upstream',('proxy_pass '+args.backend_url+'/api/v1/') in effective)
            if trusted:
                status,body,headers=request(origin+'/')
                check('entrypoint serves exact accepted compiled index',status==200 and digest(body)==digest((ROOT/'darshan-cms/dist/index.html').read_bytes()))
                check('HTML cache policy no-store','no-store' in headers.get('Cache-Control',''))
                status,body,headers=request(origin+'/config/app-config.json')
                check('actual site runtime-config mount served without cache',status==200 and json.loads(body)==config and 'no-store' in headers.get('Cache-Control',''))
                asset=next(p for p in (ROOT/'darshan-cms/dist/assets').glob('*.mjs'))
                status,body,headers=request(origin+'/assets/'+asset.name)
                check('actual ES-module worker bytes/MIME/cache',status==200 and digest(body)==digest(asset.read_bytes()) and 'javascript' in headers.get('Content-Type','') and 'immutable' in headers.get('Cache-Control',''))
                status,body,_=request(origin+'/api/v1/health/ready')
                record['readiness_http_status']=status;record['readiness_body_sha256']=digest(body);save()
                check('real certificate-verified HTTPS readiness proxy',status==200 and isinstance(json.loads(body),dict))
            else:
                status,_,_=request(origin+'/api/v1/health/ready')
                check('untrusted backend certificate rejected by actual proxy',status==502)
        finally:
            info=json.loads(command(['docker','inspect',cid]))[0]
            if info['Config'].get('Labels',{}).get('com.darshan.qa.owner')!=OWNER: raise RuntimeError('Cleanup owner differs; preserve container')
            raw=subprocess.run(['docker','logs',cid],capture_output=True,timeout=10);log=raw.stdout.decode(errors='replace')+'\n'+raw.stderr.decode(errors='replace');(args.output/(name+'.log')).write_text(log)
            command(['docker','rm','-f',cid]);record['removed']=True;save()
    try:
        run_profile(args.backend_ca,True)
        system_ca=pathlib.Path('/etc/ssl/certs/ca-certificates.crt')
        if digest(system_ca.read_bytes())==digest(args.backend_ca.read_bytes()): raise ValueError('Distinct untrusted CA bundle required')
        run_profile(system_ca,False)
        results['status']='PASS'
    except Exception as error:
        results['status']='FAIL';results['error']=str(error);raise
    finally:save()
    print(json.dumps({'status':results['status'],'cases':len(results['cases']),'result':str(args.output/'result.json')}))
if __name__=='__main__':main()

"""Actual local fixture object restore; not an approved production observer."""
import datetime
import hashlib
import json
from pathlib import Path
import secrets
import subprocess
import time
import uuid

from deployment.recovery.evidence import BUCKETS

IMAGE='darshan-minio:RELEASE.2025-10-15T17-29-55Z'
CLIENT='darshan-simple-backup:2026-12-11-a2e5305-single-vm'
LABEL='com.darshan.owned-recovery-object-fixture'

# Runs with Python's standard library in a cached tools image. TLS verification
# and SigV4 are exercised by real requests; no SDK, package install or route is used.
CLIENT_SOURCE=r'''
import datetime,hashlib,hmac,json,os,ssl,urllib.parse,urllib.request,xml.etree.ElementTree as ET
from pathlib import Path
access='ownedfixture';secret=Path('/input/password').read_text();region='us-east-1'
ctx=ssl.create_default_context(cafile='/input/ca.crt')
assert ctx.check_hostname and ctx.verify_mode==ssl.CERT_REQUIRED
def request(method,path='/',data=b'',query='',host='localhost'):
 now=datetime.datetime.now(datetime.timezone.utc);stamp=now.strftime('%Y%m%dT%H%M%SZ');date=stamp[:8]
 authority=host+':9000';body_hash=hashlib.sha256(data).hexdigest();scope=date+'/'+region+'/s3/aws4_request'
 headers={'host':authority,'x-amz-content-sha256':body_hash,'x-amz-date':stamp}
 names=';'.join(sorted(headers));canonical=''.join(k+':'+headers[k]+'\n' for k in sorted(headers))
 encoded=urllib.parse.quote(path,safe='/~');base='\n'.join([method,encoded,query,canonical,names,body_hash])
 message='AWS4-HMAC-SHA256\n'+stamp+'\n'+scope+'\n'+hashlib.sha256(base.encode()).hexdigest()
 def digest(key,value):return hmac.new(key,value.encode(),hashlib.sha256).digest()
 key=digest(digest(digest(digest(('AWS4'+secret).encode(),date),region),'s3'),'aws4_request')
 signature=hmac.new(key,message.encode(),hashlib.sha256).hexdigest()
 headers['Authorization']='AWS4-HMAC-SHA256 Credential='+access+'/'+scope+', SignedHeaders='+names+', Signature='+signature
 req=urllib.request.Request('https://'+authority+encoded+('?' +query if query else ''),data=data if method in ('PUT','POST') else None,headers=headers,method=method)
 with urllib.request.urlopen(req,context=ctx,timeout=15) as response:return response.read()
def names(raw,tag):return [x.text for x in ET.fromstring(raw).iter() if x.tag.rsplit('}',1)[-1]==tag]
assert names(request('GET'),'Name')==[], 'Target was not empty'
try:request('GET',host='127.0.0.1')
except Exception as e:
 assert isinstance(getattr(e,'reason',None),ssl.SSLCertVerificationError),type(e).__name__
else:raise AssertionError('TLS hostname mismatch was accepted')
expected=json.loads(Path('/input/inventory.json').read_text())
for bucket in expected['buckets']:request('PUT','/'+bucket)
for obj in expected['objects']:
 data=(Path('/input/backup')/obj['bucket']/obj['key']).read_bytes()
 assert len(data)==obj['bytes'] and hashlib.sha256(data).hexdigest()==obj['sha256']
 request('PUT','/'+obj['bucket']+'/'+obj['key'],data)
assert sorted(names(request('GET'),'Name'))==expected['buckets']
observed=[]
for bucket in expected['buckets']:
 for key in names(request('GET','/'+bucket,query='list-type=2'),'Key'):
  data=request('GET','/'+bucket+'/'+key)
  observed.append({'bucket':bucket,'key':key,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
assert sorted(observed,key=lambda x:(x['bucket'],x['key']))==expected['objects']
print(json.dumps({'status':'PASS','strict_tls_hostname_validation':True,'actual_tls_hostname_mismatch_rejected':True,
 'target_initial_bucket_count':0,'source_objects':expected,'restored_objects':{'buckets':expected['buckets'],'objects':observed},
 'empty_durable_buckets_preserved':True,'actual_get_content_hashes_equal':True}))
'''


def run(tls, private, output):
    run_id='native-object-restore-'+uuid.uuid4().hex[:16];events=[];container=None
    result={'run':run_id,'status':'FAIL','scope':'Actual isolated local object-store fixture restore only; production observer/site acceptance NOT CLAIMED'}
    def command(args,check=True):
        completed=subprocess.run(args,capture_output=True,text=True,timeout=90)
        events.append({'command':args,'exit':completed.returncode,'stdout':completed.stdout,'stderr':completed.stderr})
        if check and completed.returncode:raise RuntimeError('Owned object fixture command failed: '+completed.stderr[:500])
        return completed
    def inspect():
        value=json.loads(command(['docker','inspect',container]).stdout)[0]
        if value['Config'].get('Labels',{}).get(LABEL)!=run_id:raise RuntimeError('Refuse unowned fixture access/cleanup')
        return value
    try:
        root=private/'objects';root.mkdir(mode=0o700)
        password=root/'password';password.write_text(secrets.token_hex(32));password.chmod(0o600)
        (root/'ca.crt').write_bytes((tls/'ca.crt').read_bytes())
        backup=root/'backup';backup.mkdir()
        for bucket in BUCKETS:(backup/bucket).mkdir()
        files={'media-source/assets/owned.bin':b'owned local fixture object\x00\xff',
               'logs-audit/audit.log':b'owned audit fixture\n','archives/logs/owned.log':b'owned archive fixture\n'}
        inventory={'buckets':sorted(BUCKETS),'objects':[]}
        for name,data in sorted(files.items()):
            path=backup/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(data)
            bucket,key=name.split('/',1)
            inventory['objects'].append({'bucket':bucket,'key':key,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
        (root/'inventory.json').write_text(json.dumps(inventory));script=root/'client.py';script.write_text(CLIENT_SOURCE)
        args=['docker','run','--pull=never','-d','--name',run_id,'--label',LABEL+'='+run_id,'--network','none',
            '--memory','256m','--memory-swap','256m','--pids-limit','64','--read-only',
            '--tmpfs','/data:rw,nosuid,nodev,size=128m','--tmpfs','/run/fixture:rw,nosuid,nodev,size=16m',
            '--env','MINIO_ROOT_USER=ownedfixture','--env','MINIO_ROOT_PASSWORD_FILE=/input/password',
            '--mount','type=bind,src='+str(password)+',dst=/input/password,readonly']
        for source,dest in [('server.crt','public.crt'),('server.key','private.key')]:
            args+=['--mount','type=bind,src='+str(tls/source)+',dst=/input/'+dest+',readonly']
        args+=['--entrypoint','sh',IMAGE,'-ec','mkdir /run/fixture/certs; cp /input/public.crt /input/private.key /run/fixture/certs/; '
            'chmod 600 /run/fixture/certs/private.key; exec /usr/bin/minio server /data --address 127.0.0.1:9000 '
            '--console-address 127.0.0.1:9001 --certs-dir /run/fixture/certs']
        container=command(args).stdout.strip();runtime=inspect()
        assert runtime['HostConfig']['NetworkMode']=='none' and not runtime['HostConfig'].get('PortBindings')
        assert all(m['Type']=='tmpfs' or (m['Type']=='bind' and m['RW'] is False and m['Destination'].startswith('/input/')) for m in runtime['Mounts'])
        # Readiness is a bounded real request; keep only the final successful
        # client observation and failures, never a fabricated receipt/signature.
        client=['docker','run','--pull=never','--rm','--label',LABEL+'='+run_id,'--network','container:'+container,
            '--memory','96m','--memory-swap','96m','--pids-limit','32','--read-only',
            '--mount','type=bind,src='+str(root)+',dst=/input,readonly','--entrypoint','python3',CLIENT,'/input/client.py']
        time.sleep(1)
        response=command(client)
        observed=json.loads(response.stdout);assert observed['status']=='PASS'
        result.update(status='PASS',observations=observed,container_id=container,image_id=runtime['Image'],network='none',
            published_ports=[],storage='tmpfs plus read-only fixture input binds',fixture_source='local generated backup bytes')
    except Exception as error:result['error']=str(error)
    finally:
        if container:
            value=inspect();command(['docker','rm','-f',value['Id']]);result['exact_owned_container_cleanup']='PASS'
        result['completed_utc']=datetime.datetime.now(datetime.timezone.utc).isoformat()
        (output/(run_id+'-commands.json')).write_text(json.dumps(events,indent=2)+'\n')
        (output/(run_id+'-result.json')).write_text(json.dumps(result,indent=2)+'\n')
    return result

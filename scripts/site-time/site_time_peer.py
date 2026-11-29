#!/usr/bin/env python3
"""Pre-auth LAN health reports: pinned certificate signature + fresh nonce, never TLS bypass.
The certificate is a pinned verification key, not a claim about current UTC validity.
Only locally measured health is signed: dependency aggregation cannot deadlock cyclic peers.
"""
import argparse,base64,concurrent.futures,hashlib,http.server,json,math,os,pathlib,re,secrets,subprocess,sys,tempfile,threading,time,urllib.parse,urllib.request
import site_time as st
CORE=('schema_version','config_revision','expected_source','actual_source','offset_ms','error_bound_ms','sampled_at_utc','host_boot_id','sampled_uptime_ms','status','reason','utc_accuracy')
class PeerFault(st.TimeFault):pass

def command(args,data=None):
 p=subprocess.run(args,input=data,capture_output=True,timeout=5)
 if p.returncode:raise PeerFault('SIGNATURE_OPERATION_FAILED')
 return p.stdout

def sign(payload,key):return command(['openssl','dgst','-sha256','-sign',str(st.protected(key))],payload)
def verify(payload,signature,certificate):
 pub=command(['openssl','x509','-in',str(st.protected(certificate)),'-pubkey','-noout'])
 with tempfile.TemporaryDirectory(prefix='darshan-time-verify-') as d:
  p=pathlib.Path(d);(p/'key.pem').write_bytes(pub);(p/'signature').write_bytes(signature)
  command(['openssl','dgst','-sha256','-verify',str(p/'key.pem'),'-signature',str(p/'signature')],payload)

def local_report(c,nonce,read=st.load_config,boot=st.boot_id,up=st.uptime_ms,wall=time.time):
 if not re.fullmatch('[a-f0-9]{64}',nonce):raise PeerFault('NONCE_INVALID')
 settings=c['health_server'];current_boot=boot();current_up=up();health={}
 try:
  health=json.loads(st.protected(c.get('local_health_file',str(pathlib.Path(c['health_file']).with_name('local-health.json')))).read_text())
  health=st.evaluate(c,health,current_boot,current_up,wall_now=wall())
 except (st.TimeFault,OSError,ValueError) as e:
  health={**{k:health.get(k) for k in CORE},'schema_version':1,'status':'unavailable','reason':str(e) if isinstance(e,st.TimeFault) else type(e).__name__}
 payload={'schema_version':1,'nonce':nonce,'provider_id':settings['id'],'role':settings['role'],'site_id':c['site_id'],'provider_boot_id':current_boot,'provider_uptime_ms':current_up,'time_health':{k:health.get(k) for k in CORE}}
 raw=json.dumps(payload,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
 return {'schema_version':1,'algorithm':'SHA256','payload':base64.b64encode(raw).decode(),'signature':base64.b64encode(sign(raw,settings['private_key_file'])).decode()}

def verify_report(c,peer,envelope,nonce,elapsed,verifier=verify):
 if not isinstance(envelope,dict):raise PeerFault('REPORT_OBJECT_REQUIRED')
 if isinstance(elapsed,bool) or not isinstance(elapsed,(int,float)) or not math.isfinite(elapsed) or not 0<=elapsed<=10:raise PeerFault('REPORT_RTT_INVALID')
 if envelope.get('schema_version')!=1 or envelope.get('algorithm')!='SHA256':raise PeerFault('REPORT_VERSION')
 try:raw=base64.b64decode(envelope['payload'],validate=True);signature=base64.b64decode(envelope['signature'],validate=True)
 except (ValueError,KeyError,TypeError):raise PeerFault('REPORT_ENCODING')
 if len(raw)>16384 or len(signature)>2048:raise PeerFault('REPORT_TOO_LARGE')
 verifier(raw,signature,peer['certificate_file'])
 try:report=json.loads(raw)
 except (ValueError,UnicodeError):raise PeerFault('REPORT_JSON')
 if not isinstance(report,dict):raise PeerFault('REPORT_OBJECT_REQUIRED')
 if report.get('schema_version')!=1 or not secrets.compare_digest(str(report.get('nonce')),nonce):raise PeerFault('REPORT_NONCE')
 if report.get('provider_id')!=peer['id'] or report.get('role')!=peer['role'] or report.get('site_id')!=c['site_id']:raise PeerFault('REPORT_WRONG_PROVIDER')
 h=report.get('time_health',{})
 if not isinstance(h,dict):raise PeerFault('REPORT_HEALTH_OBJECT_REQUIRED')
 current=report.get('provider_uptime_ms');sampled_up=h.get('sampled_uptime_ms');boot=report.get('provider_boot_id')
 for value in (current,sampled_up):
  if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or value<0:raise PeerFault('REPORT_UPTIME_INVALID')
 if not isinstance(boot,str) or not boot or not isinstance(h.get('host_boot_id'),str) or not h['host_boot_id']:raise PeerFault('REPORT_BOOT_INVALID')
 if sampled_up>current:raise PeerFault('REPORT_FUTURE_SAMPLE')
 if h.get('status')!='healthy':raise PeerFault('PEER_'+str(h.get('reason') or 'TIME_UNAVAILABLE')[:160])
 if h.get('config_revision')!=peer.get('config_revision',c['revision']):raise PeerFault('PEER_CONFIG_REVISION')
 # Providers use their independent actual boot/uptime to validate snapshot freshness.
 # Local monotonic RTT is conservatively added rather than trusting a wall timestamp.
 try:
  peer_cfg={**c,'revision':peer.get('config_revision',c['revision'])}
  sampled=st.dt.datetime.fromisoformat(h['sampled_at_utc'].replace('Z','+00:00')).timestamp()
  synthetic_wall=sampled+(report['provider_uptime_ms']-h['sampled_uptime_ms']+elapsed*1000)/1000
  checked=st.evaluate(peer_cfg,h,report['provider_boot_id'],report['provider_uptime_ms']+elapsed*1000,wall_now=synthetic_wall)
 except (KeyError,TypeError,ValueError):raise PeerFault('REPORT_MEASUREMENT_INVALID')
 return {k:checked[k] for k in ['status','reason','sample_age_ms','offset_ms','error_bound_ms','utc_accuracy']}

class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs):raise PeerFault('HEALTH_REDIRECT_REFUSED')

def fetch_peer(c,peer):
 result={'id':peer['id'],'role':peer['role'],'status':'unavailable','reason':'PEER_UNAVAILABLE','sample_age_ms':None,'offset_ms':None,'error_bound_ms':None,'utc_accuracy':'unknown'}
 try:
  u=urllib.parse.urlsplit(peer['health_url'])
  if u.scheme not in ('http','https') or u.username or u.password or u.query or u.fragment or u.path!='/v1/site-time/health':raise PeerFault('PEER_URL_INVALID')
  st.private_addresses(u.hostname);nonce=secrets.token_hex(32);url=peer['health_url']+'?nonce='+nonce;started=time.monotonic()
  opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
  with opener.open(url,timeout=3) as response:
   raw=response.read(65537)
   if len(raw)>65536:raise PeerFault('REPORT_TOO_LARGE')
  result.update(verify_report(c,peer,json.loads(raw),nonce,time.monotonic()-started))
 except (st.TimeFault,OSError,ValueError,subprocess.SubprocessError) as e:result['reason']=str(e) if isinstance(e,st.TimeFault) else type(e).__name__
 return result

def aggregate(c,health,fetch=fetch_peer):
 peers=c.get('dependencies',[])
 if not peers:return health
 if not isinstance(peers,list) or len(peers)>32:raise PeerFault('DEPENDENCY_CONFIG_INVALID')
 for p in peers:
  if not isinstance(p,dict) or any(not isinstance(p.get(k),str) or not p[k] for k in ['id','role','health_url','certificate_file']):raise PeerFault('DEPENDENCY_CONFIG_INVALID')
 # Bounded independent hosts; no 6-VM/large process launch, only measurement requests.
 with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:reports=list(pool.map(lambda p:fetch(c,p),peers))
 out={**health,'dependency_health':reports}
 failed=next((p for p in reports if p['status']!='healthy'),None)
 if failed:out.update(status='waiting',reason='DEPENDENCY_TIME_UNAVAILABLE:'+failed['id'],utc_accuracy='unknown')
 return out

class HealthServer(http.server.ThreadingHTTPServer):
 daemon_threads=True;request_queue_size=8
 def __init__(self,address,c):self.site_config=c;self.slots=threading.BoundedSemaphore(4);self.rate={};self.rate_lock=threading.Lock();super().__init__(address,Handler)
 def process_request(self,request,address):
  if not self.slots.acquire(False):request.close();return
  try:super().process_request(request,address)
  except BaseException:self.slots.release();raise
 def process_request_thread(self,request,address):
  try:super().process_request_thread(request,address)
  finally:self.slots.release()
class Handler(http.server.BaseHTTPRequestHandler):
 def setup(self):super().setup();self.connection.settimeout(3)
 def log_message(self,*a):pass
 def do_GET(self):
  try:
   u=urllib.parse.urlsplit(self.path);query=urllib.parse.parse_qs(u.query)
   if u.path!='/v1/site-time/health' or set(query)!={'nonce'} or len(query['nonce'])!=1:raise PeerFault('REQUEST_INVALID')
   now=time.monotonic();key=self.client_address[0]
   with self.server.rate_lock:
    self.server.rate={k:v for k,v in self.server.rate.items() if now-v[0]<60}
    if len(self.server.rate)>256 and key not in self.server.rate:raise PeerFault('BUSY')
    started,count=self.server.rate.get(key,(now,0))
    if count>=120:raise PeerFault('RATE_LIMITED')
    self.server.rate[key]=(started,count+1)
   envelope=local_report(self.server.site_config,query['nonce'][0]);raw=json.dumps(envelope).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)));self.send_header('Cache-Control','no-store');self.end_headers();self.wfile.write(raw)
  except (st.TimeFault,OSError,ValueError,subprocess.SubprocessError):self.send_error(503,'Time health unavailable')

def main():
 p=argparse.ArgumentParser();p.add_argument('action',choices=['serve']);p.add_argument('--config',required=True);a=p.parse_args();c=st.load_config(a.config);cfg=c.get('health_server',{})
 for key in ('id','role','bind','port','private_key_file','certificate_file'):
  if key not in cfg:raise PeerFault('HEALTH_SERVER_CONFIG_REQUIRED')
 st.private_addresses(cfg['bind']);st.protected(cfg['private_key_file']);st.protected(cfg['certificate_file']);server=HealthServer((cfg['bind'],int(cfg['port'])),c)
 try:server.serve_forever(poll_interval=.5)
 finally:server.server_close()
if __name__=='__main__':
 try:main()
 except (st.TimeFault,OSError,ValueError,subprocess.SubprocessError) as e:print(json.dumps({'status':'FAIL','reason':str(e) if isinstance(e,st.TimeFault) else type(e).__name__}));sys.exit(2)

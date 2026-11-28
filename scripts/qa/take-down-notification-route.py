# Local Linux/Docker developer smoke; synthetic loopback receiver only.
# Does not validate any deployed site notification receiver.
import http.server, json, pathlib, socket, subprocess, tempfile, threading, time, urllib.request, uuid
received=[]
class Receiver(http.server.BaseHTTPRequestHandler):
 def do_POST(self):
  received.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
  self.send_response(200); self.end_headers()
 def log_message(self,*args): pass
receiver=http.server.ThreadingHTTPServer(('127.0.0.1',0),Receiver)
threading.Thread(target=receiver.serve_forever,daemon=True).start()
s=socket.socket();s.bind(('127.0.0.1',0));port=s.getsockname()[1];s.close()
name='darshan-takedown-notification-test-'+uuid.uuid4().hex[:10]
base=pathlib.Path(__file__).resolve().parents[2] / 'deploy/shared/observability/alertmanager'
with tempfile.TemporaryDirectory(prefix='darshan-notification-') as folder:
 config=(base/'alertmanager.yml.template').read_text().replace('group_wait: 30s','group_wait: 1s').replace('group_interval: 5m','group_interval: 1s').replace('darshan-local-only','darshan-disposable-webhook')
 config=config.replace('  - name: darshan-disposable-webhook','  - name: darshan-disposable-webhook\n    webhook_configs:\n      - url: http://127.0.0.1:'+str(receiver.server_port)+'/test\n        send_resolved: true')
 p=pathlib.Path(folder)/'alertmanager.yml';p.write_text(config);p.chmod(0o644)
 pathlib.Path(folder).chmod(0o755)
 try:
  subprocess.run(['docker','run','-d','--rm','--name',name,'--network','host','-v',str(p)+':/etc/alertmanager/alertmanager.yml:ro','-v',str(base/'templates')+':/etc/darshan/alertmanager/templates:ro','prom/alertmanager:v0.28.1','--config.file=/etc/alertmanager/alertmanager.yml','--storage.path=/tmp/data','--cluster.listen-address=','--web.listen-address=127.0.0.1:'+str(port)],check=True,capture_output=True)
  endpoint='http://127.0.0.1:'+str(port)
  for _ in range(100):
   try:
    with urllib.request.urlopen(endpoint+'/-/ready',timeout=1) as response:
     if response.status==200: break
   except Exception: time.sleep(.1)
  else: raise RuntimeError('Alertmanager did not become ready')
  labels={'alertname':'DARSHANWithdrawalRendererObservationPending','severity':'warning','role':'server','site':'disposable-local-test','instance':name}
  data=json.dumps([{'labels':labels,'annotations':{'summary':'Synthetic local-only routing acceptance probe'}}]).encode()
  request=urllib.request.Request(endpoint+'/api/v2/alerts',data,{'Content-Type':'application/json'})
  with urllib.request.urlopen(request,timeout=3) as response: assert response.status==200
  for _ in range(150):
   if received: break
   time.sleep(.1)
  assert received,'No local notification received within15s'
  body=received[0]
  assert body['receiver']=='darshan-disposable-webhook' and body['status']=='firing',body
  assert body['alerts'][0]['labels']==labels,body
  print(json.dumps({'result':'PASS','image':'prom/alertmanager:v0.28.1','template':'alertmanager.yml.template','receiver':'loopback-only disposable webhook','alert':labels['alertname'],'notifications':len(received),'test_overrides':['receiver webhook','group_wait1s','group_interval1s'],'production_receiver_verified':False}))
 finally:
  subprocess.run(['docker','rm','-f',name],capture_output=True)
  receiver.shutdown()

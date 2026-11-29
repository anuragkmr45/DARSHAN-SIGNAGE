import importlib.util, pathlib, socket, struct, threading, time, unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('site_time',pathlib.Path(__file__).with_name('site_time.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def config():return dict(schema_version=1,revision='site-1',site_id='isolated-test',expected_source='192.168.50.10',health_file='/var/lib/darshan/site-time/health.json',max_offset_ms=500,max_error_bound_ms=500,max_sample_age_ms=90000)
def health():return dict(schema_version=1,config_revision='site-1',expected_source='192.168.50.10',actual_source='192.168.50.10',offset_ms=2,error_bound_ms=3,host_boot_id='boot-1',sampled_uptime_ms=1000,sampled_at_utc='2026-11-29T00:00:00+00:00',status='healthy',reason='SITE_AGREEMENT_MEASURED',utc_accuracy='site-relative')
def evaluate(c,h,boot,uptime):
 return m.evaluate(c,h,boot,uptime,wall_now=1795910400+(uptime-1000)/1000)
class Fixture:
 def __init__(self,change=lambda p:p,offset=0):self.change=change;self.offset=offset
 def __enter__(self):
  self.s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);self.s.bind(('127.0.0.1',0));self.port=self.s.getsockname()[1];self.s.settimeout(3)
  def run():
   try:
    request,addr=self.s.recvfrom(512);now=time.time()+self.offset;response=bytearray(48);response[0]=0x24;response[1]=10;response[24:32]=request[40:48];response[32:40]=m.ntp_stamp(now);response[40:48]=m.ntp_stamp(now);self.s.sendto(self.change(response),addr)
   except (OSError,TimeoutError):pass
  self.t=threading.Thread(target=run);self.t.start();return self
 def __exit__(self,*args):self.t.join(3);self.s.close()
class ProtocolTests(unittest.TestCase):
 def test_real_udp_independent_clocks_ahead_behind_minutes_hours_days(self):
  for offset in [-86400*51,-3600,-60,0,60,3600,86400*51]:
   with self.subTest(offset=offset),Fixture() as f:
    v=m.ntp_probe('127.0.0.1',f.port,wall=lambda:time.time()+offset,allow_loopback=True);self.assertAlmostEqual(v['offset_ms'],-offset*1000,delta=50);self.assertGreaterEqual(v['error_bound_ms'],1)
 def test_reference_agreement_does_not_prove_utc(self):
  with Fixture(offset=3600) as f:
   v=m.ntp_probe('127.0.0.1',f.port,wall=lambda:time.time()+3600,allow_loopback=True);self.assertLess(abs(v['offset_ms']),50)
  h=health();self.assertEqual(evaluate(config(),h,'boot-1',2000)['utc_accuracy'],'site-relative')
 def test_rejects_unsynchronized_source(self):
  def bad(p):p[0]=0xe4;return p
  with Fixture(bad) as f:self.assertRaisesRegex(m.TimeFault,'UNSYNCHRONIZED',m.ntp_probe,'127.0.0.1',f.port,allow_loopback=True)
 def test_rejects_origin_replay(self):
  def bad(p):p[24:32]=bytes(8);return p
  with Fixture(bad) as f:self.assertRaisesRegex(m.TimeFault,'ORIGIN',m.ntp_probe,'127.0.0.1',f.port,allow_loopback=True)
 def test_rejects_wall_jump_during_actual_exchange(self):
  clock=iter([time.time(),time.time()+3600])
  with Fixture() as f:self.assertRaisesRegex(m.TimeFault,'CLOCK_CHANGED',m.ntp_probe,'127.0.0.1',f.port,wall=lambda:next(clock),allow_loopback=True)
 def test_production_rejects_loopback_and_public_peer(self):
  for host in ['127.0.0.1','8.8.8.8']:
   self.assertRaisesRegex(m.TimeFault,'SOURCE_NOT_APPROVED_LAN',m.private_addresses,host)
class ContractTests(unittest.TestCase):
 def test_freshness_uses_independent_boot_and_uptime(self):
  for h,boot,uptime,reason in [(health(),'other',2000,'BOOT'),(health(),'boot-1',999,'FUTURE'),(health(),'boot-1',91001,'STALE')]:
   with self.subTest(reason=reason):self.assertRaisesRegex(m.TimeFault,reason,evaluate,config(),h,boot,uptime)
 def test_bad_source_revision_and_bounds(self):
  for key,value in [('actual_source','192.168.50.11'),('config_revision','old'),('offset_ms',501),('offset_ms',float('nan')),('error_bound_ms',-1),('error_bound_ms',501),('sampled_uptime_ms',float('inf'))]:
   h=health();h[key]=value
   with self.subTest(key=key,value=value):self.assertRaises(m.TimeFault,evaluate,config(),h,'boot-1',2000)
 def test_exact_tolerance_edges_and_clock_ahead_behind(self):
  for offset in [-500,500]:
   h=health();h['offset_ms']=offset;h['error_bound_ms']=0;self.assertEqual(evaluate(config(),h,'boot-1',91000)['sample_age_ms'],90000)
 def test_gradual_and_large_wall_changes_require_new_measurement(self):
  for jump in [-86400,-3600,-60,-.6,.6,60,3600,86400]:
   with self.subTest(jump=jump):self.assertRaisesRegex(m.TimeFault,'CLOCK_CHANGE',m.evaluate,config(),health(),'boot-1',2000,1795910401+jump)
 def test_invalid_or_missing_wall_measurement_rejected(self):
  for stamp in [None,'not-a-date','2026-02-31T00:00:00Z']:
   h=health();h['sampled_at_utc']=stamp;self.assertRaisesRegex(m.TimeFault,'WALL_TIMESTAMP',m.evaluate,config(),h,'boot-1',2000,1795910401)
 def test_status_marker_cannot_make_measurement_healthy(self):
  h=health();h.update(status='healthy',offset_ms=None);self.assertRaises(m.TimeFault,evaluate,config(),h,'boot-1',2000)
 def test_os_wrong_source_or_stopped_blocks_even_probe_healthy(self):
  c=config()
  for selected in ['^* 192.168.50.11 2 6 377 2 +1ms[+1ms] +/- 2ms','']:
   cmd=lambda args: 'tracking' if args[-1]=='tracking' else selected
   with patch.object(m,'private_addresses',return_value=[(socket.AF_INET,'192.168.50.10')]):
    h=m.collect(c,probe=lambda _:dict(offset_ms=0,error_bound_ms=1),command=cmd,boot=lambda:'boot-1',uptime=lambda:2000)
   self.assertNotEqual(h['status'],'healthy')
 def test_reference_role_checks_local_chrony_and_actual_probe(self):
  c=config();c['role']='reference'
  cmd=lambda args:'Reference ID    : 7F7F0101 (LOCAL)\nLeap status     : Normal' if args[-1]=='tracking' else ''
  with patch.object(m,'private_addresses',return_value=[(socket.AF_INET,'192.168.50.10')]):
   h=m.collect(c,probe=lambda _:dict(offset_ms=0,error_bound_ms=1),command=cmd,boot=lambda:'boot-1',uptime=lambda:2000)
  self.assertEqual(h['status'],'healthy');self.assertEqual(h['utc_accuracy'],'site-relative')
 def test_source_loss_then_return(self):
  def unavailable(_):raise OSError('isolated injected source loss')
  cmd=lambda args:'^* 192.168.50.10 x' if args[-1]=='sources' else 'tracking'
  with patch.object(m,'private_addresses',return_value=[(socket.AF_INET,'192.168.50.10')]):
   failed=m.collect(config(),probe=unavailable,command=cmd,boot=lambda:'boot-1',uptime=lambda:2000)
   restored=m.collect(config(),probe=lambda _:dict(offset_ms=0,error_bound_ms=1),command=cmd,boot=lambda:'boot-1',uptime=lambda:2000)
  self.assertEqual(failed['status'],'unavailable');self.assertEqual(restored['status'],'healthy');self.assertEqual(restored['utc_accuracy'],'site-relative')
if __name__=='__main__':unittest.main()

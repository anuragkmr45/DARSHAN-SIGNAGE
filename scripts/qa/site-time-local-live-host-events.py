#!/usr/bin/env python3
"""Finite exact event-log capture; wrapper clocks are observation times, not event times."""
import argparse,datetime,json,os,pathlib,re,signal,time
p=argparse.ArgumentParser();p.add_argument('--seconds',type=int,default=600);p.add_argument('--expected-source',default='665d0da');a=p.parse_args();assert re.fullmatch(r'[0-9a-f]{7,40}',a.expected_source);assert 10<=a.seconds<=1200
site=pathlib.Path('/etc/darshan/sites/owned-local-live-20261129');state=json.loads((site/'runtime-state.json').read_text());assert state['source_commit'].startswith(a.expected_source)
def clocks():return {'observed_at_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds'),'observed_monotonic_ms':time.clock_gettime_ns(time.CLOCK_MONOTONIC)//1000000,'observed_boottime_ms':time.clock_gettime_ns(time.CLOCK_BOOTTIME)//1000000}
out=pathlib.Path('/tmp/darshan-live-resume-20261129')/('native-host-events-'+str(clocks()['observed_monotonic_ms'])+'.private.jsonl');fd=os.open(out,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);stop=False
positions={}
def cancel(*unused):
 global stop
 stop=True
for sig in [signal.SIGTERM,signal.SIGINT]:signal.signal(sig,cancel)
print(json.dumps({'status':'RUNNING_BOUNDED','pid':os.getpid(),'output':str(out),'bound_seconds':a.seconds}),flush=True)
began=time.monotonic()
with os.fdopen(fd,'w',buffering=1) as stream:
 while not stop and time.monotonic()-began<a.seconds:
  for name in ['watchdog.log','witness.log']:
   path=site/name
   try:
    st=path.stat();inode,position=positions.get(name,(st.st_ino,0))
    if inode!=st.st_ino or st.st_size<position:position=0
    with open(path,'rb') as f:f.seek(position);data=f.read(65536)
    complete=data.rfind(b'\n')+1
    for line in data[:complete].splitlines():
     stream.write(json.dumps({**clocks(),'source':name,'source_inode':st.st_ino,'raw_event_line':line.decode('utf8',errors='replace'),'scope':'Exact production event text; wrapper clock is observation time. Watchdog event own clocks are authoritative when present.'},separators=(',',':'))+'\n')
    positions[name]=(st.st_ino,position+complete)
   except OSError as error:stream.write(json.dumps({**clocks(),'source':name,'error_type':type(error).__name__})+'\n')
  time.sleep(2)
print(json.dumps({'status':'STOPPED_BOUNDED','output':str(out)}))

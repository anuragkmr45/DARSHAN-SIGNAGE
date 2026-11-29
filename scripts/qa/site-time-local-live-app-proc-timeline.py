#!/usr/bin/env python3
"""Compiled image PID1 is npm; pin its actual node descendants for process-stall evidence."""
import argparse,datetime,json,os,pathlib,re,signal,time
p=argparse.ArgumentParser();p.add_argument('--map',required=True);p.add_argument('--seconds',type=int,default=1000);p.add_argument('--expected-source',default='c9875c3');a=p.parse_args();assert re.fullmatch(r'[0-9a-f]{7,40}',a.expected_source);assert 10<=a.seconds<=1800
root=pathlib.Path('/tmp/darshan-live-resume-20261129');mapping=pathlib.Path(a.map);assert mapping.parent==root and mapping.name.startswith('native-resource-map-');m=json.loads(mapping.read_text());assert m['source_commit'].startswith(a.expected_source)
def ticks(pid):return (pathlib.Path('/proc')/str(pid)/'stat').read_text().rsplit(') ',1)[1].split()[19]
selected=[]
for parent in m['processes']:
 if parent['role'] not in ['darshan-owned-live-api-20261129','darshan-owned-live-worker-20261129']:continue
 assert ticks(parent['pid'])==parent['start_ticks'];queue=[parent['pid']];seen=set()
 while queue and len(seen)<32:
  pid=queue.pop();seen.add(pid);base=pathlib.Path('/proc')/str(pid)
  try:
   assert parent['container_id'] in (base/'cgroup').read_text()
   queue.extend(int(x) for x in (base/'task'/str(pid)/'children').read_text().split() if int(x) not in seen)
   argv=(base/'cmdline').read_bytes().split(b'\0')
   if any(x in [b'dist/index.js',b'/app/dist/index.js'] for x in argv) and ('--role='+('api' if parent['role'].endswith('-api-20261129') else 'worker')).encode() in argv:selected.append({'role':parent['role']+'/compiled-node','pid':pid,'start_ticks':ticks(pid),'container_id':parent['container_id']})
  except (OSError,AssertionError):continue
assert len(selected)==2,'Both exact compiled application Node processes required'
stop=False
def cancel(*unused):
 global stop
 stop=True
for sig in [signal.SIGTERM,signal.SIGINT]:signal.signal(sig,cancel)
clock=lambda:{'at_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds'),'monotonic_ms':time.clock_gettime_ns(time.CLOCK_MONOTONIC)//1000000,'boottime_ms':time.clock_gettime_ns(time.CLOCK_BOOTTIME)//1000000}
out=root/('native-compiled-node-proc-'+str(clock()['monotonic_ms'])+'.private.jsonl');fd=os.open(out,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
print(json.dumps({'status':'RUNNING_BOUNDED','pid':os.getpid(),'output':str(out),'bound_seconds':a.seconds,'processes':selected}),flush=True);began=time.monotonic()
with os.fdopen(fd,'w',buffering=1) as f:
 while not stop and time.monotonic()-began<a.seconds:
  row={**clock(),'processes':[]}
  for node in selected:
   item=dict(node);base=pathlib.Path('/proc')/str(node['pid'])
   try:
    if ticks(node['pid'])!=node['start_ticks']:item['fence']='PID_REUSED'
    else:item.update({'fence':'EXACT','stat':(base/'stat').read_text(),'schedstat':(base/'schedstat').read_text()})
   except OSError:item['fence']='UNAVAILABLE'
   row['processes'].append(item)
  f.write(json.dumps(row,separators=(',',':'))+'\n');time.sleep(2)
print(json.dumps({'status':'STOPPED_BOUNDED','output':str(out)}))

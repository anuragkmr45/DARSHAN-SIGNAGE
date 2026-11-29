#!/usr/bin/env python3
"""Bounded owned proc/cgroup recorder. Docker is used only for the initial mapping."""
import argparse,datetime,json,os,pathlib,re,signal,subprocess,time
ROOT=pathlib.Path('/tmp/darshan-live-resume-20261129');SITE='/etc/darshan/sites/owned-local-live-20261129'
def stamp():return {'at_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds'),'monotonic_ms':time.clock_gettime_ns(time.CLOCK_MONOTONIC)//1000000,'boottime_ms':time.clock_gettime_ns(time.CLOCK_BOOTTIME)//1000000}
def ticks(pid):return (pathlib.Path('/proc')/str(pid)/'stat').read_text().rsplit(') ',1)[1].split()[19]
def text(path):
    try:return pathlib.Path(path).read_text()[:8192]
    except OSError as error:return {'unavailable':type(error).__name__}
def initial(expected_source):
    fixture=json.loads((ROOT/'fixture-state.private.json').read_text());helper=[c['id'] for c in fixture['containers'] if c['role']=='root-helper'][-1]
    code="import json,pathlib;s=json.loads(pathlib.Path('"+SITE+"/runtime-state.json').read_text());print(json.dumps({k:s.get(k) for k in ['source_commit','instance_id','containers','host_processes']}))"
    state=json.loads(subprocess.check_output(['docker','exec',helper,'python3','-c',code],text=True,timeout=5));assert state['source_commit'].startswith(expected_source)
    ids=state['containers']+[helper]+[c['id'] for c in fixture['containers'] if c['role']=='pg'];infos=json.loads(subprocess.check_output(['docker','inspect',*ids],text=True,timeout=5));processes=[]
    for info in infos:
        assert info['State']['Running'] and info['Config']['Labels'].get('com.darshan.qa.owner') in ['site-time-local-live-20261129',fixture['owner']]
        pid=info['State']['Pid'];cg=(pathlib.Path('/proc')/str(pid)/'cgroup').read_text();v2=next((line.split('::',1)[1] for line in cg.splitlines() if line.startswith('0::')),None)
        mapped=pathlib.Path('/sys/fs/cgroup')/v2.lstrip('/') if v2 else None
        processes.append({'role':info['Name'].lstrip('/'),'pid':pid,'start_ticks':ticks(pid),'container_id':info['Id'],'image_id':info['Image'],'image_reference':info['Config']['Image'],'runtime_path':info.get('Path'),'runtime_args':info.get('Args'),'mount_destinations':[{'destination':m['Destination'],'rw':m['RW']} for m in info['Mounts']],'initial_cpu_quota_nano':info['HostConfig']['NanoCpus'],'initial_memory_limit':info['HostConfig']['Memory'],'cgroup':str(mapped) if mapped else None})
    for process in state['host_processes']:
        assert ticks(process['pid'])==str(process['start_ticks'])
        processes.append({'role':process['name'],'pid':process['pid'],'start_ticks':str(process['start_ticks']),'cgroup':None})
    return {'source_commit':state['source_commit'],'instance_id':state['instance_id'],'processes':processes,'mapping_at':stamp(),'scope':'Real host proc/cgroup counters; no decoder/RTP or cause inference from cumulative counters'}
def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare-only','run-owned-recording']);p.add_argument('--seconds',type=int,default=900);p.add_argument('--expected-source',default='665d0da');a=p.parse_args();assert re.fullmatch(r'[0-9a-f]{7,40}',a.expected_source);assert 10<=a.seconds<=1800
    mapping=initial(a.expected_source);path=ROOT/('native-resource-map-'+str(stamp()['monotonic_ms'])+'.private.json');path.write_text(json.dumps(mapping,indent=2)+'\n');path.chmod(0o600)
    if a.action=='prepare-only':print(json.dumps({'status':'PREPARED_NOT_STARTED','processes':len(mapping['processes']),'mapping':str(path)}));return
    out=ROOT/('native-resource-timeline-'+str(stamp()['monotonic_ms'])+'.private.jsonl');stop=False
    def cancel(*unused):
        nonlocal stop
        stop=True
    for sig in [signal.SIGTERM,signal.SIGINT]:signal.signal(sig,cancel)
    began=previous=time.monotonic();fd=os.open(out,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    print(json.dumps({'status':'RUNNING_BOUNDED','pid':os.getpid(),'output':str(out),'mapping':str(path),'bound_seconds':a.seconds}),flush=True)
    with os.fdopen(fd,'w',buffering=1) as stream:
        while not stop and time.monotonic()-began<a.seconds:
            tick=time.monotonic();row={**stamp(),'gap_ms':round((tick-previous)*1000,3),'processes':[],'host_pressure':{n:text('/proc/pressure/'+n) for n in ['cpu','io','memory']}};previous=tick
            for process in mapping['processes']:
                item={'role':process['role'],'pid':process['pid'],'expected_start_ticks':process['start_ticks']}
                try:
                    if ticks(process['pid'])!=process['start_ticks']:item['fence']='PID_REUSED';row['processes'].append(item);continue
                    base=pathlib.Path('/proc')/str(process['pid']);item.update({'fence':'EXACT','stat':text(base/'stat'),'schedstat':text(base/'schedstat'),'io':text(base/'io'),'status':{line.split(':',1)[0]:line.split(':',1)[1].strip() for line in (base/'status').read_text().splitlines() if line.startswith(('VmRSS:','VmSwap:','Threads:','voluntary_ctxt_switches:','nonvoluntary_ctxt_switches:'))}})
                    if process['cgroup']:item['cgroup']={name:text(pathlib.Path(process['cgroup'])/name) for name in ['cpu.stat','cpu.max','cpu.pressure','memory.current','memory.max','memory.peak','memory.swap.current','memory.events','memory.pressure','io.stat','io.pressure']}
                except OSError as error:item['fence']='UNAVAILABLE';item['error']=type(error).__name__
                row['processes'].append(item)
            row['read_elapsed_ms']=round((time.monotonic()-tick)*1000,3);stream.write(json.dumps(row,separators=(',',':'))+'\n');time.sleep(max(0,2-(time.monotonic()-tick)))
    print(json.dumps({'status':'STOPPED_BOUNDED','output':str(out),'mapping':str(path)}))
if __name__=='__main__':main()

#!/usr/bin/env python3
"""Bounded read-only strict-TLS controller timeline, reusing the lead's SQL feed."""
import argparse,concurrent.futures,datetime,json,os,pathlib,re,signal,ssl,subprocess,time,urllib.request,urllib.error
ROOT=pathlib.Path('/tmp/darshan-live-resume-20261129');SITE=pathlib.Path('/etc/darshan/sites/owned-local-live-20261129');FIXTURE=pathlib.Path('/tmp/darshan-native-windows-qa-iwh7n1i3')
def stamp():return {'at_utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds'),'monotonic_ms':time.clock_gettime_ns(time.CLOCK_MONOTONIC)//1000000,'boottime_ms':time.clock_gettime_ns(time.CLOCK_BOOTTIME)//1000000}
def tail():
    try:
        pointer=ROOT/'current-backend-admission-timeline.private.json'
        source=pathlib.Path(json.loads(pointer.read_text())['output']) if pointer.exists() else ROOT/'backend-admission-timeline.private.jsonl'
        assert source.parent==ROOT and source.name.startswith('backend-admission-timeline') and source.suffix=='.jsonl'
        with open(source,'rb') as f:f.seek(0,2);n=f.tell();f.seek(max(0,n-262144));lines=f.read().splitlines()
        for line in reversed(lines):
            try:return json.loads(line)
            except ValueError:continue
    except OSError:pass
    return {}
def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['prepare-only','run-owned-recording']);p.add_argument('--seconds',type=int,default=600);p.add_argument('--expected-source',default='665d0da');a=p.parse_args();assert re.fullmatch(r'[0-9a-f]{7,40}',a.expected_source);assert 10<=a.seconds<=1200
    state=json.loads((SITE/'runtime-state.json').read_text());assert state['source_commit'].startswith(a.expected_source)
    e=json.loads((FIXTURE/'environment.json').read_text());ctx=ssl.create_default_context(cafile=e['CA_CERT_PATH']);secret=(SITE/'private/media/control-secret').read_text().strip()
    allowed=['protocol_version','node_instance_id','managed_instance_id','authority_epoch','authority_mode','accepting_new_runs','status','isolation_complete','active_admissions','occupied_runs','tracked_remaining','pending_authority_checks','pending_check_limit','admission_id','run_id','generation','state','teardown_confirmed','lease_ms','window_remaining_ms','enforcement_starts_in_ms','cleanup_budget_ms']
    def get(path):
        tick=time.monotonic();out={'path':path,**stamp()}
        try:
            req=urllib.request.Request('https://192.168.1.9:18784'+path,headers={'x-darshan-media-secret':secret})
            with urllib.request.urlopen(req,context=ctx,timeout=1) as r:
                raw=r.read(16385);assert len(raw)<=16384;value=json.loads(raw);out.update({'http_status':r.status,'view':{k:value[k] for k in allowed if k in value}})
        except urllib.error.HTTPError as error:out['http_status']=error.code
        except Exception as error:out['error_type']=type(error).__name__
        out['elapsed_ms']=round((time.monotonic()-tick)*1000,3);return out
    if a.action=='prepare-only':print(json.dumps({'status':'PREPARED_NOT_STARTED','source_commit':state['source_commit'],'strict_TLS':True,'poll_seconds':2,'SQL_connections_added':0,'SFU_policy':'One persistent SDK reader launched only after SQL reports joined connection; interval5s'}));return
    token=str(stamp()['monotonic_ms']);out=ROOT/('native-controller-timeline-'+token+'.private.jsonl');sfu_path=ROOT/('native-sfu-inventory-'+token+'.private.jsonl');sfu=None;sfu_file=None;stop=False
    def cancel(*unused):
        nonlocal stop
        stop=True
    for sig in [signal.SIGTERM,signal.SIGINT]:signal.signal(sig,cancel)
    fd=os.open(out,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);began=previous=time.monotonic();tracked={};node_fence=None
    print(json.dumps({'status':'RUNNING_BOUNDED','pid':os.getpid(),'output':str(out),'bound_seconds':a.seconds}),flush=True)
    try:
      with os.fdopen(fd,'w',buffering=1) as stream,concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        while not stop and time.monotonic()-began<a.seconds:
            tick=time.monotonic();sql=tail();owned=json.loads((FIXTURE/'owned-live-publication.json').read_text());current=sql.get('occurrence_id')==owned['occurrence_id'];age=(datetime.datetime.now(datetime.timezone.utc)-datetime.datetime.fromisoformat(sql['at_utc'].replace('Z','+00:00'))).total_seconds()*1000 if sql.get('at_utc') else None;fresh=age is not None and -500<=age<=3000;admissions=sql.get('admissions',[]) if current and fresh else []
            # Retain each receiver's previous/current identity without probing an unbounded history.
            for admission in admissions:
                if admission.get('state')=='ACTIVE':
                    key=(admission.get('role'),admission.get('screen_id'));ids=tracked.setdefault(key,[])
                    if admission['id'] not in ids:ids.append(admission['id']);del ids[:-2]
            ids=[x for group in tracked.values() for x in group][-6:];assert all(re.fullmatch(r'[0-9a-f-]{36}',x) for x in ids)
            responses=list(pool.map(get,['/internal/health']+['/internal/admissions/'+x for x in ids]));health=responses[0].get('view',{});fence=(health.get('node_instance_id'),health.get('authority_epoch'),health.get('managed_instance_id'))
            if node_fence is None and all(fence):node_fence=fence
            row={**stamp(),'gap_ms':round((tick-previous)*1000,3),'occurrence_id':owned['occurrence_id'],'sql_feed_current':current,'sql_feed_fresh':fresh,'sql_feed_age_ms':round(age,3) if age is not None else None,'sql_feed_query_status':sql.get('query_status'),'node_fence_matches':bool(node_fence and fence==node_fence),'responses':responses};previous=tick
            if sfu is None and any(x.get('state')=='ACTIVE' and x.get('connection')=='CONNECTED' for x in admissions):
                remaining=max(1,int(a.seconds-(time.monotonic()-began)));code="""import {RoomServiceClient} from 'livekit-server-sdk';import {readFileSync} from 'node:fs';let stop=false;process.stdin.resume();process.stdin.on('end',()=>process.exit(0));setTimeout(()=>process.exit(0),SECONDS*1000).unref();for(const s of ['SIGTERM','SIGINT'])process.on(s,()=>stop=true);const c=new RoomServiceClient('http://127.0.0.1:18781',process.env.LIVEKIT_API_KEY,process.env.LIVEKIT_API_SECRET);const end=Date.now()+SECONDS*1000;while(!stop&&Date.now()<end){const t=process.hrtime.bigint();const row={at_utc:new Date().toISOString(),monotonic_ms:Number(t/1000000n),boottime_ms:Math.round(parseFloat(readFileSync('/proc/uptime','utf8'))*1000)};try{const rooms=await c.listRooms();row.rooms=[];for(const r of rooms){const ps=await c.listParticipants(r.name);row.rooms.push({room:r.name,participants:ps.map(p=>({identity:p.identity,state:p.state,tracks:p.tracks.map(t=>({sid:t.sid,type:t.type,source:t.source,width:t.width,height:t.height,muted:t.muted}))}))});}}catch(e){row.error_type=e.name;}row.elapsed_ms=Number(process.hrtime.bigint()-t)/1e6;console.log(JSON.stringify(row));await new Promise(r=>setTimeout(r,Math.min(5000,Math.max(0,end-Date.now()))));}process.exit(0);""".replace('SECONDS',str(remaining))
                sfu_file=open(sfu_path,'xb');os.chmod(sfu_path,0o600);sfu=subprocess.Popen(['docker','exec','-i','--user','1000:1000','--env','NODE_OPTIONS=--max-old-space-size=64','-w','/app',state['media_container_id'],'node','--input-type=module','-e',code],stdin=subprocess.PIPE,stdout=sfu_file,stderr=subprocess.DEVNULL);row['sfu_reader']={'docker_exec_pid':sfu.pid,'output':str(sfu_path),'interval_seconds':5,'remaining_bound_seconds':remaining}
            row['read_elapsed_ms']=round((time.monotonic()-tick)*1000,3);stream.write(json.dumps(row,separators=(',',':'))+'\n');time.sleep(max(0,2-(time.monotonic()-tick)))
    finally:
        if sfu:
            sfu.stdin.close()
            try:sfu.wait(timeout=6)
            except subprocess.TimeoutExpired:sfu.terminate()
        if sfu_file:sfu_file.close()
    print(json.dumps({'status':'STOPPED_BOUNDED','output':str(out),'sfu_inventory':str(sfu_path) if sfu else None}))
if __name__=='__main__':main()

#!/usr/bin/env python3
"""Unattended offline deployment qualification. Never downloads packages or bypasses TLS.
Inventory supplies explicit argv arrays for installed host-native probes, never shell strings.
Command stdout is hashed/redacted; successful probes must emit the required JSON contract.
"""
import argparse,hashlib,json,math,pathlib,subprocess,sys,time
ROLES={'cms','server','data','media','obs','valkey'}
REQUIRED={'dependencies','time_health','connectivity','tls_auth','application_readiness'}
class GateError(Exception):pass

def validate_inventory(v):
 if v.get('schema_version')!=1:raise GateError('INVENTORY_VERSION')
 hosts=v.get('hosts',[])
 if {h.get('role') for h in hosts if h.get('role') in ROLES}!=ROLES:raise GateError('SIX_ROLES_REQUIRED')
 if not v.get('site_id') or not v.get('approved_time_source'):raise GateError('SITE_FACTS_REQUIRED')
 receivers=[h for h in hosts if h.get('role')=='receiver']
 if not receivers:raise GateError('RECEIVERS_REQUIRED')
 ids=[h.get('id') for h in hosts]
 if len(set(ids))!=len(ids) or any(not x for x in ids):raise GateError('UNIQUE_HOST_IDS_REQUIRED')
 for h in hosts:
  names={x.get('kind') for x in h.get('checks',[])};needed=REQUIRED|({'signed_media_transfer'} if h['role']=='receiver' else set())
  if not needed<=names:raise GateError('MISSING_REQUIRED_CHECKS_'+h['id'])
  for check in h['checks']:
   if h['role']=='receiver' and check.get('kind')=='application_readiness':check['requires_renderer']=True
   if check.get('kind')=='time_health':check.setdefault('require_dependency_roles',sorted(ROLES) if h['role']!='reference' else [])
   if not isinstance(check.get('argv'),list) or not check['argv'] or not all(isinstance(a,str) and a for a in check['argv']):raise GateError('CHECK_ARGV_REQUIRED')
   if any(x in check['argv'] for x in ['--insecure','-k','StrictHostKeyChecking=no','--no-check-certificate']):raise GateError('TLS_OR_HOSTKEY_BYPASS_REFUSED')
   if check['argv'][0] in ('sh','bash','cmd','cmd.exe','powershell','powershell.exe') and check.get('remote_shell',False):raise GateError('SHELL_COMMAND_NOT_ALLOWED')
 return hosts

def validate_time(h,policy,expected=None):
 if h.get('schema_version')!=1 or not isinstance(h.get('config_revision'),str) or not h['config_revision'] or not isinstance(h.get('host_boot_id'),str) or not h['host_boot_id']:return 'HEALTH_VERSION_OR_BOOT_REQUIRED'
 if h.get('status')!='healthy' or h.get('utc_accuracy') not in ('site-relative','verified','unknown'):return 'TIME_HEALTH_NOT_VALID'
 for key in ('offset_ms','error_bound_ms','sample_age_ms'):
  value=h.get(key)
  if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value):return 'TIME_MEASUREMENT_REQUIRED'
 if abs(h['offset_ms'])>policy.get('max_offset_ms',500) or not 0<=h['error_bound_ms']<=policy.get('max_error_bound_ms',500) or not 0<=h['sample_age_ms']<=policy.get('max_sample_age_ms',90000):return 'TIME_POLICY_BOUND_EXCEEDED'
 if abs(h['offset_ms'])+h['error_bound_ms']>policy.get('max_offset_ms',500):return 'TIME_OFFSET_UNCERTAIN'
 if not h.get('expected_source') or h.get('actual_source')!=h['expected_source'] or (expected and h['expected_source']!=expected):return 'APPROVED_SOURCE_MISMATCH'
 required=set(policy.get('require_dependency_roles',[]));deps=h.get('dependency_health',[])
 if not isinstance(deps,list) or required-{x.get('role') for x in deps if isinstance(x,dict) and x.get('status')=='healthy'}:return 'DEPENDENCY_TIME_HEALTH_REQUIRED'
 return None

def run_check(check,timeout=60):
 start=time.monotonic();p=subprocess.run(check['argv'],capture_output=True,timeout=timeout)
 result={'kind':check['kind'],'exit_code':p.returncode,'duration_ms':round((time.monotonic()-start)*1000),'stdout_sha256':hashlib.sha256(p.stdout).hexdigest(),'stderr_sha256':hashlib.sha256(p.stderr).hexdigest()}
 if p.returncode:result['status']='FAIL';result['reason']='PROBE_NONZERO';return result
 try:proof=json.loads(p.stdout.decode('utf-8-sig'))
 except (ValueError,UnicodeError):result.update(status='FAIL',reason='PROBE_JSON_REQUIRED');return result
 if proof.get('status')!='PASS':result.update(status='FAIL',reason='PROBE_DID_NOT_PASS');return result
 kind=check['kind']
 if kind=='time_health':
  h=proof.get('time_health',{});reason=validate_time(h,check)
  if reason:result.update(status='FAIL',reason=reason);return result
  result['time_health']={k:h[k] for k in ['schema_version','config_revision','expected_source','actual_source','offset_ms','error_bound_ms','sample_age_ms','host_boot_id','status','utc_accuracy']};result['time_health']['dependency_health']=[{k:dep.get(k) for k in ['id','role','status','reason','sample_age_ms','offset_ms','error_bound_ms','utc_accuracy']} for dep in h.get('dependency_health',[])];result['utc_accuracy']=h['utc_accuracy']
 elif kind=='signed_media_transfer':
  if not proof.get('recipient_local') or not proof.get('tls_verified') or not proof.get('bytes',0)>0 or len(proof.get('sha256',''))!=64:result.update(status='FAIL',reason='RECIPIENT_TRANSFER_PROOF_REQUIRED');return result
  result['transfer']={k:proof[k] for k in ['bytes','sha256','recipient_local','tls_verified']}
 elif kind=='restart':
  if not proof.get('reconnected') or not isinstance(proof.get('before_instance'),str) or not proof.get('before_instance') or not isinstance(proof.get('after_instance'),str) or not proof.get('after_instance') or proof['before_instance']==proof['after_instance']:result.update(status='FAIL',reason='RESTART_AND_RECONNECT_PROOF_REQUIRED');return result
  result['restart_proof']={k:proof[k] for k in ['before_instance','after_instance','reconnected']}
 elif kind=='application_readiness':
  if not proof.get('application_ready'):result.update(status='FAIL',reason='APPLICATION_NOT_READY');return result
  if check.get('requires_renderer') and not proof.get('renderer_ready'):result.update(status='FAIL',reason='RENDERER_PROOF_REQUIRED');return result
 result['status']='PASS';return result

def accept(v,runner=run_check,allow_restart=False):
 hosts=validate_inventory(v);out={'schema_version':1,'site_id':v['site_id'],'status':'PASS','hosts':[],'pairwise_target_ms':v.get('pairwise_target_ms',1000),'pairwise_qualification':'NOT RUN','physical_display_qualification':'NOT RUN'}
 measurements=[]
 for host in hosts:
  row={'id':host['id'],'role':host['role'],'checks':[]};out['hosts'].append(row)
  for check in host['checks']:
   try:result=runner(check)
   except (OSError,subprocess.SubprocessError):result={'kind':check['kind'],'status':'FAIL','reason':'PROBE_UNAVAILABLE'}
   row['checks'].append(result)
   if result['status']!='PASS':out['status']='FAIL'
   if check['kind']=='time_health' and result['status']=='PASS':
    h=result['time_health']
    reason=validate_time(h,check,host.get('expected_source',v['approved_time_source']))
    if reason:result.update(status='FAIL',reason=reason);out['status']='FAIL'
    if not reason:measurements.append((host['id'],h))
  if allow_restart:
   restart=host.get('restart_check')
   if not restart:row['restart']='NOT RUN';out['status']='FAIL'
   elif row['checks'] and all(x['status']=='PASS' for x in row['checks']):
    result=runner(restart);row['restart']=result
    if result['status']!='PASS':out['status']='FAIL'
    # A restart success is not a post-restart readiness proof: repeat required checks.
    row['after_restart']=[]
    for check in host['checks']:
     result=runner(check);row['after_restart'].append(result)
     if result['status']!='PASS':out['status']='FAIL'
     if check['kind']=='time_health' and result['status']=='PASS':
      reason=validate_time(result.get('time_health',{}),check,host.get('expected_source',v['approved_time_source']))
      if reason:result.update(status='FAIL',reason=reason);out['status']='FAIL'
      else:measurements=[(key,h) for key,h in measurements if key!=host['id']]+[(host['id'],result['time_health'])]
 if len(measurements)==len(hosts) and len({h['actual_source'] for _,h in measurements})==1:
  # Sequential source offsets bound observed pairwise agreement only at sample times.
  bounds=[(h['offset_ms']-h['error_bound_ms'],h['offset_ms']+h['error_bound_ms']) for _,h in measurements]
  worst=max(b for a,b in bounds)-min(a for a,b in bounds);out['observed_pairwise_bound_ms']=worst;out['pairwise_qualification']='PASS' if worst<out['pairwise_target_ms'] else 'FAIL'
  if out['pairwise_qualification']!='PASS':out['status']='FAIL'
 if out['pairwise_qualification']!='PASS':out['status']='FAIL'
 out['activation_allowed']=out['status']=='PASS';out['release_approved']=False
 return out

def main():
 p=argparse.ArgumentParser();p.add_argument('--inventory',required=True);p.add_argument('--output',required=True);p.add_argument('--allow-restart',action='store_true');a=p.parse_args()
 try:r=accept(json.loads(pathlib.Path(a.inventory).read_text()),allow_restart=a.allow_restart)
 except (GateError,ValueError,OSError) as e:r={'schema_version':1,'status':'FAIL','activation_allowed':False,'reason':str(e) if isinstance(e,GateError) else type(e).__name__}
 pathlib.Path(a.output).write_text(json.dumps(r,indent=2)+'\n');print(json.dumps({'status':r['status'],'activation_allowed':r.get('activation_allowed',False),'result_file':a.output}));return 0 if r['status']=='PASS' else 2
if __name__=='__main__':sys.exit(main())

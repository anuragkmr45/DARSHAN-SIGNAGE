import { beforeEach,describe,expect,it,vi } from 'vitest';
const db=vi.hoisted(()=>({get:vi.fn(),metrics:vi.fn()}));
vi.mock('@/services/site-time-health',()=>({assertSiteTimeHealthy:()=>({schema_version:1,status:'healthy',reason:'MEASURED',expected_source:'192.0.2.10',actual_source:'192.0.2.10',offset_ms:0,error_bound_ms:1,sample_age_ms:0,utc_accuracy:'site-relative',config_revision:'fixture-v1',retry_after_ms:5000})}));
vi.mock('@/db',()=>({getDatabase:db.get,getDatabasePoolMetrics:db.metrics}));
import { assertDatabaseTimeHealthy } from './database-time-health';
describe('production database-time comparison with independently controlled clocks',()=>{
 beforeEach(()=>{db.get.mockReset().mockImplementation(()=>{throw new Error('Database not initialized; PRIVATE_CONFIGURATION');});db.metrics.mockReset().mockReturnValue(null);});
 it('reports missing or uninitialized database as unavailable instead of escaping before the time guard',async()=>{await expect(assertDatabaseTimeHealthy()).rejects.toMatchObject({statusCode:503,code:'TIME_SYNC_REQUIRED',details:{time_health:{reason:'DATABASE_TIME_AGREEMENT_UNAVAILABLE'},dependency_health:{probe_reason:'DATABASE_UNINITIALIZED',pool:{before:null,after:null}}}});});
 it.each([-86400000,-3600000,-60000,60000,3600000,86400000])('refuses DB clock offset %i before shared lease/cleanup/pairing mutation',async offset=>{let wallCall=0,monoCall=0;const tx={execute:vi.fn(async()=>({rows:[{database_epoch_ms:String(100001+offset)}]}))};await expect(assertDatabaseTimeHealthy(tx as any,{wall:()=>100000+2*wallCall++,mono:()=>2*monoCall++})).rejects.toMatchObject({statusCode:503,code:'TIME_SYNC_REQUIRED',details:{dependency_health:{dependency:'database'}}});expect(tx.execute).toHaveBeenCalledTimes(1);});
 it('qualifies bounded DB/site agreement without declaring independent UTC accuracy',async()=>{let wallCall=0,monoCall=0;const result=await assertDatabaseTimeHealthy({execute:async()=>({rows:[{database_epoch_ms:'100101'}]})} as any,{wall:()=>100000+2*wallCall++,mono:()=>2*monoCall++});expect(result).toMatchObject({status:'healthy',offset_ms:100,error_bound_ms:1,utc_accuracy:'site-relative'});});
 it('rejects excessive RTT uncertainty and a wall jump during the query',async()=>{for(const change of [{rtt:1200,wall:1200},{rtt:2,wall:60000}]){let w=0,m=0;await expect(assertDatabaseTimeHealthy({execute:async()=>({rows:[{database_epoch_ms:String(100000+change.rtt/2)}]})} as any,{wall:()=>100000+change.wall*w++,mono:()=>change.rtt*m++})).rejects.toMatchObject({code:'TIME_SYNC_REQUIRED'});}});
 it('captures actual pool snapshots around a deferred SELECT without claiming per-query queue duration',async()=>{
  let counts={total:10,idle:0,waiting:2};db.metrics.mockImplementation(()=>({...counts}));
  let complete!:(value:any)=>void;const pending=new Promise(resolve=>{complete=resolve});
  const execute=vi.fn(()=>pending);db.get.mockReturnValue({execute});
  let wall=0,mono=0;
  const probe=assertDatabaseTimeHealthy(undefined,{wall:()=>100000+1200*wall++,mono:()=>1200*mono++});
  counts={total:10,idle:0,waiting:3};await Promise.resolve();
  counts={total:10,idle:1,waiting:0};complete({rows:[{database_epoch_ms:'100600'}]});
  await expect(probe).rejects.toMatchObject({code:'TIME_SYNC_REQUIRED',details:{dependency_health:{probe_reason:'CLOCK_AGREEMENT_UNCERTAIN',probe_elapsed_ms:1200,executor_supplied:false,pool:{scope:'global_pool_observation',before:{waiting:2},after_dispatch:{waiting:3},after:{waiting:0}}}}});
  expect(execute).toHaveBeenCalledTimes(1);
 });
 it.each(['53300','PRIVATE_DSN_MARKER'])('exposes only approved PG codes and never a query/configuration message (%s)',async code=>{
  const executor={execute:vi.fn(async()=>{throw Object.assign(new Error('PRIVATE_CONFIGURATION_QUERY_MARKER'),{code});})};
  let failure:any;try{await assertDatabaseTimeHealthy(executor as any);}catch(error){failure=error;}
  expect(failure).toMatchObject({statusCode:503,code:'TIME_SYNC_REQUIRED',details:{dependency_health:{probe_reason:'QUERY_UNAVAILABLE',pg_error_code:code==='53300'?'53300':null,executor_supplied:true}}});
  expect(JSON.stringify(failure)).not.toContain('PRIVATE_CONFIGURATION_QUERY_MARKER');
  expect(JSON.stringify(failure)).not.toContain('PRIVATE_DSN_MARKER');
  expect(failure.details.dependency_health.probe_elapsed_ms).toBeGreaterThanOrEqual(0);
 });
 it('identifies wall discontinuity while preserving the original rejection boundary',async()=>{
  let wall=0,mono=0;const executor={execute:async()=>({rows:[{database_epoch_ms:'100001'}]})};
  await expect(assertDatabaseTimeHealthy(executor as any,{wall:()=>100000+60000*wall++,mono:()=>2*mono++})).rejects.toMatchObject({code:'TIME_SYNC_REQUIRED',details:{dependency_health:{probe_reason:'WALL_CLOCK_DISCONTINUITY',error_bound_ms:1}}});
 });

 it.each([500,501])('retains the exact 500ms agreement boundary (%ims offset)',async offset=>{
  const executor={execute:vi.fn(async()=>({rows:[{database_epoch_ms:String(100000+offset)}]}))};
  const probe=assertDatabaseTimeHealthy(executor as any,{wall:()=>100000,mono:()=>0});
  if(offset===500)await expect(probe).resolves.toMatchObject({status:'healthy',offset_ms:500});
  else await expect(probe).rejects.toMatchObject({code:'TIME_SYNC_REQUIRED',details:{dependency_health:{probe_reason:'CLOCK_AGREEMENT_UNCERTAIN'}}});
  expect(executor.execute).toHaveBeenCalledTimes(1);
 });

});

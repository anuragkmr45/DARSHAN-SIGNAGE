import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe,expect,it } from 'vitest';
import { SiteTimeHealthGuard } from './site-time-health';
// Actual versioned Python collector/config validation with controlled OS/probe
// ports. This proves wire compatibility, not a real site NTP measurement.
import { createSiteTimeHealth } from '../../../darshan-media/src/site-time-health.js';
describe('actual collector output consumed by backend and media guards',()=>{
 it('accepts production collector diagnostics/config extensions while retaining core validation',()=>{
  const script=fileURLToPath(new URL('../../../scripts/site-time/site_time.py',import.meta.url));
  const source="import importlib.util,json,sys\ns=importlib.util.spec_from_file_location('site_time',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nc=dict(schema_version=1,revision='fixture-v1',site_id='owned-wire',expected_source='192.168.50.10',health_file='/health',max_offset_ms=500,max_error_bound_ms=500,max_sample_age_ms=90000,role='client',initial_step_max_ms=300000,managed_hierarchy=dict(domain='owned.invalid',allowed_os_sources=['dc.owned.invalid']))\nm.config_check(c)\nh=m.collect(c,probe=lambda source:dict(offset_ms=2,error_bound_ms=3,round_trip_ms=4,source_ip=source,stratum=3,reference_dispersion_ms=1),command=lambda args:'^* 192.168.50.10 owned\\n' if args[-1]=='sources' else 'Leap status : Normal',boot=lambda:'owned-boot',uptime=lambda:100000)\nh['os_source']='dc.owned.invalid'\nh['dependency_health']=[dict(id='storage',role='minio',status='healthy',reason='SIGNED_SITE_PROOF',sample_age_ms=1,offset_ms=2,error_bound_ms=3,utc_accuracy='site-relative')]\nprint(json.dumps(dict(config=c,health=h)))";
  const fixture=JSON.parse(execFileSync('python3',['-c',source,script],{encoding:'utf8'}));expect(fixture.health.status).toBe('healthy');expect(fixture.health.round_trip_ms).toBe(4);fixture.config.dependencies=[{id:'storage',role:'minio',health_url:'http://192.168.50.11:18786',certificate_file:'/etc/darshan/site-time/storage.crt'}];fixture.config.local_health_file='/var/lib/darshan/site-time/local-health.json';fixture.config.health_server={id:'api',role:'backend',bind:'192.168.50.12',port:18786,private_key_file:'/etc/darshan/site-time/provider.key',certificate_file:'/etc/darshan/site-time/provider.crt'};
  const ports={read:(file:string)=>file==='/config'?fixture.config:fixture.health,wall:()=>Date.parse(fixture.health.sampled_at_utc),up:()=>100000,boot:()=> 'owned-boot'};
  expect(new SiteTimeHealthGuard('/config',ports).status()).toMatchObject({status:'healthy',utc_accuracy:'site-relative',config_revision:'fixture-v1'});
  expect(createSiteTimeHealth({file:'/config',...ports}).status()).toMatchObject({status:'healthy',utc_accuracy:'site-relative'});
  const retained=fixture.health.dependency_health;delete fixture.health.dependency_health;expect(new SiteTimeHealthGuard('/config',ports).status().reason).toBe('DEPENDENCY_TIME_REPORT_MISSING');expect(createSiteTimeHealth({file:'/config',...ports}).status().reason).toBe('DEPENDENCY_TIME_REPORT_MISSING');fixture.health.dependency_health=retained;
  fixture.health.dependency_health[0].status='waiting';expect(new SiteTimeHealthGuard('/config',ports).status().status).toBe('waiting');expect(createSiteTimeHealth({file:'/config',...ports}).status().status).toBe('waiting');
 });
});

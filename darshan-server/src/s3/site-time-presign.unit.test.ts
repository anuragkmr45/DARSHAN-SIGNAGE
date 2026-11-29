import { afterEach,describe,expect,it,vi } from 'vitest';
const clock=vi.hoisted(()=>({healthy:false}));
vi.mock('@/services/site-time-health',async()=>{const actual=await vi.importActual<typeof import('@/services/site-time-health')>('@/services/site-time-health');return{...actual,assertSiteTimeHealthy:()=>actual.requireHealthySiteTime({schema_version:1,status:clock.healthy?'healthy':'waiting',reason:'SITE_TIME_CLOCK_CHANGED',expected_source:'192.0.2.10',actual_source:'192.0.2.10',offset_ms:null,error_bound_ms:null,sample_age_ms:0,utc_accuracy:'unknown',config_revision:'fixture-v1',retry_after_ms:5000})};});
import { initializeS3,getPresignedUrl,getPresignedPutUrl,getPresignedUploadPartUrl } from './index';
afterEach(()=>{vi.useRealTimers();clock.healthy=false;});
describe('actual AWS SDK signing paths wait and regenerate after clock recovery',()=>{
 it('rejects GET/PUT/multipart signing while time waits, then signs fresh URLs with corrected date instead of replaying stale URLs',async()=>{
  initializeS3(); // Constructs static SDK clients only; no object-store/network calls.
  for(const action of [()=>getPresignedUrl('owned-bucket','owned-object'),()=>getPresignedPutUrl('owned-bucket','owned-object'),()=>getPresignedUploadPartUrl({bucket:'owned-bucket',key:'owned-object',uploadId:'owned-upload',partNumber:1})])await expect(action()).rejects.toMatchObject({statusCode:503,code:'TIME_SYNC_REQUIRED'});
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-11-29T00:00:00Z'));clock.healthy=true;
  const first=new URL(await getPresignedUrl('owned-bucket','owned-object'));
  expect(first.searchParams.get('X-Amz-Date')).toBe('20261129T000000Z');expect(first.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/);
  clock.healthy=false;vi.setSystemTime(new Date('2026-11-29T01:00:00Z'));await expect(getPresignedUrl('owned-bucket','owned-object')).rejects.toMatchObject({code:'TIME_SYNC_REQUIRED'});
  clock.healthy=true;const renewed=new URL(await getPresignedUrl('owned-bucket','owned-object'));expect(renewed.searchParams.get('X-Amz-Date')).toBe('20261129T010000Z');expect(renewed.searchParams.get('X-Amz-Signature')).not.toBe(first.searchParams.get('X-Amz-Signature'));
 });
});

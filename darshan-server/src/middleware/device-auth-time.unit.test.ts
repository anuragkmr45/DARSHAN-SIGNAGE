import { createSign,generateKeyPairSync } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach,describe,expect,it,vi } from 'vitest';
const state=vi.hoisted(()=>({healthy:false,revoked:false,expiresAt:0,publicKey:''}));
vi.mock('@/db',async()=>{const schema=await vi.importActual<typeof import('@/db/schema')>('@/db/schema');return{schema,getDatabase:()=>({select:()=>({from:(table:unknown)=>({where:()=>{const rows=table===schema.deviceCertificates?[{id:'owned-certificate',screen_id:'11111111-1111-4111-8111-111111111111',serial:'owned-serial',is_revoked:state.revoked,revoked_at:state.revoked?new Date():null,expires_at:new Date(state.expiresAt),public_key_pem:state.publicKey,auth_version:'signature_v1'}]:[{id:'11111111-1111-4111-8111-111111111111'}];return{orderBy:async()=>rows,then:(resolve:any,reject:any)=>Promise.resolve(rows).then(resolve,reject)};}})})})};});
vi.mock('@/config',async()=>{const actual=await vi.importActual<typeof import('@/config')>('@/config');return{...actual,config:{...actual.config,DEVICE_AUTH_MODE:'signature'}};});
vi.mock('@/deployment/device-auth-rollout',()=>({recordDeviceAuthRolloutObservation:async()=>{}}));
vi.mock('@/services/site-time-health',async()=>{const actual=await vi.importActual<typeof import('@/services/site-time-health')>('@/services/site-time-health');const health=()=>({schema_version:1 as const,status:state.healthy?'healthy' as const:'waiting' as const,reason:'SITE_TIME_SOURCE_MISMATCH',expected_source:'192.0.2.10',actual_source:null,offset_ms:null,error_bound_ms:null,sample_age_ms:0,utc_accuracy:'site-relative' as const,config_revision:'fixture-v1',retry_after_ms:5000});return{...actual,assertSiteTimeHealthy:()=>actual.requireHealthySiteTime(health()),assertCertificateTimeCertain:(kind:string)=>actual.requireCertificateTimeCertain(health(),kind)};});
import { authenticateDeviceOrThrow } from './device-auth';
import { buildDeviceRequestSignaturePayload } from '@/utils/device-request-auth';
import { toAppError } from '@/utils/errors';
import { formatErrorResponse } from '@/utils/app-error';
const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
afterEach(()=>vi.restoreAllMocks());
describe('actual signed-device middleware keeps time faults separate from revocation and bad cryptography',()=>{
 it.each([{name:'valid skewed request while server waits',healthy:false,invalid:false,revoked:false,offset:3600000,status:503,code:'TIME_SYNC_REQUIRED'},
 {name:'invalid signature remains invalid during clock fault',healthy:false,invalid:true,revoked:false,offset:3600000,status:403,reason:'DEVICE_SIGNATURE_INVALID'},
 {name:'genuine revocation still wins during clock fault',healthy:false,invalid:false,revoked:true,offset:3600000,status:403,reason:'DEVICE_CREDENTIALS_REVOKED'},
 {name:'healthy server retains explicit remote clock skew reason',healthy:true,invalid:false,revoked:false,offset:3600000,status:403,reason:'DEVICE_SIGNATURE_EXPIRED'},
 {name:'healthy current signed request still authenticates',healthy:true,invalid:false,revoked:false,offset:0,status:200}])('$name',async row=>{
  state.healthy=row.healthy;state.revoked=row.revoked;state.publicKey=keys.publicKey;state.expiresAt=Date.now()+86400000;
  const server=Fastify();server.setErrorHandler((error,_request,reply)=>{const safe=toAppError(error);reply.code(safe.statusCode).send(formatErrorResponse(safe));});const device='11111111-1111-4111-8111-111111111111',url='/owned-device-auth';server.get(url,async request=>authenticateDeviceOrThrow(request,device,{requireSignature:true,allowUserToken:false}));
  const timestamp=String(Date.now()-row.offset),signer=createSign('RSA-SHA256');signer.update(buildDeviceRequestSignaturePayload({method:'GET',url,deviceId:device,timestamp}));signer.end();let signature=signer.sign(keys.privateKey,'base64');if(row.invalid)signature=Buffer.from('invalid signature').toString('base64');
  try{const response=await server.inject({method:'GET',url,headers:{'x-device-serial':'owned-serial','x-device-auth-version':'v1','x-device-timestamp':timestamp,'x-device-signature':signature}});expect(response.statusCode,response.body).toBe(row.status);if(row.code)expect(response.json().error.code).toBe(row.code);if(row.reason)expect(response.json().error.details.reason).toBe(row.reason);}finally{await server.close();}
 });
 it('preserves valid signed identity when client and server agree on an incorrect reference but the stored certificate appears expired',async()=>{
  const originalNow=Date.now(),serverWall=originalNow+400*86400000,clientWall=originalNow+400*86400000;
  state.healthy=true;state.revoked=false;state.publicKey=keys.publicKey;state.expiresAt=originalNow+86400000;
  vi.spyOn(Date,'now').mockReturnValue(serverWall);let grants=0;const device='11111111-1111-4111-8111-111111111111',url='/owned-wrong-reference',server=Fastify();server.setErrorHandler((error,_request,reply)=>{const safe=toAppError(error);reply.code(safe.statusCode).send(formatErrorResponse(safe));});server.get(url,async request=>{await authenticateDeviceOrThrow(request,device,{requireSignature:true,allowUserToken:false});grants++;return{granted:true};});
  const timestamp=String(clientWall),signer=createSign('RSA-SHA256');signer.update(buildDeviceRequestSignaturePayload({method:'GET',url,deviceId:device,timestamp}));signer.end();
  try{const response=await server.inject({method:'GET',url,headers:{'x-device-serial':'owned-serial','x-device-auth-version':'v1','x-device-timestamp':timestamp,'x-device-signature':signer.sign(keys.privateKey,'base64')}});expect(response.statusCode,response.body).toBe(503);expect(response.json().error).toMatchObject({code:'TIME_SYNC_REQUIRED',details:{reason:'CERTIFICATE_TIME_UNCERTAIN',time_health:{utc_accuracy:'site-relative'}}});expect(grants).toBe(0);expect(state.revoked).toBe(false);}finally{await server.close();}
 });
});

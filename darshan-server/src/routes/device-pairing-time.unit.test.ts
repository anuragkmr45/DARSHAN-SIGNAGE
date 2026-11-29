import { afterEach,describe,it,expect,vi } from 'vitest';
import Fastify from 'fastify';
const state=vi.hoisted(()=>({healthy:false,consumed:0}));
vi.mock('@/db',async()=>({schema:await vi.importActual('@/db/schema'),getDatabase:()=>({})}));
vi.mock('@/services/site-time-health',async()=>{const {AppError}=await vi.importActual<typeof import('@/utils/app-error')>('@/utils/app-error');return{assertSiteTimeHealthy:()=>{if(!state.healthy)throw new AppError({statusCode:503,code:'TIME_SYNC_REQUIRED',message:'Waiting for site time',details:{time_health:{status:'waiting',reason:'SITE_TIME_SOURCE_MISMATCH',utc_accuracy:'site-relative'},retry_after_ms:5000}});}};});
import { devicePairingRoutes } from './device-pairing';
import { toAppError } from '@/utils/errors';
import { formatErrorResponse } from '@/utils/app-error';
afterEach(()=>{state.healthy=false;vi.restoreAllMocks();});
describe('actual pairing routes wait before consuming approval',()=>{
 it.each(['/api/v1/device-pairing/request','/api/v1/device-pairing/generate','/api/v1/device-pairing/renew','/api/v1/device-pairing/confirm','/api/v1/device-pairing/complete','/api/v1/device-pairing/recovery/11111111-1111-4111-8111-111111111111'])('returns explicit time wait before any invalid body or credential processing: %s',async url=>{const server=Fastify();server.setErrorHandler((error,_request,reply)=>{const safe=toAppError(error);reply.code(safe.statusCode).send(formatErrorResponse(safe));});await server.register(devicePairingRoutes);try{const response=await server.inject({method:'POST',url,payload:{}});expect(response.statusCode,response.body).toBe(503);expect(response.json().error).toMatchObject({code:'TIME_SYNC_REQUIRED',details:{retry_after_ms:5000,time_health:{status:'waiting'}}});}finally{await server.close();}});
});

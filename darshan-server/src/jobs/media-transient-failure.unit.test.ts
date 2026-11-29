import { beforeEach,describe,expect,it,vi } from 'vitest';
const state=vi.hoisted(()=>({healthy:true}));
vi.mock('@/services/site-time-health',()=>({getSiteTimeHealth:()=>({status:state.healthy?'healthy':'waiting'})}));
import { handleMediaProcessingFailure,isTransientMediaFailure } from './media-transient-failure';
function executor(){const changes:any[]=[];return{changes,db:{update:()=>({set:(value:any)=>{changes.push(value);return{where:()=>({returning:async()=>[{id:'owned'}]})};}})} as any};}
beforeEach(()=>{state.healthy=true});
describe('production processing error transition policy',()=>{
 it.each([{code:'RequestTimeTooSkewed'},{code:'ECONNRESET'},{$metadata:{httpStatusCode:503}},{code:'TIME_SYNC_REQUIRED'}])('preserves PROCESSING and rejects a transient fault %j',async error=>{const f=executor();expect(isTransientMediaFailure(error)).toBe(true);await expect(handleMediaProcessingFailure({mediaId:'owned',error,statusReason:'CONVERSION_FAILED',executor:f.db})).rejects.toBe(error);expect(f.changes).toHaveLength(1);expect(f.changes[0]).toMatchObject({status_reason:'MEDIA_PROCESSING_RETRY_WAIT'});expect(f.changes[0]).not.toHaveProperty('status');});
 it('does not turn a clock-uncertain failure permanent, but retains real permanent failure behavior after healthy time',async()=>{const error={code:'INVALID_DOCUMENT'},f=executor();state.healthy=false;await expect(handleMediaProcessingFailure({mediaId:'owned',error,statusReason:'DOCUMENT_INVALID',executor:f.db})).rejects.toBe(error);expect(f.changes[0]).not.toHaveProperty('status');state.healthy=true;await expect(handleMediaProcessingFailure({mediaId:'owned',error,statusReason:'DOCUMENT_INVALID',executor:f.db})).resolves.toBe(true);expect(f.changes[1]).toMatchObject({status:'FAILED',status_reason:'DOCUMENT_INVALID'});});
});

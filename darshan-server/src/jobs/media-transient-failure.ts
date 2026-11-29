import { and,eq,isNull } from 'drizzle-orm';
import { getDatabase,schema,type DbExecutor } from '@/db';
import { getSiteTimeHealth } from '@/services/site-time-health';
import { failMediaIfProcessing } from './media-processing-state';
export function isTransientMediaFailure(error:unknown):boolean{
 const value=error as {code?:string;name?:string;$metadata?:{httpStatusCode?:number};statusCode?:number;cause?:unknown}|null;
 const code=String(value?.code??value?.name??'');const status=value?.$metadata?.httpStatusCode??value?.statusCode;
 return ['TIME_SYNC_REQUIRED','RequestTimeTooSkewed','RequestExpired','RequestInTheFuture','ExpiredToken','SlowDown','ServiceUnavailable','InternalError','TimeoutError','RequestTimeout','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','ENETUNREACH','EHOSTUNREACH','57P01','57P02','57P03','08006','08001'].includes(code)||status===408||status===429||(typeof status==='number'&&status>=500&&status<=599);
}
/** Temporary dependency/time faults preserve durable PROCESSING authority.
 * The handler must reject so pg-boss can retry; the recurring reconciler also
 * recovers terminal/exhausted/missing jobs without resetting media identity. */
export async function handleMediaProcessingFailure(input:{mediaId:string;error:unknown;statusReason:string;executor?:DbExecutor}){
 if(isTransientMediaFailure(input.error)||getSiteTimeHealth().status!=='healthy'){
  const db=input.executor??getDatabase();await db.update(schema.media).set({status_reason:'MEDIA_PROCESSING_RETRY_WAIT',updated_at:new Date()}).where(and(eq(schema.media.id,input.mediaId),eq(schema.media.status,'PROCESSING'),isNull(schema.media.deleted_at)));
  throw input.error;
 }
 return failMediaIfProcessing({mediaId:input.mediaId,statusReason:input.statusReason,executor:input.executor});
}
